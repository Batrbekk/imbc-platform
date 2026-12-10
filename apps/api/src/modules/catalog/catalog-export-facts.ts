import { productCapacitySchema, splitCompanyName, type Locale } from '@imbc/contracts';
import { legalFormShortRu } from './catalog-company-name.js';
import { sql, type SQL } from 'drizzle-orm';
import type { Database } from '../../database/database.module.js';
import type { CatalogExportRow } from './catalog-export.js';
import { catalogInternalCte, currentCatalogCapabilities, type CatalogSelectionCapabilities } from './catalog-internal-query.js';
import { effectiveTierSql } from '../profiles/profile-tier.js';

export type CatalogExportWorkBudget = { rows: number; factBytes: number };
export class CatalogExportWorkLimit extends Error {
  constructor() { super('Scheduled export exceeds the catalog work budget'); }
}
type Facts = {
  overBudget?: boolean;
  profileId: string;
  bin: string;
  companyNameEn: string | null;
  legalName: string | null;
  organizationName: string;
  legalFormSource: string | null;
  region: string | null;
  city: string | null;
  legalAddress: string | null;
  productionAddress: string | null;
  website: string | null;
  companyEmail: string | null;
  companyPhone: string | null;
  focalName: string | null;
  focalPosition: string | null;
  focalEmail: string | null;
  focalPhone: string | null;
  oked: string;
  commodityGroup: string | null;
  commodityType: string | null;
  productNameEn: string | null;
  productNameRu: string | null;
  tnVed: string | null;
  kpved: string;
  capacityQuantity: string | null;
  capacityUnit: string | null;
  capacityText: string | null;
  workshopCount: number | null;
  utilisation: string | null;
  headcount: number | null;
  certificates: string;
  visitOn: string | null;
  /** Уровень компании: выбор эксперта, обследование определяет уровень только до первого ручного выбора (решение владельца 30.11.2026). */
  tier: 'tier_1' | 'tier_2' | 'tier_3';
  tier3: boolean;
  unifiedRegister: boolean;
  worksWithCount: number;
  verifiedAt: Date;
  checkedOn: string | null;
  pendingChanges: boolean;
};

/** Only the approved profile or its own registered organisation may supply the name. A BIN is not a name. */
export function exportCompanyNames(bin: string, english: string | null, legal: string | null, registered: string): [string | null, string | null] {
  const name = (value: string | null) => value?.trim() && value.trim() !== bin ? value.trim() : null;
  return [name(english), name(legal) ?? name(registered)];
}
const day = (value: string | null) => value === null ? null : new Date(`${value}T00:00:00.000Z`);

/** DBML contract 2. Called within the same repeatable-read transaction as the current authority check. */
export async function readCatalogExportRows(
  tx: Database,
  scope: 'all' | 'visible',
  where: SQL,
  today: string,
  permissions: { focal: boolean; tier3: boolean },
  budget?: CatalogExportWorkBudget,
  capabilities: CatalogSelectionCapabilities = currentCatalogCapabilities,
  lang?: Locale,
): Promise<{ rows: CatalogExportRow[]; eligibleIds: string[] }> {
  const result = await tx.execute<Facts>(sql`
    ${scope === 'all' ? sql`${catalogInternalCte(capabilities)},` : sql`WITH`}
    selected AS MATERIALIZED (
      SELECT p.id, p.organization_id, p.verified_at, p.has_pending_changes, o.bin
      FROM (SELECT profile_id,organization_id FROM catalog_visible WHERE ${where}) matched
      JOIN manufacturer_profile p ON p.id=matched.profile_id AND p.organization_id=matched.organization_id
      JOIN organizations o ON o.id=p.organization_id
      WHERE p.verified_at IS NOT NULL AND agar_cdp_verified_graph_valid(p.id)
    ), verified AS MATERIALIZED (
      SELECT p.*, (array_agg(r.id) FILTER (WHERE s.kind='main_information'))[1] AS main,
        (array_agg(r.id) FILTER (WHERE s.kind='contacts'))[1] AS contacts,
        (array_agg(r.id) FILTER (WHERE s.kind='personnel'))[1] AS personnel,
        (array_agg(r.id) FILTER (WHERE s.kind='products'))[1] AS products,
        (array_agg(r.id) FILTER (WHERE s.kind='production'))[1] AS production,
        (array_agg(r.id) FILTER (WHERE s.kind='certificates'))[1] AS certificates
      FROM selected p JOIN profile_section s ON s.profile_id=p.id AND s.organization_id=p.organization_id
      JOIN section_revision r ON r.id=s.verified_revision_id AND r.profile_section_id=s.id
        AND r.organization_id=s.organization_id AND r.state='verified'
      GROUP BY p.id,p.organization_id,p.verified_at,p.has_pending_changes,p.bin
      HAVING count(*)=7 AND count(DISTINCT s.kind)=7
    ), ${budget ? sql`candidate_lines` : sql`lines`} AS MATERIALIZED (
      SELECT p.id AS profile_id, l.* FROM verified p
      JOIN product_line l ON l.section_revision_id=p.products AND l.organization_id=p.organization_id
      JOIN product_line_identity i ON i.id=l.identity_id AND i.profile_id=p.id AND i.organization_id=p.organization_id
      ${budget ? sql`LIMIT ${budget.rows + 1}::integer` : sql``}
    ),
    ${budget ? sql`line_budget AS MATERIALIZED (SELECT count(*)>${budget.rows}::integer AS exceeded FROM candidate_lines),
      lines AS MATERIALIZED (SELECT * FROM candidate_lines WHERE NOT (SELECT exceeded FROM line_budget)),` : sql``}
    classifications AS (
      SELECT l.id, string_agg(k.code,' | ' ORDER BY k.position_in_list,k.id) AS codes
      FROM lines l JOIN LATERAL (
        SELECT DISTINCT ON (k.code) k.code,k.position_in_list,k.id
        FROM product_line_kpved k WHERE k.product_line_id=l.id AND k.organization_id=l.organization_id
        ORDER BY k.code,k.position_in_list,k.id
      ) k ON true GROUP BY l.id
    ), tier3 AS MATERIALIZED (
      SELECT p.id, t.product_line_identity_id FROM verified p
      CROSS JOIN LATERAL agar_cdp_expected_tier3(p.id) t WHERE ${permissions.tier3}
    ), dictionary_labels AS MATERIALIZED (
      SELECT e.id,e.code,e.parent_entry_id,d.code AS dictionary,
        coalesce(max(nullif(btrim(t.name),'')) FILTER (WHERE t.language::text=${lang ?? 'en'}),max(t.name) FILTER (WHERE t.language='en'),max(t.name) FILTER (WHERE t.language='ru'),
          max(t.name) FILTER (WHERE t.language='kk'),e.code) AS label
      FROM dictionary_entry e JOIN dictionary d ON d.id=e.dictionary_id
      LEFT JOIN dictionary_entry_translation t ON t.dictionary_entry_id=e.id
      WHERE e.id IN (
        SELECT l.commodity_type_id FROM lines l UNION SELECT l.capacity_unit_id FROM lines l
        UNION SELECT e.parent_entry_id FROM lines l JOIN dictionary_entry e ON e.id=l.commodity_type_id
        UNION SELECT s.region_id FROM verified p JOIN main_information m ON m.section_revision_id=p.main AND m.organization_id=p.organization_id
          JOIN production_site s ON s.main_information_id=m.id AND s.organization_id=p.organization_id
        UNION SELECT c.certificate_type_id FROM verified p JOIN certificate c ON c.section_revision_id=p.certificates AND c.organization_id=p.organization_id
      ) GROUP BY e.id,d.code
    ), company AS MATERIALIZED (
      SELECT p.id, p.bin, p.verified_at, p.has_pending_changes, m.id AS main_id,m.organization_id,
        m.name_en AS "companyNameEn",m.legal_name AS "legalName",o.name AS "organizationName",m.legal_address AS "legalAddress",
        coalesce(nullif(m.legal_form_source_name,''),(SELECT e.code FROM dictionary_entry e WHERE e.id=m.legal_form_id)) AS "legalFormSource",
        m.website,m.contact_email AS "companyEmail",m.company_phone AS "companyPhone",
        focal.full_name AS "focalName",focal.position AS "focalPosition",focal.email AS "focalEmail",focal.phone AS "focalPhone",
        coalesce(oked.codes,'') AS oked, n.workshop_count AS "workshopCount",n.utilisation_percent::text AS utilisation,
        (people.managers_count::bigint+people.engineers_count::bigint+people.production_workers_count::bigint)::float8 AS headcount,
        coalesce(cert.pairs,'') AS certificates,survey.visit_started_on::text AS "visitOn",
        ${effectiveTierSql(sql`p.id`,sql`survey.visit_started_on IS NOT NULL`,capabilities.manualTier)}::text AS tier,
        coalesce(m.unified_register_registered,false) AS "unifiedRegister",works_with_major_count(p.id) AS "worksWithCount",
        diligence.checked_on::text AS "checkedOn"
      FROM verified p JOIN organizations o ON o.id=p.organization_id AND o.bin=p.bin
      LEFT JOIN main_information m ON m.section_revision_id=p.main AND m.organization_id=p.organization_id
      LEFT JOIN production n ON n.section_revision_id=p.production AND n.organization_id=p.organization_id
      LEFT JOIN personnel people ON people.section_revision_id=p.personnel AND people.organization_id=p.organization_id
      LEFT JOIN due_diligence_record diligence ON diligence.profile_id=p.id AND diligence.organization_id=p.organization_id
      LEFT JOIN LATERAL (
        SELECT c.full_name,c.position,c.email,c.phone FROM contact c
        WHERE ${permissions.focal} AND c.section_revision_id=p.contacts AND c.organization_id=p.organization_id AND c.is_focal_point
        ORDER BY c.position_in_list,c.id LIMIT 1
      ) focal ON true
      LEFT JOIN LATERAL (
        SELECT string_agg(o.code,' | ' ORDER BY o.position,o.id) AS codes FROM main_information_oked o
        WHERE o.main_information_id=m.id AND o.organization_id=p.organization_id
      ) oked ON true
      LEFT JOIN LATERAL (
        SELECT string_agg(coalesce(label.label,c.custom_type_name,'')||': '||coalesce(c.expires_on::text,''),
          ' | ' ORDER BY c.position_in_list,c.id) AS pairs
        FROM certificate c JOIN certificate_identity i ON i.id=c.identity_id AND i.profile_id=p.id AND i.organization_id=p.organization_id
        JOIN file_object f ON f.id=c.file_object_id AND f.organization_id=p.organization_id
          AND f.data_class='b_manufacturer' AND f.purge_requested_at IS NULL
          AND (f.purpose='certificate_file' OR (c."group"='product' AND f.purpose='conformity_certificate'))
        JOIN revision_file_version capture ON capture.section_revision_id=p.certificates AND capture.organization_id=p.organization_id
          AND capture.file_object_id=f.id
        JOIN file_version v ON v.id=capture.file_version_id AND v.file_object_id=f.id
        JOIN review_decision item ON item.id=profile_review_effective_decision(p.id,p.organization_id,NULL,c.id,NULL,NULL) AND item.outcome='verified'
        LEFT JOIN review_decision file_decision ON file_decision.id=profile_review_effective_decision(p.id,p.organization_id,NULL,NULL,NULL,v.id)
        LEFT JOIN dictionary_labels label ON label.id=c.certificate_type_id AND label.dictionary='certificate_type'
        WHERE c.section_revision_id=p.certificates AND c.organization_id=p.organization_id AND NOT c.not_held
          AND (c.expires_on IS NULL OR c.expires_on>=${today}::date)
          AND file_decision.outcome IS DISTINCT FROM 'rejected'
          AND (file_decision.outcome='verified' OR profile_review_effective_section_acceptance(
            profile_review_effective_decision(p.id,p.organization_id,p.certificates),p.certificates,p.id,p.organization_id))
      ) cert ON true
      LEFT JOIN LATERAL (
        SELECT r.visit_started_on FROM site_survey_record r
        JOIN file_object f ON f.id=r.file_object_id AND f.organization_id=p.organization_id
          AND f.purpose='site_survey_report' AND f.data_class='c_imbc' AND f.purge_requested_at IS NULL
        JOIN file_version v ON v.id=r.file_version_id AND v.file_object_id=f.id AND v.storage_verified_at IS NOT NULL
        WHERE r.profile_id=p.id AND r.organization_id=p.organization_id AND r.result='yes'
          AND r.visit_started_on IS NOT NULL AND (r.expires_on IS NULL OR r.expires_on>${today}::date)
        ORDER BY r.visit_started_on DESC,r.recorded_at DESC,r.id DESC LIMIT 1
      ) survey ON true
      WHERE EXISTS (SELECT 1 FROM lines l WHERE l.profile_id=p.id)
    )
    ${budget ? sql`, facts AS MATERIALIZED (` : sql``}
    SELECT ${budget ? sql`l.position_in_list,l.identity_id,` : sql``} c.id AS "profileId",c.bin,c."companyNameEn",c."legalName",c."organizationName",c."legalFormSource",region.label AS region,site.city,c."legalAddress",
      site.address AS "productionAddress",c.website,c."companyEmail",c."companyPhone",c."focalName",c."focalPosition",
      c."focalEmail",c."focalPhone",c.oked,${lang ? sql`commodity_group.label` : sql`commodity_group.code`} AS "commodityGroup",commodity_type.label AS "commodityType",
      l.name_en AS "productNameEn",l.name_ru AS "productNameRu",l.tn_ved_code AS "tnVed",coalesce(k.codes,'') AS kpved,
      l.capacity_quantity::text AS "capacityQuantity",unit.label AS "capacityUnit",l.capacity_text AS "capacityText",
      c."workshopCount",c.utilisation,c.headcount,c.certificates,c."visitOn",c.tier,t.product_line_identity_id IS NOT NULL AS tier3,
      c."unifiedRegister",c."worksWithCount",c.verified_at AS "verifiedAt",c."checkedOn",c.has_pending_changes AS "pendingChanges"
    FROM lines l JOIN company c ON c.id=l.profile_id
    LEFT JOIN production_site site ON site.identity_id=l.production_site_identity_id AND site.main_information_id=c.main_id
      AND site.organization_id=l.organization_id
    LEFT JOIN dictionary_labels region ON region.id=site.region_id
    LEFT JOIN dictionary_labels commodity_type ON commodity_type.id=l.commodity_type_id AND commodity_type.dictionary='commodity_type'
    LEFT JOIN dictionary_labels commodity_group ON commodity_group.id=commodity_type.parent_entry_id AND commodity_group.dictionary='commodity_group'
    LEFT JOIN dictionary_labels unit ON unit.id=l.capacity_unit_id AND unit.dictionary='unit'
    LEFT JOIN classifications k ON k.id=l.id
    LEFT JOIN tier3 t ON t.id=c.id AND t.product_line_identity_id=l.identity_id
    ${budget ? sql`),
      totals AS MATERIALIZED (
        SELECT (SELECT exceeded FROM line_budget)
          OR coalesce(sum(octet_length(row_to_json(f)::text)),0)>${budget.factBytes}::bigint AS exceeded FROM facts f
      )
      SELECT f.*, totals.exceeded AS "overBudget" FROM totals
      LEFT JOIN facts f ON NOT totals.exceeded ORDER BY f."profileId",f.position_in_list,f.identity_id
    ` : sql`ORDER BY c.id,l.position_in_list,l.identity_id`}`);
  if (result.rows[0]?.overBudget) throw new CatalogExportWorkLimit();
  const eligibleIds = new Set<string>();
  // Bounded mode uses the empty stats row to distinguish a complete empty export from overflow.
  const rows = result.rows.filter(r => r.profileId !== null).map((r): CatalogExportRow => {
    eligibleIds.add(r.profileId);
    const quantity = productCapacitySchema.parse(r.capacityQuantity);
    const capacity = quantity === null ? r.capacityText : [quantity, r.capacityUnit].filter(Boolean).join(' ');
    // Delta v1.4: the short legal form in Russian (ТОО, АО), from the same verified legal name and ОПФ.
    const [english, primary] = exportCompanyNames(r.bin, r.companyNameEn, r.legalName, r.organizationName);
    return [r.bin,english,primary,legalFormShortRu(splitCompanyName(r.legalName,r.legalFormSource).legalForm),r.region,r.city,r.legalAddress,r.productionAddress,r.website,r.companyEmail,
      r.companyPhone,r.focalName,r.focalPosition,r.focalEmail,r.focalPhone,r.oked,r.commodityGroup,r.commodityType,
      r.productNameEn,r.productNameRu,r.tnVed,r.kpved,capacity,r.workshopCount,productCapacitySchema.parse(r.utilisation),
      r.headcount,r.certificates,r.visitOn!==null,day(r.visitOn),r.tier,r.tier3,
      r.unifiedRegister,r.worksWithCount,new Date(r.verifiedAt),day(r.checkedOn),r.pendingChanges];
  });
  return { rows, eligibleIds: [...eligibleIds] };
}
