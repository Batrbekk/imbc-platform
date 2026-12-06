import { imbcAssessmentBand, imbcAssessmentReadSchema, type ImbcAssessmentRead } from '@imbc/contracts';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { ActorDenied, actorTransaction, isUuid, notFound } from '../../common/actor-transaction.js';
import type { AuditService } from '../../common/audit.service.js';
import { policyForTransaction } from '../../common/policy.js';
import { parseResponse } from '../../common/response.js';
import type { Database } from '../../database/database.module.js';
import type { AuthUser } from '../auth/auth.types.js';
import type { SurveyScope } from './survey-scope.js';

/**
 * «Оценка IMBC» (просьба IMBC 03.12.2026, B12; решение команды 05.12.2026). Запись — только Специалист IMBC и только
 * в его собственной записи обследования (форма «Запись обследования площадки»), той же транзакцией и с событием журнала.
 * Права — `imbc_assessment.*` в packages/contracts/src/policy-rules.ts (GEN-08).
 */
export const IMBC_ASSESSMENT_RECORDED = 'imbc_assessment.recorded';

/** До изменений: оценку несёт только SME с правом записи (иначе 403 с записью отказа в журнале). */
export async function assertAssessmentWriter(tx: Database, actor: AuthUser) {
  const policy = await policyForTransaction(tx);
  if (actor.role !== 'expert' || actor.organizationType !== 'imbc' || policy.can(actor.role, 'imbc_assessment.write', 'c_imbc') !== 'all')
    throw new ActorDenied();
}

/** Оценка к только что записанной записи обследования того же SME; триггер 0122 ещё раз сверяет автора и запись. */
export async function saveSurveyAssessment(
  tx: Database,
  audit: AuditService,
  actor: AuthUser,
  scope: SurveyScope,
  surveyRecordId: string,
  percent: number,
  ip: string | null,
) {
  const id = (
    await tx.execute<{ id: string }>(sql`insert into imbc_assessment(profile_id,organization_id,survey_record_id,percent,source,recorded_by,recorded_at,updated_at)
      values(${scope.profileId}::uuid,${scope.organizationId}::uuid,${surveyRecordId}::uuid,${percent},'expert',${actor.id}::uuid,clock_timestamp(),clock_timestamp())
      returning id`)
  ).rows[0]!.id;
  await audit.record(
    {
      userId: actor.id,
      organizationId: actor.organizationId,
      action: IMBC_ASSESSMENT_RECORDED,
      objectType: 'site_survey_record',
      objectId: surveyRecordId,
      diff: { assessmentId: id, profileId: scope.profileId, percent, source: 'expert' },
      ip,
    },
    tx,
  );
}

/** Оценка, записанная с этим результатом обследования, или null. */
export async function surveyAssessment(tx: Database, surveyRecordId: string): Promise<number | null> {
  const row = (
    await tx.execute<{ percent: number }>(
      sql`select percent::float8 as percent from imbc_assessment where survey_record_id=${surveyRecordId}::uuid`,
    )
  ).rows[0];
  return row ? Number(row.percent) : null;
}

/**
 * A-06: оценки визитов к записям обследования для чтения (список и карточка записи). Только роли с
 * `imbc_assessment.read`; у прочих читателей поле отсутствует. Квитанции записи не трогает.
 */
export async function withSurveyAssessments<T extends { id: string }>(tx: Database, actor: AuthUser, views: T[]) {
  if (!views.length) return views;
  const policy = await policyForTransaction(tx);
  if (actor.organizationType !== 'imbc' || policy.can(actor.role, 'imbc_assessment.read', 'c_imbc') !== 'all') return views;
  const rows = (
    await tx.execute<{ id: string; percent: number }>(
      sql`select survey_record_id::text as id,percent::float8 as percent from imbc_assessment
        where survey_record_id=any(${sql.param(views.map((view) => view.id))}::uuid[])`,
    )
  ).rows;
  const byRecord = new Map(rows.map((row) => [row.id, Number(row.percent)]));
  return views.map((view) => ({ ...view, assessmentPercent: byRecord.get(view.id) ?? null }));
}

/** Текущая оценка компании из вида imbc_assessment_current (0122). */
export async function currentAssessment(tx: Database, profileId: string) {
  const row = (
    await tx.execute<{ percent: number; visitOn: string | null; source: 'expert' | 'analyst_workbook'; surveyRecordId: string | null }>(sql`
      select percent::float8 as percent,visit_on::text as "visitOn",source,survey_record_id as "surveyRecordId"
      from imbc_assessment_current where profile_id=${profileId}::uuid`)
  ).rows[0];
  if (!row) return null;
  const percent = Number(row.percent);
  return { percent, band: imbcAssessmentBand(percent), visitOn: row.visitOn, source: row.source, surveyRecordId: row.surveyRecordId };
}

/**
 * Отдельный процент компании — только роли с `imbc_assessment.read` (SME, ГД, Администратор IMBC). Оператор,
 * наблюдатель и производитель получают 403 и запись отказа в журнале, как от SessionGuard.
 */
export function readCompanyAssessment(
  pool: pg.Pool,
  audit: AuditService,
  actor: AuthUser,
  profileId: string,
  ip: string | null,
): Promise<ImbcAssessmentRead> {
  return actorTransaction(
    pool,
    audit,
    actor,
    { action: 'imbc_assessment.read', dataClass: 'c_imbc', route: 'v1/profiles/:profileId/imbc-assessment', ip },
    async (tx) => {
      if (actor.organizationType !== 'imbc') throw new ActorDenied();
      if (!isUuid(profileId)) throw notFound();
      const found = (
        await tx.execute(sql`select 1 from manufacturer_profile p join organizations o on o.id=p.organization_id and o.type='manufacturer' where p.id=${profileId}::uuid`)
      ).rows.length;
      if (!found) throw notFound();
      return parseResponse(imbcAssessmentReadSchema, { profileId, current: await currentAssessment(tx, profileId) }, 'оценка IMBC');
    },
  );
}
