import { sql } from 'drizzle-orm';
import type { Database } from '../../database/database.module.js';
import { historicalImportRegion } from './region-match.js';

/**
 * ABAY-OP-02. A blank address or legacy_unknown by itself proves nothing. Require the audited
 * old enrichment run, the before/after frozen site revisions, the original inference from an unconfirmed workbook region or legal address
 * and the same unclaimed, unreferenced site today. Ambiguous provenance is left alone.
 * Only used for test publications already admitted by markerState (human changes are protected).
 */
export async function historicalInferredSite(
  tx: Database,
  scope: { profileId: string; organizationId: string },
  mainRevision: string,
  workbook: readonly (string | null)[],
): Promise<string | null> {
  if (!workbook.length) return null; // Missing source evidence is not evidence of an empty Region column.
  const rows = await tx.execute<{
    identity: string;
    code: string;
    historicalAddress: string | null;
    sourceCounts: Record<string, number>;
  }>(sql`
    select s.identity_id as identity, d.code, old.legal_address as "historicalAddress", a.diff->'region' as "sourceCounts"
    from main_information m join production_site s on s.main_information_id=m.id and s.organization_id=m.organization_id
    join dictionary_entry d on d.id=s.region_id
    join main_site_ownership o on o.main_information_id=m.id and o.identity_id=s.identity_id and o.organization_id=m.organization_id
    join test_publication born on born.profile_id=${scope.profileId} and born.organization_id=m.organization_id
    join test_publication prev on prev.profile_id=born.profile_id and prev.organization_id=born.organization_id
      and prev.revert_run_id=born.run_id and prev.reverted_at is not null
    join main_information old on old.section_revision_id=(prev.revisions->>'main_information')::uuid and old.organization_id=m.organization_id
    join main_information first_main on first_main.section_revision_id=(born.revisions->>'main_information')::uuid and first_main.organization_id=m.organization_id
    join production_site first_site on first_site.main_information_id=first_main.id and first_site.identity_id=s.identity_id
      and first_site.region_id=s.region_id and first_site.address is null and first_site.city is null
    join audit_entries a on a.action='migration.import_enriched' and a.object_type='test_publication'
      and a.object_id=born.run_id::text and a.user_id is null
    where m.section_revision_id=${mainRevision} and m.organization_id=${scope.organizationId}
      and s.address is null and s.city is null and not o.deleted and o.region_owner='legacy_unknown'
      and o.address_owner='unclaimed' and o.city_owner='unclaimed'
      and not exists (select from production_site p where p.main_information_id=old.id)
      and not exists (select from product_line l where l.production_site_identity_id=s.identity_id)
  `);
  if (rows.rows.length !== 1) return null;
  const row = rows.rows[0]!,
    decision = historicalImportRegion(workbook, row.historicalAddress);
  return decision.state === 'matched' && decision.code === row.code && (row.sourceCounts?.[decision.source] ?? 0) > 0
    ? row.identity
    : null;
}
