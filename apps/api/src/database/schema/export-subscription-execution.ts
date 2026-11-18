import { sql } from 'drizzle-orm';
import { bigint, boolean, check, index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { MAX_FILE_BYTES } from '@imbc/contracts';
import { createdAt, id } from './_shared.js';
import { exportFiles, exportSubscriptions } from './exchange.js';
import { organizations, userAccounts } from './access.js';

export const exportSubscriptionAttempt = pgTable('export_subscription_attempt', {
  id: id(),
  subscriptionId: uuid('subscription_id').notNull().references(() => exportSubscriptions.id),
  generationOwnerId: uuid('generation_owner_id').notNull().references(() => userAccounts.id),
  generationOrganizationId: uuid('generation_organization_id').notNull().references(() => organizations.id),
  scheduledFor: timestamp('scheduled_for', { withTimezone: true }).notNull(),
  phase: text('phase').notNull(),
  leaseUntil: timestamp('lease_until', { withTimezone: true }).notNull(),
  uploadedAt: timestamp('uploaded_at', { withTimezone: true }),
  byteSize: bigint('byte_size', { mode: 'number' }),
  sha256: text('sha256'),
  rowCount: integer('row_count'),
  snapshotAt: timestamp('snapshot_at', { withTimezone: true }),
  policySha: text('policy_sha').notNull(),
  purgeRetryAt: timestamp('purge_retry_at', { withTimezone: true }),
  requiresFocal: boolean('requires_focal'),
  requiresTier3: boolean('requires_tier3'),
  createdAt: createdAt(),
}, table => [
  uniqueIndex('export_subscription_attempt_open_uq').on(table.subscriptionId, table.scheduledFor)
    .where(sql`${table.phase} in ('allocated','uploaded')`),
  index('export_subscription_attempt_cleanup_idx').on(table.leaseUntil, table.id)
    .where(sql`${table.phase} in ('abandoned','allocated','uploaded')`),
  check('export_subscription_attempt_phase_ck', sql`${table.phase} in ('allocated','uploaded','published','abandoned','purged')`),
  check('export_subscription_attempt_lease_ck', sql`${table.leaseUntil} > ${table.createdAt}`),
  check('export_subscription_attempt_authority_ck', sql`${table.policySha} ~ '^[a-f0-9]{64}$'`),
  check('export_subscription_attempt_bytes_ck', sql`
    case when ${table.uploadedAt} is not null then
      coalesce(${table.byteSize} between 1 and ${sql.raw(String(MAX_FILE_BYTES))} and ${table.sha256} ~ '^[a-f0-9]{64}$'
        and ${table.rowCount} >= 0 and ${table.snapshotAt} between date_trunc('milliseconds', ${table.scheduledFor}) and ${table.uploadedAt}
        and ${table.requiresFocal} is not null and ${table.requiresTier3} is not null, false)
        and ${table.phase} <> 'allocated'
    else ${table.phase} not in ('uploaded','published')
      and num_nonnulls(${table.byteSize},${table.sha256},${table.rowCount},${table.snapshotAt},
        ${table.requiresFocal},${table.requiresTier3})=0 end`),
]);

/** One owner-only message per successful file, independent of queue/worker retries and addresses. */
export const exportSubscriptionNotice = pgTable('export_subscription_notice', {
  fileId: uuid('file_id').primaryKey().references(() => exportFiles.id),
  status: text('status').notNull().default('pending'),
  createdAt: createdAt(),
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
  closedAt: timestamp('closed_at', { withTimezone: true }),
}, table => [
  index('export_subscription_notice_due_idx').on(table.nextAttemptAt, table.fileId).where(sql`${table.status} = 'pending'`),
  check('export_subscription_notice_status_ck', sql`
    (${table.status}='pending' and ${table.closedAt} is null)
    or (${table.status} in ('sent','expired') and ${table.closedAt} is not null)`),
]);

/** A policy removal and later restoration must invalidate a previously verified upload. */
export const exportSubscriptionPolicyEpoch = pgTable('export_subscription_policy_epoch', {
  singleton: boolean('singleton').primaryKey().notNull().default(true),
  revision: bigint('revision', { mode: 'bigint' }).notNull().default(sql` 1 `),
}, table => [
  check('export_subscription_policy_epoch_singleton_ck', sql`${table.singleton}`),
  check('export_subscription_policy_epoch_revision_ck', sql`${table.revision} > 0`),
]);
