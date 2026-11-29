import { sql } from 'drizzle-orm';
import { pgTable, bigint, uuid, text, timestamp, check, index, uniqueIndex } from 'drizzle-orm/pg-core';
import { userAccounts } from './access.js';
import { reviewAssignment } from './profile-review.js';
import { siteSurveyRequest, siteSurveyRecord } from './site-survey.js';
import { agarCdpRecord } from './agar-cdp.js';
import { portalDiligenceTask } from './portal-diligence.js';

/** Only staff actions have rows. Submitted work and its outcome stay in their canonical domains. */
export const smeTaskEvent = pgTable(
  'sme_task_event',
  {
    revision: bigint('revision', { mode: 'bigint' }).primaryKey().generatedAlwaysAsIdentity(),
    assignmentId: uuid('assignment_id').references(() => reviewAssignment.id),
    surveyRequestId: uuid('survey_request_id').references(() => siteSurveyRequest.id),
    agarRecordId: uuid('agar_record_id').references(() => agarCdpRecord.id),
    diligenceTaskId: uuid('diligence_task_id').references(() => portalDiligenceTask.id),
    actorId: uuid('actor_id')
      .notNull()
      .references(() => userAccounts.id),
    previousOwnerId: uuid('previous_owner_id').references(() => userAccounts.id),
    ownerId: uuid('owner_id').references(() => userAccounts.id),
    action: text('action').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).defaultNow().notNull(),
    comment: text('comment'),
    surveyResultId: uuid('survey_result_id').references(() => siteSurveyRecord.id),
  },
  (t) => [
    check(
      'sme_task_event_source_ck',
      sql`num_nonnulls(${t.assignmentId},${t.surveyRequestId},${t.agarRecordId},${t.diligenceTaskId})=1`,
    ),
    check(
      'sme_task_event_action_ck',
      sql`${t.action} in ('claim','assign','release','complete') and ((${t.action}='release')=(${t.ownerId} is null)) and ((${t.action}='complete')=(${t.surveyResultId} is not null)) and (${t.surveyResultId} is null or ${t.surveyRequestId} is not null)`,
    ),
    check('sme_task_event_comment_ck', sql`${t.comment} is null or length(trim(${t.comment})) between 1 and 2000`),
    index('sme_task_event_assignment_idx')
      .on(t.assignmentId, t.revision)
      .where(sql`${t.assignmentId} is not null`),
    index('sme_task_event_survey_idx')
      .on(t.surveyRequestId, t.revision)
      .where(sql`${t.surveyRequestId} is not null`),
    index('sme_task_event_agar_idx')
      .on(t.agarRecordId, t.revision)
      .where(sql`${t.agarRecordId} is not null`),
    index('sme_task_event_diligence_idx')
      .on(t.diligenceTaskId, t.revision)
      .where(sql`${t.diligenceTaskId} is not null`),
    uniqueIndex('sme_task_event_survey_result_uq')
      .on(t.surveyResultId)
      .where(sql`${t.surveyResultId} is not null`),
    uniqueIndex('sme_task_event_survey_completed_uq')
      .on(t.surveyRequestId)
      .where(sql`${t.surveyResultId} is not null`),
  ],
);
