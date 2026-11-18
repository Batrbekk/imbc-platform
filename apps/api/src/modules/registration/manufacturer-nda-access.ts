import { sql } from 'drizzle-orm';
import { policyForTransaction } from '../../common/policy.js';
import { ProblemException } from '../../common/problem.js';
import type { Database } from '../../database/database.module.js';
import type { AuthUser } from '../auth/auth.types.js';

export type ManufacturerNdaScope = Readonly<{
  accountId: string;
  organizationId: string;
  profileId: string;
  ndaVersionId: string;
  ndaVersionNumber: number;
}>;
type AuthorisationFacts = {
  profileId: string | null;
  verified: boolean;
  ndaVersionId: string | null;
  ndaVersionNumber: number | null;
  ndaBody: string | null;
  accepted: boolean;
};

const forbidden = () => new ProblemException(403, 'forbidden', 'Раздел доступен только производителю.');

async function requireManufacturerNdaAccess(tx: Database, actor: AuthUser): Promise<ManufacturerNdaScope> {
  if (actor.role !== 'manufacturer' || actor.organizationType !== 'manufacturer') throw forbidden();
  const facts = (await tx.execute<AuthorisationFacts>(sql`
    select p.id as "profileId", coalesce(p.status='verified' and p.verified_at is not null,false) as verified,
      v.id as "ndaVersionId", v.version_number as "ndaVersionNumber", v.body as "ndaBody", exists(
        select 1 from account_nda_acceptance c
        where c.user_account_id=a.id and c.organization_id=o.id and c.nda_version_id=v.id
          and (
            exists(select 1 from nda_acceptance n where n.account_nda_acceptance_id=c.id
              and n.profile_id=p.id and n.organization_id=o.id and n.nda_version_id=v.id)
            or exists(select 1 from nda_acceptance_bridge b where b.account_nda_acceptance_id=c.id
              and b.profile_id=p.id and b.organization_id=o.id and b.nda_version_id=v.id)
          )
      ) as accepted
    from user_accounts a
    join organizations o on o.id=a.organization_id and o.type='manufacturer'
    left join manufacturer_profile p on p.organization_id=o.id
    left join nda_version v on v.is_current
    where a.id=${actor.id} and a.organization_id=${actor.organizationId}
      and a.role='manufacturer' and a.state='active'`)).rows[0];
  if (!facts) throw forbidden();
  if ((await policyForTransaction(tx)).can('manufacturer', 'forecast.read', 'f_forecast') !== 'after_nda')
    throw forbidden();
  if (!facts.profileId || !facts.verified)
    throw new ProblemException(403, 'profile_verification_required', 'Раздел доступен после верификации профиля.');
  if (!facts.ndaVersionId || facts.ndaVersionNumber === null || !facts.ndaBody?.trim())
    throw new ProblemException(503, 'nda_unavailable', 'Текущая версия NDA недоступна.');
  if (!facts.accepted)
    throw new ProblemException(403, 'nda_acceptance_required', 'Примите текущую версию NDA.',
      undefined, { versionNumber: facts.ndaVersionNumber });
  return {
    accountId: actor.id, organizationId: actor.organizationId, profileId: facts.profileId,
    ndaVersionId: facts.ndaVersionId, ndaVersionNumber: facts.ndaVersionNumber,
  };
}

/** Read quantities, rows and exact document references only inside this callback, on the same snapshot as consent. */
export function withManufacturerNdaAccess<T>(
  db: Database, actor: AuthUser, read: (tx: Database, scope: ManufacturerNdaScope) => Promise<T>,
): Promise<T> {
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    return read(tx, await requireManufacturerNdaAccess(tx, actor));
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
}
