import {
  smeInspectionHistoryPageSchema,
  smePlannedSurveyViewSchema,
  type SurveySitePin,
  type SmePlannedSurveyInput,
} from '@imbc/contracts';
import { sql } from 'drizzle-orm';
import type { Database } from '../../database/database.module.js';
import { ProblemException } from '../../common/problem.js';
import { fieldChanged, surveySiteChoices } from './survey-field-store.js';
import type { SurveyScope } from './survey-scope.js';

export async function plannedSurveyView(tx: Database, scope: SurveyScope) {
  const org = (
    await tx.execute<{ bin: string | null }>(
      sql`select case when bin ~ '^[0-9]{12}$' then bin end as bin from organizations where id=${scope.organizationId}::uuid`,
    )
  ).rows[0];
  return smePlannedSurveyViewSchema.parse({
    ...(await surveySiteChoices(tx, scope)),
    companyName: scope.organizationName,
    bin: org?.bin ?? null,
  });
}
export async function selectPlannedSite(
  tx: Database,
  scope: SurveyScope,
  input: SmePlannedSurveyInput,
  replay?: string,
) {
  if (replay) {
    const match = (
      await tx.execute(sql`select 1 from sme_planned_inspection_site x join production_site ps on ps.id=x.production_site_id join main_information m on m.id=ps.main_information_id
    where x.result_id=${replay}::uuid and ps.identity_id=${input.site.siteId}::uuid and m.section_revision_id=${input.site.revisionId}::uuid`)
    ).rows;
    if (!match.length) throw fieldChanged();
    return;
  }
  const selected =
    await tx.execute(sql`select ps.id from profile_section sec join main_information m on m.section_revision_id=sec.verified_revision_id and m.organization_id=sec.organization_id
  join production_site ps on ps.main_information_id=m.id and ps.organization_id=m.organization_id
  where sec.profile_id=${scope.profileId}::uuid and sec.organization_id=${scope.organizationId}::uuid and sec.kind='main_information'
  and m.section_revision_id=${input.site.revisionId}::uuid and ps.identity_id=${input.site.siteId}::uuid for share of sec`);
  if (!selected.rows.length) throw fieldChanged();
  const today = (
    await tx.execute<{ v: string }>(sql`select (clock_timestamp() at time zone 'Asia/Almaty')::date::text v`)
  ).rows[0]!.v;
  if (input.visitStartedOn > today || (input.visitEndedOn && input.visitEndedOn > today))
    throw new ProblemException(400, 'invalid_request', 'Дата визита не может быть в будущем.');
}
export async function savePlannedSite(tx: Database, scope: SurveyScope, resultId: string, site: SurveySitePin) {
  const result = await tx.execute(sql`insert into sme_planned_inspection_site(result_id,production_site_id)
  select ${resultId}::uuid,ps.id from production_site ps join main_information m on m.id=ps.main_information_id and m.organization_id=ps.organization_id
  join profile_section sec on sec.verified_revision_id=m.section_revision_id and sec.organization_id=m.organization_id
  where sec.kind='main_information' and sec.profile_id=${scope.profileId}::uuid and ps.identity_id=${site.siteId}::uuid and m.section_revision_id=${site.revisionId}::uuid returning result_id`);
  if (!result.rows.length) throw fieldChanged();
}
export async function inspectionHistory(tx: Database, scope: SurveyScope, page: { offset: number; limit: number }) {
  const r = (
    await tx.execute<{ total: number; items: unknown[] }>(sql`with base as (
  select s.id,s.visit_started_on,s.result,s.recorded_at from site_survey_record s where s.profile_id=${scope.profileId}::uuid and s.organization_id=${scope.organizationId}::uuid
 ), page as (select * from base order by visit_started_on desc nulls last,recorded_at desc,id desc limit ${page.limit} offset ${page.offset})
 select (select count(*)::int from base) total,coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'visitStartedOn',p.visit_started_on,'result',p.result,
 'origin',case when independent.result_id is not null then 'planned' when assigned.result_id is not null then 'requested' else 'unknown' end,
 'site',case when ps.id is not null then jsonb_build_object('siteId',ps.identity_id,'revisionId',m.section_revision_id,'address',ps.address,'city',ps.city) end)
 order by p.visit_started_on desc nulls last,p.recorded_at desc,p.id desc) from page p left join sme_planned_inspection_site independent on independent.result_id=p.id
 left join sme_inspection_site assigned on assigned.result_id=p.id and assigned.kind='result'
 left join production_site ps on ps.id=coalesce(independent.production_site_id,assigned.production_site_id)
 left join main_information m on m.id=ps.main_information_id),'[]') items`)
  ).rows[0]!;
  return smeInspectionHistoryPageSchema.parse({ profileId: scope.profileId, ...page, ...r });
}
