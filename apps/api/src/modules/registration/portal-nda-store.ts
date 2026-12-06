import { sql } from 'drizzle-orm';
import { portalNdaEdition, portalNdaList, type PortalNdaDraft } from '@imbc/contracts';
import { ProblemException } from '../../common/problem.js';
import type { Database } from '../../database/database.module.js';
import type { AuthUser } from '../auth/auth.types.js';
import type { AuditService } from '../../common/audit.service.js';
import { sqlState } from '../../database/lock-waits.js';

export const ndaLocale = (s: unknown): 'kk' | 'ru' | 'en' => (s === 'en' || s === 'kk' ? s : 'ru');
export async function editionInstalled(tx: Database) {
  return !!(await tx.execute<{ ok: boolean }>(sql`select to_regclass('public.portal_nda_document') is not null as ok`))
    .rows[0]?.ok;
}
export async function localizedNdaText(tx: Database, id: string, locale: unknown, old: string) {
  if (!(await editionInstalled(tx))) return old;
  return (
    (
      await tx.execute<{ body: string }>(
        sql`select texts->>${ndaLocale(locale)} as body from portal_nda_document where nda_version_id=${id}::uuid`,
      )
    ).rows[0]?.body ?? old
  );
}
export async function renewalRequired(tx: Database, account: string, org: string, manufacturer: boolean) {
  return !!(
    await tx.execute<{
      v: boolean;
    }>(sql`select exists(select from nda_version n join portal_nda_document d on d.nda_version_id=n.id and d.require_reacceptance
  where n.is_current and not exists(select from ${manufacturer ? sql`account_nda_acceptance x where x.user_account_id` : sql`portal_nda_staff_acceptance x where x.account_id`}=${account}::uuid and x.organization_id=${org}::uuid and x.nda_version_id=n.id)) v`)
  ).rows[0]?.v;
}
const summary = sql`d.id,d.revision,d.label,case when d.nda_version_id is null then 'draft' when v.is_current then 'active' else 'archived' end as state,v.version_number as "versionNumber",
 d.require_reacceptance as "requireReacceptance",d.valid_from::text as "validFrom",case when v.is_current=false then
   least(d.valid_until,greatest(d.valid_from,(select min((vv.published_at at time zone 'Asia/Almaty')::date)-1 from nda_version vv where vv.version_number>v.version_number)))::text else d.valid_until::text end as "validUntil",
 to_char(d.updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "updatedAt"`;
const source = sql`portal_nda_document d left join nda_version v on v.id=d.nda_version_id`;
export async function listDocuments(tx: Database, offset: number) {
  const { rows } =
    await tx.execute(sql`with docs as materialized(select ${summary}, (select count(*)::int from (select e.account_id from portal_nda_staff_acceptance e where e.nda_version_id=v.id union select e.user_account_id from account_nda_acceptance e where e.nda_version_id=v.id) signatories) as signed,u.full_name as author
 from ${source} left join user_accounts u on u.id=d.updated_by), page as(select * from docs order by (state='draft') desc,"updatedAt" desc,id offset ${offset} limit 25)
 select jsonb_build_object('items',coalesce((select jsonb_agg(to_jsonb(page) order by (state='draft') desc,"updatedAt" desc,id) from page),'[]'::jsonb),
 'active',(select to_jsonb(docs) from docs where state='active'),
 'activeCounts',(select jsonb_build_object('eligible',count(*),'signed',count(*) filter(where exists(
 select from nda_version v where v.is_current and (exists(select from account_nda_acceptance m where m.user_account_id=u.id and m.organization_id=u.organization_id and m.nda_version_id=v.id)
 or exists(select from portal_nda_staff_acceptance s where s.account_id=u.id and s.organization_id=u.organization_id and s.nda_version_id=v.id))))) from user_accounts u where u.state='active'
   -- A-21 (M-09.4): the audience of the current version. A version without re-acceptance is accepted by Manufacturers only
   -- (registration and first sign-in); one with re-acceptance asks every active account (renewalRequired).
   and (u.role='manufacturer' or exists(select from nda_version cv join portal_nda_document cd on cd.nda_version_id=cv.id and cd.require_reacceptance where cv.is_current))),
 'total',(select count(*) from docs),
 'currentVersionNumber',(select version_number from nda_version where is_current),'offset',${offset}::int,'limit',25) as result`);
  return portalNdaList.parse(rows[0]?.result);
}
export async function readDocument(tx: Database, id: string) {
  const row = (await tx.execute(sql`select ${summary},d.texts,d.notes from ${source} where d.id=${id}::uuid`)).rows[0];
  if (!row) throw new ProblemException(404, 'not_found', 'Версия не найдена.');
  return portalNdaEdition.parse(row);
}
export function mapNdaError(e: unknown): never {
  const c = sqlState(e);
  if (c === '23505' || c === 'PNA01' || c === 'PNA02')
    throw new ProblemException(409, 'nda_version_changed', 'Редакция уже изменилась. Обновите список.');
  if (c === '22023' || c === '23514')
    throw new ProblemException(422, 'nda_content_invalid', 'Проверьте все переводы и период действия.');
  throw e;
}
export async function saveDocument(
  tx: Database,
  a: AuthUser,
  id: string,
  d: PortalNdaDraft,
  ip: string | null,
  audit: AuditService,
) {
  await tx.execute(
    sql`select portal_nda_write(${a.id}::uuid,${a.organizationId}::uuid,${id}::uuid,${d.revision}::int,${d.label},${JSON.stringify(d.texts)}::jsonb,${d.notes},${d.requireReacceptance}::boolean,${d.validFrom}::date,${d.validUntil}::date)`,
  );
  await audit.record(
    {
      userId: a.id,
      organizationId: a.organizationId,
      ip,
      action: 'nda.draft_saved',
      objectType: 'nda_version',
      objectId: id,
      diff: { revision: d.revision + 1 },
    },
    tx,
  );
  return readDocument(tx, id);
}
