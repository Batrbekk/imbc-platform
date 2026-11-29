import { sql } from 'drizzle-orm';
import {
  pgTable,
  uuid,
  text,
  timestamp,
  date,
  jsonb,
  check,
  index,
  uniqueIndex,
  foreignKey,
  primaryKey,
} from 'drizzle-orm/pg-core';
import { id } from './_shared.js';
import { manufacturerProfile } from './profile.js';
import { organizations, userAccounts } from './access.js';
import { portalInquiry } from './portal-inquiry.js';
const stamp = (k: string) => timestamp(k, { withTimezone: true, precision: 6 });
/** Only a human-approved, typed business snapshot goes here. Original Class C reports / attachments remain separate. */
export const portalDiligenceReport = pgTable(
  'portal_diligence_report',
  {
    id: id(),
    profileId: uuid('profile_id').references(() => manufacturerProfile.id),
    bin: text('bin').notNull(),
    checkedOn: date('checked_on').notNull(),
    sourceAt: stamp('source_at').notNull(),
    publishedAt: stamp('published_at').notNull().defaultNow(),
    publishedBy: uuid('published_by')
      .notNull()
      .references(() => userAccounts.id),
    projection: jsonb('projection').notNull(),
    contentHash: text('content_sha').notNull(),
  },
  (t) => [
    uniqueIndex('portal_dd_report_same_source_uq').on(t.profileId, t.sourceAt, t.contentHash),
    uniqueIndex('portal_dd_report_scope_uq').on(t.id, t.profileId, t.bin),
    index('portal_dd_report_page').on(t.profileId, t.checkedOn, t.publishedAt, t.id),
    check(
      'portal_dd_report_shape',
      sql`bin ~ '^[0-9]{12}$' and content_sha ~ '^[0-9a-f]{64}$' and jsonb_typeof(projection)='object' and projection ?& array['risk','overview','registries','taxPayments','contracts'] and projection-array['risk','overview','registries','taxPayments','contracts']='{}'::jsonb`,
    ),
  ],
);
export const portalDiligenceTask = pgTable(
  'portal_diligence_task',
  {
    id: id(),
    threadId: uuid('thread_id')
      .notNull()
      .references(() => portalInquiry.id),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => manufacturerProfile.id),
    bin: text('bin').notNull(),
    org: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    requestedBy: uuid('requested_by')
      .notNull()
      .references(() => userAccounts.id),
    requestedAt: stamp('requested_at').notNull().defaultNow(),
    reportId: uuid('report_id'),
    resolvedBy: uuid('resolved_by').references(() => userAccounts.id),
    completedAt: stamp('completed_at'),
  },
  (t) => [
    uniqueIndex('portal_dd_task_thread_uq').on(t.threadId),
    uniqueIndex('portal_dd_task_report_uq').on(t.reportId),
    uniqueIndex('portal_dd_task_open_org_uq')
      .on(t.profileId, t.org)
      .where(sql`completed_at is null`),
    index('portal_dd_task_queue_idx').on(t.requestedAt, t.id),
    foreignKey({
      name: 'portal_dd_task_scope_fk',
      columns: [t.reportId, t.profileId, t.bin],
      foreignColumns: [portalDiligenceReport.id, portalDiligenceReport.profileId, portalDiligenceReport.bin],
    }),
    check(
      'portal_dd_task_shape',
      sql`bin ~ '^[0-9]{12}$' and num_nonnulls(report_id,resolved_by,completed_at) in (0,3) and (completed_at is null or completed_at>=requested_at)`,
    ),
  ],
);
export const portalDiligenceCommand = pgTable(
  'portal_diligence_command',
  {
    actor: uuid('actor')
      .notNull()
      .references(() => userAccounts.id),
    key: uuid('key').notNull(),
    inputHash: text('input_sha').notNull(),
    taskId: uuid('task_id').references(() => portalDiligenceTask.id),
    reportId: uuid('report_id').references(() => portalDiligenceReport.id),
  },
  (t) => [
    primaryKey({ columns: [t.actor, t.key] }),
    check('portal_dd_command_shape', sql`num_nonnulls(task_id,report_id)=1 and input_sha ~ '^[0-9a-f]{64}$'`),
  ],
);
