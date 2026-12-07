import{siteSurveyedPredicate}from'../site-survey/survey-state.js';
import { legalFormPrefixPhrases } from '@imbc/contracts';
import { sql, type SQL } from 'drizzle-orm';
import { profileCandidateRevisionSql } from '../profiles/profile-candidate.js';
import { effectiveTierSql } from '../profiles/profile-tier.js';
import { projectionGuard } from './projection-guard.js';
const escapeRegex = (value: string) => value.replace(/[.*+?^$()|[\]\\{}]/g, (c) => '\\' + c);
const FORM_PREFIX = '^\\s*(' + legalFormPrefixPhrases().map(escapeRegex).join('|') + ')(\\s+|(?=["«“„]))';
/**
 * Delta v1.4: ordering key of the internal catalogue — the full legal name without a leading legal form and quotes,
 * so that rows sort by the short name the page shows. Display names themselves come from catalogCompanyNames.
 */
export const companySortNameSql = (name: SQL) => sql`lower(btrim(regexp_replace(${name},${FORM_PREFIX},'','i'),${' "«»“”„'}))`;
/** Bounded relational projection of the current producer graph, including incomplete profiles. No Class C rows. */
export type CatalogSelectionCapabilities = { manualTier: boolean; registryArchive: boolean; projectionCache: boolean };
export const currentCatalogCapabilities = { manualTier: true, registryArchive: true, projectionCache: true } satisfies CatalogSelectionCapabilities;
export function catalogInternalCte(capabilities: CatalogSelectionCapabilities = currentCatalogCapabilities){return sql`
with chosen as (
 select s.profile_id,s.organization_id,s.kind,r.id as revision_id from profile_section s
 left join section_revision r on r.id=${profileCandidateRevisionSql('s')} and r.profile_section_id=s.id and r.organization_id=s.organization_id
), products as (
 select c.profile_id,p.* from chosen c join product_line p on p.section_revision_id=c.revision_id and p.organization_id=c.organization_id where c.kind='products'
), certs as (
 select c.profile_id,b.*,coalesce(e.code,b.custom_type_name) as type_code,
 coalesce(item.outcome='verified' and fd.outcome is distinct from 'rejected' and (fd.outcome='verified' or profile_review_effective_section_acceptance(profile_review_effective_decision(c.profile_id,c.organization_id,c.revision_id),c.revision_id,c.profile_id,c.organization_id)) and cap.file_version_id is not null,false) as verified
 from chosen c join certificate b on b.section_revision_id=c.revision_id and b.organization_id=c.organization_id
 left join dictionary_entry e on e.id=b.certificate_type_id
 left join revision_file_version cap on cap.section_revision_id=b.section_revision_id and cap.organization_id=b.organization_id and cap.file_object_id=b.file_object_id
 left join review_decision item on item.id=profile_review_effective_decision(c.profile_id,c.organization_id,null,b.id,null,null)
 left join review_decision fd on fd.id=profile_review_effective_decision(c.profile_id,c.organization_id,null,null,null,cap.file_version_id)
 where c.kind='certificates'
), catalog_visible as (
 select p.id as profile_id,p.organization_id,o.bin,names.name_ru,coalesce(nullif(nullif(btrim(m.name_en),''),o.bin),names.name_ru) as name_en,
 o.name as organization_name,m.legal_name,m.name_en as alternative_name,coalesce(nullif(m.legal_form_source_name,''),legal_form.code) as legal_form_source,
 ${companySortNameSql(sql`names.name_ru`)} as name_sort,
 regexp_replace(translate(lower(normalize(concat_ws(' ',names.name_ru,m.name_en,o.name))),'қғәіңөұүһё','кгаиноуухе'),'[^[:alnum:]]+',' ','g') as name_normalized,
 coalesce(regions.codes[1],'') as region,coalesce(regions.codes,'{}'::text[]) as regions,
 coalesce((select array_agg(distinct parent.code::commodity_group) from products line join dictionary_entry e on e.id=line.commodity_type_id
   join dictionary_entry parent on parent.id=e.parent_entry_id join dictionary d on d.id=parent.dictionary_id and d.code='commodity_group' where line.profile_id=p.id),'{}'::commodity_group[]) as commodity_groups,
 coalesce((select array_agg(distinct e.code) from products line join dictionary_entry e on e.id=line.commodity_type_id where line.profile_id=p.id),'{}'::text[]) as commodity_types,
 coalesce((select array_agg(distinct line.tn_ved_code) from products line where line.profile_id=p.id and nullif(trim(line.tn_ved_code),'') is not null),'{}'::text[]) as tnved_codes,
 coalesce((select array_agg(distinct k.code) from products line join product_line_kpved k on k.product_line_id=line.id and k.organization_id=line.organization_id where line.profile_id=p.id),'{}'::text[]) as kpved_codes,
 coalesce((select array_agg(k.code order by k.position) from main_information_oked k where k.main_information_id=m.id and k.organization_id=m.organization_id),'{}'::text[]) as oked_codes,
 coalesce((select array_agg(distinct c.type_code) from certs c where c.profile_id=p.id and not c.not_held and c.type_code is not null),'{}'::text[]) as certificate_types,
 (select line.tn_ved_code from products line where line.profile_id=p.id and nullif(trim(line.tn_ved_code),'') is not null order by line.position_in_list,line.identity_id limit 1) as main_tnved,
 case when n.managers_count is not null and n.engineers_count is not null and n.production_workers_count is not null
 then n.managers_count::bigint+n.engineers_count::bigint+n.production_workers_count::bigint else null end as headcount_total,
 case when published.profile_id is not null then ${siteSurveyedPredicate(sql`p.id`,sql`p.organization_id`,sql`(current_timestamp at time zone 'Asia/Almaty')::date`)} else null end as site_surveyed,
 case when published.profile_id is null then null else ${effectiveTierSql(sql`p.id`,siteSurveyedPredicate(sql`p.id`,sql`p.organization_id`,sql`(current_timestamp at time zone 'Asia/Almaty')::date`),capabilities.manualTier)} end as tier,coalesce(m.unified_register_registered,false) as unified_register,
 p.update_status,p.has_pending_changes as pending_changes,p.verified_at,p.status as profile_status,published.profile_id is not null as published,
 jsonb_build_object('certificateEvidence',coalesce((select jsonb_agg(jsonb_build_object('type',c.type_code,'customTypeName',c.custom_type_name,'expiresOn',c.expires_on,'notHeld',c.not_held,'verified',c.verified)) from certs c where c.profile_id=p.id),'[]'::jsonb)) as card
 from manufacturer_profile p join organizations o on o.id=p.organization_id
 left join chosen main on main.profile_id=p.id and main.organization_id=p.organization_id and main.kind='main_information'
 left join main_information m on m.section_revision_id=main.revision_id and m.organization_id=main.organization_id
 cross join lateral(select coalesce(nullif(nullif(btrim(m.legal_name),''),o.bin),nullif(btrim(o.name),''),o.bin) as name_ru) names
 left join dictionary_entry legal_form on legal_form.id=m.legal_form_id
 left join chosen personnel on personnel.profile_id=p.id and personnel.organization_id=p.organization_id and personnel.kind='personnel'
 left join personnel n on n.section_revision_id=personnel.revision_id and n.organization_id=personnel.organization_id
 left join public.catalog_visible published on published.profile_id=p.id and published.organization_id=p.organization_id and ${projectionGuard(sql`p.id`, capabilities.projectionCache)}
 left join lateral(select array_agg(distinct e.code order by e.code) as codes from production_site s join dictionary_entry e on e.id=s.region_id
   where s.main_information_id=m.id and s.organization_id=m.organization_id and e.code<>'') regions on true
 ${capabilities.registryArchive ? sql`where not exists(select from public.admin_registry_state archive where archive.profile_id=p.id and archive.archived)` : sql``}
)`;}
