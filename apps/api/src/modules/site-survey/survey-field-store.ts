import {
  smeSurveyFieldViewSchema,
  surveySiteChoicesSchema,
  type SurveySitePin,
  type SurveySiteOption,
  type SmeSurveyFieldInput,
} from '@imbc/contracts';
import { sql } from 'drizzle-orm';
import type { AuditService } from '../../common/audit.service.js';
import type { Database } from '../../database/database.module.js';
import { isUuid, notFound } from '../../common/actor-transaction.js';
import { ProblemException } from '../../common/problem.js';
import type { AuthUser } from '../auth/auth.types.js';
import { taskDetail, forbidden } from '../sme-tasks/sme-task-store.js';
import { lockedSurveyRecord, surveyViews } from './survey-store.js';
import type { SurveyScope } from './survey-scope.js';
import { surveyAssessment } from './survey-assessment.js';
export const fieldChanged = () =>
  new ProblemException(409, 'survey_task_changed', 'Задача или редакция площадки изменилась.');
const siteFields = sql`ps.identity_id as "siteId",m.section_revision_id as "revisionId",ps.address,ps.city`;
export async function surveySiteChoices(tx: Database, scope: SurveyScope) {
  const sites = (
    await tx.execute(sql`select ${siteFields} from profile_section sec join main_information m on m.section_revision_id=sec.verified_revision_id and m.organization_id=sec.organization_id
    join production_site ps on ps.main_information_id=m.id and ps.organization_id=m.organization_id where sec.profile_id=${scope.profileId}::uuid and sec.organization_id=${scope.organizationId}::uuid and sec.kind='main_information'
    order by ps.position_in_list,ps.id`)
  ).rows;
  return surveySiteChoicesSchema.parse({ profileId: scope.profileId, sites });
}
export async function storedSite(
  tx: Database,
  requestId: string,
  kind: 'requested' | 'result',
): Promise<SurveySiteOption | null> {
  const r =
    await tx.execute<SurveySiteOption>(sql`select ${siteFields} from sme_inspection_site x join production_site ps on ps.id=x.production_site_id join main_information m on m.id=ps.main_information_id
     where x.request_id=${requestId}::uuid and x.kind=${kind}`);
  return r.rows[0] ?? null;
}
export function sameSite(a: SurveySitePin | null, b: SurveySitePin | null) {
  return a === null ? b === null : b !== null && a.siteId === b.siteId && a.revisionId === b.revisionId;
}
export async function saveSite(
  tx: Database,
  scope: SurveyScope,
  requestId: string,
  pin: SurveySitePin,
  kind: 'requested' | 'result',
  resultId: string | null,
) {
  const r = await tx.execute(sql`insert into sme_inspection_site(request_id,kind,production_site_id,result_id)
    select ${requestId}::uuid,${kind},ps.id,${resultId}::uuid from production_site ps join main_information m on m.id=ps.main_information_id and m.organization_id=ps.organization_id
    join section_revision rev on rev.id=m.section_revision_id join profile_section sec on sec.id=rev.profile_section_id
    where ps.identity_id=${pin.siteId}::uuid and m.section_revision_id=${pin.revisionId}::uuid and sec.profile_id=${scope.profileId}::uuid
    and sec.organization_id=${scope.organizationId}::uuid and sec.kind='main_information' and (sec.verified_revision_id=rev.id or
      (${kind}='result' and exists(select 1 from sme_inspection_site x where x.request_id=${requestId}::uuid and x.kind='requested' and x.production_site_id=ps.id)))
    returning request_id`);
  if (r.rows.length !== 1) throw fieldChanged();
}
export async function fieldView(tx: Database, a: AuthUser, scope: SurveyScope, requestId: string) {
  if (a.role !== 'expert' || !isUuid(requestId)) throw notFound();
  const task = (await taskDetail(tx, a, 'site_inspection', requestId)).task;
  if (task.profileId !== scope.profileId || task.owner?.id !== a.id) throw notFound();
  const requestedSite = await storedSite(tx, requestId, 'requested'),
    resultSite = await storedSite(tx, requestId, 'result');
  const linked = (
    await tx.execute<{ id: string }>(
      sql`select survey_result_id as id from sme_task_event where survey_request_id=${requestId}::uuid and action='complete' and survey_result_id is not null`,
    )
  ).rows[0];
  const r = linked ? await lockedSurveyRecord(tx, scope, linked.id) : null;
  return smeSurveyFieldViewSchema.parse({
    requestId,
    profileId: scope.profileId,
    requestedSite,
    resultSite,
    sites: !task.closedAt ? (await surveySiteChoices(tx, scope)).sites : [],
    result: r ? (await surveyViews(tx, scope, [r]))[0] : null,
    assessmentPercent: r ? await surveyAssessment(tx, r.id) : null,
  });
}
export async function lockField(
  tx: Database,
  a: AuthUser,
  scope: SurveyScope,
  id: string,
  input: SmeSurveyFieldInput,
  replayId?: string,
) {
  if (a.role !== 'expert' || !isUuid(id)) throw forbidden();
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('sme-survey:'||${id}::text,0))`);
  const task = (await taskDetail(tx, a, 'site_inspection', id)).task;
  if (task.profileId !== scope.profileId || task.owner?.id !== a.id) throw forbidden();
  if (replayId) {
    const r = (
      await tx.execute(
        sql`select 1 from sme_inspection_site where request_id=${id}::uuid and kind='result' and result_id=${replayId}::uuid`,
      )
    ).rows;
    if (r.length !== 1) throw fieldChanged();
    return;
  }
  if (task.closedAt || task.status !== 'in_progress' || task.revision !== input.expectedRevision) throw fieldChanged();
  const requested = await storedSite(tx, id, 'requested');
  if (
    requested
      ? !sameSite(requested, input.site)
      : !(await surveySiteChoices(tx, scope)).sites.some((v) => sameSite(v, input.site))
  )
    throw fieldChanged();
  const today = (
    await tx.execute<{ today: string }>(sql`select (clock_timestamp() at time zone 'Asia/Almaty')::date::text as today`)
  ).rows[0]!.today;
  if (input.visitStartedOn > today || (input.visitEndedOn && input.visitEndedOn > today))
    throw new ProblemException(400, 'invalid_request', 'Дата визита не может быть в будущем.');
}
export async function finishField(
  tx: Database,
  audit: AuditService,
  a: AuthUser,
  scope: SurveyScope,
  id: string,
  recordId: string,
  pin: SurveySitePin,
  ip: string | null,
) {
  const added = await tx.execute<{
    revision: string;
  }>(sql`insert into sme_task_event(survey_request_id,action,actor_id,previous_owner_id,owner_id,survey_result_id,occurred_at)
     values(${id}::uuid,'complete',${a.id}::uuid,${a.id}::uuid,${a.id}::uuid,${recordId}::uuid,clock_timestamp()) returning revision::text as revision`);
  await saveSite(tx, scope, id, pin, 'result', recordId);
  await audit.record(
    {
      userId: a.id,
      organizationId: a.organizationId,
      action: 'sme_task.complete',
      objectType: 'sme_task',
      objectId: id,
      diff: { kind: 'site_inspection', previousOwnerId: a.id, ownerId: a.id, revision: added.rows[0]!.revision },
      ip,
    },
    tx,
  );
}
