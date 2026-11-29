import { sql } from 'drizzle-orm';
import { pgTable, uuid, text, timestamp, uniqueIndex, index, check } from 'drizzle-orm/pg-core';
import { id } from './_shared.js';
import { userAccounts } from './access.js';
import { manufacturerProfile } from './profile.js';
import { externalCheckAttempt } from './records.js';
import { portalDiligenceTask, portalDiligenceReport } from './portal-diligence.js';
const stamp = (v: string) => timestamp(v, { withTimezone: true, precision: 6 });
/** One explicit SME intent; an unknown BIN never requires a profile, organization or synthetic external_check. */
export const smeDiligenceRun = pgTable(
  'sme_diligence_run',
  {
    id: id(),
    actorId: uuid('actor_id')
      .notNull()
      .references(() => userAccounts.id),
    key: uuid('idempotency_key').notNull(),
    inputSha: text('input_sha').notNull(),
    profileId: uuid('profile_id').references(() => manufacturerProfile.id),
    bin: text('bin').notNull(),
    companyName: text('company_name').notNull(),
    expertName: text('expert_name'),
    basis: text('basis').notNull(),
    taskId: uuid('task_id').references(() => portalDiligenceTask.id),
    reply: text('reply'),
    startedAt: stamp('started_at').notNull().defaultNow(),
    state: text('state').notNull().default('queued'),
    attemptId: uuid('attempt_id').references(() => externalCheckAttempt.id),
    sentAt: stamp('sent_at'),
    pollToken: text('poll_token'),
    reportId: uuid('report_id').references(() => portalDiligenceReport.id),
    finishedAt: stamp('finished_at'),
    failure: text('failure'),
  },
  (t) => [
    uniqueIndex('sme_dd_run_replay').on(t.actorId, t.key),
    uniqueIndex('sme_dd_run_active_bin')
      .on(t.bin)
      .where(sql`state in ('queued','running')`),
    uniqueIndex('sme_dd_run_report').on(t.reportId),
    uniqueIndex('sme_dd_run_attempt').on(t.attemptId),
    index('sme_dd_run_page').on(t.startedAt, t.id),
    check(
      'sme_dd_run_input',
      sql`bin ~ '^[0-9]{12}$' and input_sha ~ '^[0-9a-f]{64}$' and length(trim(basis)) between 1 and 2000 and length(trim(company_name)) between 1 and 512 and ((task_id is null and reply is null) or (task_id is not null and profile_id is not null and length(trim(reply)) between 1 and 20000 and reply is not null))`,
    ),
    check(
      'sme_dd_run_scope',
      sql`(profile_id is null and attempt_id is null or profile_id is not null and attempt_id is not null and sent_at is null and poll_token is null) and (poll_token is null or (sent_at is not null and state='running'))`,
    ),
    check(
      'sme_dd_run_status',
      sql`(state in ('queued','running') and report_id is null and failure is null and finished_at is null or state='succeeded' and report_id is not null and failure is null and finished_at is not null or state='failed' and report_id is null and failure in ('not_configured','quota_exhausted','unavailable','no_answer','malformed','modules_not_connected','scope_changed') and failure is not null and finished_at is not null) and (finished_at is null or finished_at>=started_at)`,
    ),
  ],
);
