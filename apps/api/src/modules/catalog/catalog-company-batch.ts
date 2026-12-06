import { catalogPublicCompanySchema, productCapacitySchema, type CatalogPublicCompany } from '@imbc/contracts';
import { sql } from 'drizzle-orm';
import type { Database } from '../../database/database.module.js';
import { legalFormFields } from './catalog-company-name.js';
import { catalogLegalFormAvailable } from './catalog-company-projector.js';
import { productionPhotoDetailsSql } from '../profiles/production-photo-projection.js';
import { effectiveTierSql } from '../profiles/profile-tier.js';
import { fileJoins, fileMetadata, itemIsVerified, reportMetadata, verifiedFile } from './catalog-company-batch-sql.js';

type PublicAccess = { focal: boolean; tier3: boolean };
type BatchRow = {
  page: Omit<CatalogPublicCompany, 'certificates' | 'verifiedSections'>;
  sections: CatalogPublicCompany['verifiedSections'];
};

/** One authority snapshot for the complete page. Only exact verified pointers can enter the DTO. */
export async function readCatalogCompanyBatch(tx: Database, ids: readonly string[], access: PublicAccess) {
  if (ids.length === 0) return [];
  const photo = productionPhotoDetailsSql(sql`q`);
  const legalForm = (await catalogLegalFormAvailable(tx)) ? sql`c.legal_form` : sql`null::text`;
  const result = await tx.execute<BatchRow>(sql`
    WITH selected AS MATERIALIZED (
      SELECT c.profile_id,c.organization_id,c.bin,c.name_en,c.name_ru,${legalForm} AS legal_form,c.region,c.commodity_groups,c.tnved_codes,
        c.main_tnved,c.headcount_total,c.unified_register,p.verified_at,p.registered_at,
        coalesce(p.update_status,'active') AS update_status,p.has_pending_changes AS pending_changes,
        d.checked_on,(d.enhanced='done') AS enhanced_done,(current_timestamp AT TIME ZONE 'Asia/Almaty')::date AS today
      FROM catalog_visible c JOIN manufacturer_profile p ON p.id=c.profile_id AND p.organization_id=c.organization_id
      JOIN due_diligence_record d ON d.profile_id=p.id AND d.organization_id=p.organization_id
      WHERE c.profile_id=ANY(${sql.param([...ids])}::uuid[]) AND catalog_projection_current_cached(c.profile_id)
    ), scopes AS MATERIALIZED (
      SELECT c.*,m.main,m.contacts,m.personnel,m.products,m.production,m.certificates,m.documents
      FROM selected c JOIN LATERAL (
        SELECT (array_agg(s.section_revision_id) FILTER (WHERE s.kind='main_information'))[1] AS main,
          (array_agg(s.section_revision_id) FILTER (WHERE s.kind='contacts'))[1] AS contacts,
          (array_agg(s.section_revision_id) FILTER (WHERE s.kind='personnel'))[1] AS personnel,
          (array_agg(s.section_revision_id) FILTER (WHERE s.kind='products'))[1] AS products,
          (array_agg(s.section_revision_id) FILTER (WHERE s.kind='production'))[1] AS production,
          (array_agg(s.section_revision_id) FILTER (WHERE s.kind='certificates'))[1] AS certificates,
          (array_agg(s.section_revision_id) FILTER (WHERE s.kind='documents'))[1] AS documents
        FROM catalog_projection_section s WHERE s.profile_id=c.profile_id AND s.organization_id=c.organization_id
        HAVING count(*)=7 AND count(DISTINCT s.kind)=7
      ) m ON true
    ), refs AS (
      SELECT e.id,e.parent_entry_id,d.code AS dictionary,
        jsonb_build_object('id',e.id,'code',e.code,'retired',e.retired_at IS NOT NULL,'names',n.names) AS product,
        jsonb_build_object('id',e.id,'code',e.code,'customNameAllowed',e.custom_name_allowed,'names',n.names) AS item,
        jsonb_build_object('id',e.id,'code',e.code,'names',n.names) AS region,e.code
      FROM dictionary_entry e JOIN dictionary d ON d.id=e.dictionary_id
      CROSS JOIN LATERAL (SELECT jsonb_build_object('kk',kk.name,'ru',ru.name,'en',en.name) AS names
        FROM (SELECT 1) one
        LEFT JOIN dictionary_entry_translation kk ON kk.dictionary_entry_id=e.id AND kk.language='kk'
        LEFT JOIN dictionary_entry_translation ru ON ru.dictionary_entry_id=e.id AND ru.language='ru'
        LEFT JOIN dictionary_entry_translation en ON en.dictionary_entry_id=e.id AND en.language='en') n
    ), lines AS MATERIALIZED (
      SELECT p.profile_id,l.* FROM scopes p JOIN product_line l ON l.section_revision_id=p.products AND l.organization_id=p.organization_id
      JOIN product_line_identity i ON i.id=l.identity_id AND i.profile_id=p.profile_id AND i.organization_id=p.organization_id
    )
    SELECT jsonb_build_object(
      'contractVersion',2,'view','public','profileId',p.profile_id,'bin',p.bin,'nameEn',p.name_en,'nameRu',p.name_ru,
      'legalForm',p.legal_form,'region',p.region,'commodityGroups',p.commodity_groups,'tnvedCodes',p.tnved_codes,'mainTnved',p.main_tnved,
      'headcountTotal',p.headcount_total,'siteSurveyed',survey.report IS NOT NULL,'tier',${effectiveTierSql(sql`p.profile_id`,sql`survey.report IS NOT NULL`)},
      'siteSurvey',survey.report,
      -- OPR-10 (06.12.2026): есть ли хоть одна запись обследования — как у одиночной страницы (loadCurrentCompanySurvey).
      'siteSurveyRecorded',EXISTS(SELECT 1 FROM site_survey_record r WHERE r.profile_id=p.profile_id AND r.organization_id=p.organization_id),
      'unifiedRegister',p.unified_register,'worksWithCount',works_with_major_count(p.profile_id),
      'updateStatus',p.update_status,'pendingChanges',p.pending_changes,
      'verifiedAt',to_char(p.verified_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'profileRegisteredAt',to_char(p.registered_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'companyPhone',m.company_phone,'companyEmail',m.contact_email,'legalName',m.legal_name,'suppliedNameEn',m.name_en,
      'diligence',jsonb_build_object('checkedOn',p.checked_on,'enhancedDone',p.enhanced_done),
      'regions',coalesce((SELECT jsonb_agg(f.code ORDER BY f.code) FROM catalog_profile_facet f
        WHERE f.profile_id=p.profile_id AND f.organization_id=p.organization_id AND f.facet='region'),'[]'::jsonb)
    ) || CASE WHEN ${access.focal} THEN jsonb_build_object('focalPoint',focal.contact) ELSE '{}'::jsonb END
      || CASE WHEN ${access.tier3} THEN jsonb_build_object('tier3Products',coalesce(tier3.items,'[]'::jsonb)) ELSE '{}'::jsonb END AS page,
    jsonb_build_object(
      'main_information',jsonb_build_object(
        'description',m.company_description,'logo',logo.file,
        'legalInformation',jsonb_build_object('legalName',m.legal_name,'alternativeName',m.name_en,'legalForm',coalesce(nullif(m.legal_form_source_name,''),legal.code),
          'directorFullName',m.director_full_name,'stateRegisteredOn',m.state_registered_on,'legalAddress',m.legal_address,
          'founders',coalesce((SELECT jsonb_agg(s.name ORDER BY s.position_in_list,s.id) FROM company_founder s
            WHERE s.main_information_id=m.id AND s.organization_id=p.organization_id),'[]'::jsonb),
          'oked',coalesce((SELECT jsonb_agg(jsonb_build_object('code',k.code,'name',k.source_name) ORDER BY k.position,k.id)
            FROM main_information_oked k WHERE k.main_information_id=m.id AND k.organization_id=p.organization_id),'[]'::jsonb)),
        'website',m.website,'companyPhone',m.company_phone,'contactEmail',m.contact_email,
        'registry',jsonb_build_object('registered',m.unified_register_registered,'firstInclusionOn',m.unified_register_first_inclusion_on),
        'regions',coalesce((SELECT jsonb_agg(r.region ORDER BY r.code) FROM refs r WHERE r.id IN (SELECT s.region_id FROM production_site s
          WHERE s.main_information_id=m.id AND s.organization_id=p.organization_id)),'[]'::jsonb),
        'sites',coalesce((SELECT jsonb_agg(jsonb_build_object('identityId',s.identity_id,'address',s.address,'city',s.city,
          'regionId',s.region_id,'regionCode',r.code) ORDER BY s.position_in_list,s.id) FROM production_site s LEFT JOIN refs r ON r.id=s.region_id
          WHERE s.main_information_id=m.id AND s.organization_id=p.organization_id),'[]'::jsonb)),
      'contacts',jsonb_build_object('contacts',coalesce(contacts.items,'[]'::jsonb)),
      'personnel',jsonb_build_object('managersCount',n.managers_count,'engineersCount',n.engineers_count,'productionWorkersCount',n.production_workers_count,
        'nonresidentCount',n.nonresident_count,'citizenCount',n.citizen_count,
        'citizenSharePct',round(100::numeric*n.citizen_count/nullif(n.managers_count::bigint+n.engineers_count::bigint+n.production_workers_count::bigint,0)),'totalHeadcount',n.managers_count::bigint+n.engineers_count::bigint+n.production_workers_count::bigint,
        'organisationCharts',coalesce(charts.items,'[]'::jsonb),'cvs',coalesce(cvs.items,'[]'::jsonb)),
      'products',jsonb_build_object('lines',coalesce(products.items,'[]'::jsonb),'selectedReferences',
        jsonb_build_object('commodityTypes',coalesce(product_refs.types,'[]'::jsonb),'tnVed',coalesce(product_refs.tnved,'[]'::jsonb),
          'kpved',coalesce(product_refs.kpved,'[]'::jsonb),'units',coalesce(product_refs.units,'[]'::jsonb)), 'extract',extract.file),
      'production',jsonb_build_object('areaSqm',production.area_sqm::text,'workshopCount',production.workshop_count,
        'utilisationPercent',production.utilisation_percent::text,'processes',coalesce(processes.items,'[]'::jsonb),
        'photos',coalesce(photos.items,'[]'::jsonb),'equipment',coalesce(equipment.items,'[]'::jsonb))
        || CASE WHEN photos.details IS NOT NULL THEN jsonb_build_object('photoDetails',photos.details) ELSE '{}'::jsonb END,
      'certificates',jsonb_build_object('certificates',coalesce(cert.items,'[]'::jsonb)),
      'documents',jsonb_build_object('documents',coalesce(doc.items,'[]'::jsonb))
    ) AS sections
    FROM scopes p
    LEFT JOIN main_information m ON m.section_revision_id=p.main AND m.organization_id=p.organization_id
    LEFT JOIN LATERAL (
      SELECT ${fileMetadata(sql`q.logo_file_id`)} AS file FROM main_information q
      ${fileJoins(sql`q.logo_file_id`,sql`p.main`,sql`ARRAY['company_logo']`)}
      WHERE q.section_revision_id=p.main AND q.organization_id=p.organization_id AND q.logo_file_id IS NOT NULL
    ) logo ON true
    LEFT JOIN dictionary_entry legal ON legal.id=m.legal_form_id
    LEFT JOIN personnel n ON n.section_revision_id=p.personnel AND n.organization_id=p.organization_id
    LEFT JOIN production ON production.section_revision_id=p.production AND production.organization_id=p.organization_id
    LEFT JOIN LATERAL (
      SELECT ${reportMetadata} AS report FROM site_survey_record q
      JOIN file_object f ON f.id=q.file_object_id AND f.organization_id=p.organization_id
        AND f.purpose='site_survey_report' AND f.data_class='c_imbc' AND f.purge_requested_at IS NULL
      JOIN file_version v ON v.id=q.file_version_id AND v.file_object_id=f.id AND v.storage_verified_at IS NOT NULL
      WHERE q.profile_id=p.profile_id AND q.organization_id=p.organization_id AND q.result='yes'
        AND q.visit_started_on IS NOT NULL AND (q.expires_on IS NULL OR q.expires_on>p.today)
      ORDER BY q.visit_started_on DESC,q.recorded_at DESC,q.id DESC LIMIT 1
    ) survey ON true
    LEFT JOIN LATERAL (
      SELECT jsonb_build_object('fullName',q.full_name,'position',q.position,'email',q.email,'phone',q.phone) AS contact FROM contact q
      WHERE ${access.focal} AND q.section_revision_id=p.contacts AND q.organization_id=p.organization_id AND q.is_focal_point
        AND nullif(q.full_name,'') IS NOT NULL AND nullif(q.position,'') IS NOT NULL AND nullif(q.email,'') IS NOT NULL AND nullif(q.phone,'') IS NOT NULL
      ORDER BY q.position_in_list,q.id LIMIT 1
    ) focal ON true
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('fullName',q.full_name,'position',q.position,'email',q.email,'phone',q.phone,
        'roleId',q.role_id,'role',r.product) ORDER BY q.position_in_list,q.id) AS items
      FROM contact q LEFT JOIN refs r ON r.id=q.role_id
      WHERE q.section_revision_id=p.contacts AND q.organization_id=p.organization_id AND NOT q.is_focal_point
    ) contacts ON true
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(${fileMetadata(sql`q.file_object_id`)} ORDER BY q.position_in_list,q.id) AS items
      FROM personnel_org_chart q ${fileJoins(sql`q.file_object_id`,sql`p.personnel`,sql`ARRAY['organisation_chart']`)}
      WHERE q.personnel_id=n.id AND q.organization_id=p.organization_id
    ) charts ON true
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(${fileMetadata(sql`q.file_object_id`)} ORDER BY q.position_in_list,q.id) AS items
      FROM personnel_cv q ${fileJoins(sql`q.file_object_id`,sql`p.personnel`,sql`ARRAY['cv']`)}
      WHERE q.personnel_id=n.id AND q.organization_id=p.organization_id
    ) cvs ON true
    LEFT JOIN LATERAL (
      SELECT ${fileMetadata(sql`q.unified_register_extract_id`)} AS file FROM products_section q
      ${fileJoins(sql`q.unified_register_extract_id`,sql`p.products`,sql`ARRAY['unified_register_extract']`)}
      WHERE q.section_revision_id=p.products AND q.organization_id=p.organization_id AND q.unified_register_extract_id IS NOT NULL
    ) extract ON true
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(r.product || jsonb_build_object('group',CASE WHEN g.dictionary='commodity_group' THEN g.product END)
        ORDER BY q.first_line_order,q.first_line,q.first_field,r.id) FILTER (WHERE r.dictionary='commodity_type') AS types,
        jsonb_agg(r.product ORDER BY q.first_line_order,q.first_line,q.first_field,r.id) FILTER (WHERE r.dictionary='tn_ved') AS tnved,
        jsonb_agg(r.product ORDER BY q.first_line_order,q.first_line,q.first_field,r.id) FILTER (WHERE r.dictionary='kpved') AS kpved,
        jsonb_agg(r.product ORDER BY q.first_line_order,q.first_line,q.first_field,r.id) FILTER (WHERE r.dictionary='unit') AS units
      FROM (
        SELECT DISTINCT ON (r.id) r.id,l.position_in_list AS first_line_order,l.identity_id AS first_line,r.position AS first_field
        FROM lines l CROSS JOIN LATERAL (SELECT id,position FROM (VALUES(l.commodity_type_id,0::bigint),(l.tn_ved_entry_id,1),(l.capacity_unit_id,2)) a(id,position)
          UNION ALL SELECT k.kpved_entry_id,2+row_number() OVER (ORDER BY k.position_in_list,k.id) FROM product_line_kpved k
          WHERE k.product_line_id=l.id AND k.organization_id=p.organization_id) r
        WHERE l.profile_id=p.profile_id AND r.id IS NOT NULL ORDER BY r.id,l.position_in_list,l.identity_id,r.position
      ) q JOIN refs r ON r.id=q.id LEFT JOIN refs g ON g.id=r.parent_entry_id
    ) product_refs ON true
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('identityId',q.identity_id,'group',q."group",'certificateType',r.item,'customTypeName',q.custom_type_name,
        'notHeld',q.not_held,'number',q.number,'issuingBody',q.issuing_body,'issuedOn',q.issued_on,'expiresOn',q.expires_on,
        'verified',true,'validity',CASE WHEN q.not_held THEN 'absence' WHEN q.expires_on<p.today THEN 'expired' ELSE 'valid' END,
        'file',CASE WHEN q.file_object_id IS NOT NULL THEN ${fileMetadata(sql`q.file_object_id`)} END)
        ORDER BY q.position_in_list,q.id) AS items,
        array_agg(q.identity_id) FILTER (WHERE NOT q.not_held) AS held
      FROM certificate q JOIN certificate_identity i ON i.id=q.identity_id AND i.profile_id=p.profile_id AND i.organization_id=p.organization_id
      ${fileJoins(sql`q.file_object_id`,sql`p.certificates`,sql`CASE WHEN q."group"='product' THEN ARRAY['certificate_file','conformity_certificate'] ELSE ARRAY['certificate_file'] END`)}
      ${itemIsVerified(sql`q.id`,false)} LEFT JOIN refs r ON r.id=q.certificate_type_id AND r.dictionary='certificate_type'
      WHERE q.section_revision_id=p.certificates AND q.organization_id=p.organization_id AND (q.not_held OR (${verifiedFile(sql`p.certificates`)}))
    ) cert ON true
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('identityId',l.identity_id,'source',l.source,'nameEn',l.name_en,'nameRu',l.name_ru,
        'commodityTypeId',l.commodity_type_id,'tnVedCode',l.tn_ved_code,'tnVedEntryId',l.tn_ved_entry_id,
        'kpved',coalesce((SELECT jsonb_agg(jsonb_build_object('code',k.code,'sourceName',k.source_name,'entryId',k.kpved_entry_id)
          ORDER BY k.position_in_list,k.id) FROM product_line_kpved k WHERE k.product_line_id=l.id AND k.organization_id=p.organization_id),'[]'::jsonb),
        'capacityQuantity',l.capacity_quantity::text,'capacityUnitId',l.capacity_unit_id,'capacityText',l.capacity_text,
        'inCountryValueShare',l.in_country_value_share::text,'enstruCode',l.enstru_code,'enstruName',l.enstru_name,
        'unifiedRegisterRegistrationNumber',l.unified_register_registration_number,'unifiedRegisterActive',l.unified_register_active,
        'unifiedRegisterIncludedOn',l.unified_register_included_on,'productionSiteIdentityId',l.production_site_identity_id,'note',l.note,
        'certificateIdentityIds',coalesce((SELECT jsonb_agg(q.certificate_identity_id ORDER BY q.certificate_identity_id) FROM product_line_certificate q
          WHERE q.product_line_id=l.id AND q.organization_id=p.organization_id AND q.certificate_identity_id=ANY(cert.held)),'[]'::jsonb))
        ORDER BY l.position_in_list,l.identity_id) AS items FROM lines l WHERE l.profile_id=p.profile_id
    ) products ON true
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(r.product ORDER BY q.process_entry_id) AS items FROM production_process q JOIN refs r ON r.id=q.process_entry_id
      WHERE q.production_id=production.id AND q.organization_id=p.organization_id
    ) processes ON true
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(${fileMetadata(sql`q.file_object_id`)} ORDER BY q.position_in_list,q.id) AS items,
        jsonb_agg(jsonb_build_object('fileId',q.file_object_id,'category',${photo.category},'caption',${photo.caption}) ORDER BY q.position_in_list,q.id)
          FILTER (WHERE v.storage_verified_at IS NOT NULL AND coalesce(v.detected_media_type,v.declared_media_type) IN ('image/png','image/jpeg')
            AND (${photo.caption} IS NOT NULL OR ${photo.category}<>'inside')) AS details FROM production_photo q
      ${fileJoins(sql`q.file_object_id`,sql`p.production`,sql`ARRAY['production_photo']`)}
      WHERE q.production_id=production.id AND q.organization_id=p.organization_id
    ) photos ON true
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('name',q.name,'typeId',q.equipment_type_id,'quantity',q.quantity,'type',r.product,
        'photo',CASE WHEN q.photo_file_id IS NOT NULL THEN ${fileMetadata(sql`q.photo_file_id`)} END,
        'productIdentityIds',coalesce((SELECT jsonb_agg(l.product_line_identity_id ORDER BY l.product_line_identity_id)
          FROM equipment_product_line l WHERE l.equipment_item_id=q.id AND l.organization_id=p.organization_id),'[]'::jsonb))
        ORDER BY q.position_in_list,q.id) AS items FROM equipment_item q LEFT JOIN refs r ON r.id=q.equipment_type_id
      ${fileJoins(sql`q.photo_file_id`,sql`p.production`,sql`ARRAY['production_photo']`)}
      WHERE q.section_revision_id=p.production AND q.organization_id=p.organization_id
    ) equipment ON true
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('identityId',q.identity_id,'documentType',r.item,'customName',q.custom_name,
        'verified',true,'file',${fileMetadata(sql`q.file_object_id`)}) ORDER BY q.position_in_list,q.id) AS items FROM document q
      JOIN document_identity i ON i.id=q.identity_id AND i.profile_id=p.profile_id AND i.organization_id=p.organization_id
      ${fileJoins(sql`q.file_object_id`,sql`p.documents`,sql`ARRAY['document_file']`)}
      ${itemIsVerified(sql`q.id`,true)} LEFT JOIN refs r ON r.id=q.document_type_id AND r.dictionary='document_type'
      WHERE q.section_revision_id=p.documents AND q.organization_id=p.organization_id AND (${verifiedFile(sql`p.documents`)})
    ) doc ON true
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('productLineIdentityId',l.identity_id,'nameEn',l.name_en,'nameRu',l.name_ru)
        ORDER BY l.position_in_list,l.identity_id) AS items FROM lines l
      JOIN catalog_tier3_product t ON t.profile_id=l.profile_id AND t.product_line_identity_id=l.identity_id
      JOIN LATERAL agar_cdp_expected_tier3(p.profile_id) expected ON expected.product_line_identity_id=l.identity_id
      WHERE ${access.tier3} AND l.profile_id=p.profile_id
    ) tier3 ON true`);
  const indexed = new Map(result.rows.map(({ page, sections }) => {
    sections.products.lines = sections.products.lines.map((line) => ({ ...line, capacityQuantity: productCapacitySchema.parse(line.capacityQuantity) }));
    sections.production.areaSqm = productCapacitySchema.parse(sections.production.areaSqm);
    sections.production.utilisationPercent = productCapacitySchema.parse(sections.production.utilisationPercent);
    // Delta v1.4: the short legal form as a code and in Russian (pull API `legalFormShort`).
    return [page.profileId, catalogPublicCompanySchema.parse({ ...page, ...legalFormFields(page.legalForm), verifiedSections: sections,
      certificates: sections.certificates.certificates.filter((c) => !c.notHeld).map((c) => ({
        type: c.certificateType?.code ?? c.customTypeName ?? '', validUntil: c.expiresOn,
      })),
    })];
  }));
  return ids.flatMap((id) => indexed.has(id) ? [indexed.get(id)!] : []);
}
