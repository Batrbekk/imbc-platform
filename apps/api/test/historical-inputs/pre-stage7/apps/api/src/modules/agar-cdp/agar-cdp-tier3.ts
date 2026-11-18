import { AGAR_CDP_TIER3_STATUSES, catalogTier3ProductsSchema } from '@imbc/contracts';
import { sql } from 'drizzle-orm';
import type { Database } from '../../database/database.module.js';
import { validateProfileRevisionGraph, type ExactProfileRevisionMap } from '../profiles/profile-publication-graph.js';
import { loadCurrentCompanySurvey } from '../site-survey/site-survey-company.js';

type Scope = { profileId: string; organizationId: string };

async function available(tx: Database): Promise<boolean> {
  return (await tx.execute<{ available: boolean }>(sql`
    select to_regclass('public.catalog_tier3_product') is not null
      and to_regclass('public.agar_cdp_record') is not null as available`)).rows[0]?.available === true;
}

/** Caller owns the profile NO KEY UPDATE lock. Hidden/incoherent profiles have no public membership. */
export async function clearCatalogTier3Products(tx: Database, scope: Scope): Promise<void> {
  if (await available(tx))
    await tx.execute(sql`delete from catalog_tier3_product where profile_id=${scope.profileId}`);
}

/** Shared Review/DD/AGAR writer; exact verified identity membership, never percentage, files or working rows. */
export async function rebuildCatalogTier3Products(
  tx: Database, scope: Scope, revisions: ExactProfileRevisionMap,
): Promise<void> {
  if (!(await available(tx))) return;
  const coherent = (await validateProfileRevisionGraph(tx, { ...scope, revisions })).valid;
  const visible = coherent && (await tx.execute<{ visible: boolean }>(sql`
    select exists(select 1 from catalog_visible c
      join manufacturer_profile p on p.id=c.profile_id and p.organization_id=c.organization_id
      join due_diligence_record d on d.profile_id=p.id and d.organization_id=p.organization_id
      where p.id=${scope.profileId} and p.organization_id=${scope.organizationId} and p.status='verified'
        and p.verified_at is not null and d.result in ('green','amber')
        and c.card->'verifiedRevisionIds'=${JSON.stringify(revisions)}::jsonb) as visible`)).rows[0]?.visible === true;
  await tx.execute(sql`delete from catalog_tier3_product where profile_id=${scope.profileId}`);
  if (!visible) return;
  await tx.execute(sql`
    insert into catalog_tier3_product(profile_id,product_line_identity_id)
    select ${scope.profileId}::uuid,p.identity_id from product_line p
      join section_revision r on r.id=p.section_revision_id and r.organization_id=p.organization_id and r.state='verified'
      join profile_section s on s.id=r.profile_section_id and s.organization_id=r.organization_id and s.kind='products'
        and s.verified_revision_id=r.id
      join product_line_identity i on i.id=p.identity_id and i.profile_id=s.profile_id and i.organization_id=p.organization_id
      join agar_cdp_record a on a.product_line_identity_id=i.id and a.profile_id=s.profile_id and a.organization_id=i.organization_id
    where s.profile_id=${scope.profileId} and s.organization_id=${scope.organizationId}
      and r.id=${revisions.products}::uuid and a.status::text=any(${sql.param([...AGAR_CDP_TIER3_STATUSES])}::text[])
    on conflict(profile_id,product_line_identity_id) do nothing`);
}

/** Public allowlist after current actor policy checks; rechecks today's exact graph and the stored membership. */
export async function readCurrentCatalogTier3Products(tx: Database, scope: Scope) {
  if (!(await available(tx)) || !(await loadCurrentCompanySurvey(tx, scope)).visible) return [];
  const rows = (await tx.execute<{ productLineIdentityId: string; nameEn: string | null; nameRu: string | null }>(sql`
    select p.identity_id as "productLineIdentityId",p.name_en as "nameEn",p.name_ru as "nameRu"
    from catalog_tier3_product t
      join product_line_identity i on i.id=t.product_line_identity_id and i.profile_id=t.profile_id
      join profile_section s on s.profile_id=t.profile_id and s.organization_id=i.organization_id and s.kind='products'
      join section_revision r on r.id=s.verified_revision_id and r.profile_section_id=s.id
        and r.organization_id=s.organization_id and r.state='verified'
      join product_line p on p.identity_id=i.id and p.section_revision_id=r.id and p.organization_id=i.organization_id
      join agar_cdp_record a on a.product_line_identity_id=i.id and a.profile_id=i.profile_id and a.organization_id=i.organization_id
    where t.profile_id=${scope.profileId} and i.organization_id=${scope.organizationId}
      and a.status::text=any(${sql.param([...AGAR_CDP_TIER3_STATUSES])}::text[])
    order by p.position_in_list,p.identity_id`)).rows;
  return catalogTier3ProductsSchema.parse(rows);
}
