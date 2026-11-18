import { sql } from 'drizzle-orm';
import { bigint, boolean, check, foreignKey, index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { id } from './_shared.js';
import { manufacturerProfile } from './profile.js';

/** A coalesced refresh for a profile with a changed exact file pin; independent of mail dispatch. */
export const filePublicationRefreshPending = pgTable('file_publication_refresh_pending', {
  profileId: uuid('profile_id').primaryKey(),
  organizationId: uuid('organization_id').notNull(),
  requestId: uuid('request_id').notNull().defaultRandom(),
  requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  recheckSurvey: boolean('recheck_survey').notNull(),
}, t => [
  foreignKey({
    name: 'file_publication_refresh_profile_org_fk',
    columns: [t.profileId, t.organizationId],
    foreignColumns: [manufacturerProfile.id, manufacturerProfile.organizationId],
  }).onDelete('cascade'),
]);

/** Uninterrupted storage intervals for an exact site-survey file version. */
export const fileSurveyAvailability = pgTable('file_survey_availability', {
  id: uuid('id').primaryKey().defaultRandom(),
  fileVersionId: uuid('file_version_id').notNull(),
  availableFrom: timestamp('available_from', { withTimezone: true }).notNull(),
  unavailableAt: timestamp('unavailable_at', { withTimezone: true }),
}, t => [
  uniqueIndex('file_survey_availability_open_uq').on(t.fileVersionId).where(sql`${t.unavailableAt} is null`),
  index('file_survey_availability_history_idx').on(t.fileVersionId,t.availableFrom),
  check('file_survey_availability_time_ck', sql`${t.unavailableAt} is null or ${t.unavailableAt}>=${t.availableFrom}`),
]);

/** Private operational evidence. No live file FK: archival facts must not become a business purge owner. */
export const fileScanMigrationArchive = pgTable('file_scan_migration_archive', {
  versionId: uuid('version_id').primaryKey(), fileObjectId: uuid('file_object_id').notNull(),
  originalRow: jsonb('original_row').notNull(), originalRowHash: text('original_row_hash').notNull(),
  fileObjectRow: jsonb('file_object_row').notNull(), fileObjectRowHash: text('file_object_row_hash').notNull(),
  originalScanState: text('original_scan_state').notNull(), originalScannedAt: timestamp('original_scanned_at', { withTimezone: true }),
  originalRejectionReason: text('original_rejection_reason'), sourceCommit: text('source_commit').notNull(),
  archivedAt: timestamp('archived_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [check('file_scan_archive_hash_ck', sql`${t.originalRowHash} ~ '^[0-9a-f]{64}$' and ${t.fileObjectRowHash} ~ '^[0-9a-f]{64}$'`),
  check('file_scan_archive_state_ck', sql`${t.originalScanState} in ('pending','passed','rejected')`)]);

export const fileStorageReconciliation = pgTable('file_storage_reconciliation', {
  id: id(), versionId: uuid('version_id').notNull(), originalRowHash: text('original_row_hash').notNull(),
  result: text('result').notNull(), sourceBucket: text('source_bucket'), destinationBucket: text('destination_bucket').notNull(),
  observedByteSize: bigint('observed_byte_size', { mode: 'number' }), observedChecksum: text('observed_checksum'),
  checkedAt: timestamp('checked_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [index('file_storage_reconciliation_version_idx').on(t.versionId, t.checkedAt, t.id),
  check('file_storage_reconciliation_result_ck', sql`${t.result} in ('verified','missing','checksum_mismatch','size_mismatch','type_unavailable','storage_unavailable')`),
  check('file_storage_reconciliation_hash_ck', sql`${t.originalRowHash} ~ '^[0-9a-f]{64}$'
    and (${t.observedChecksum} is null or ${t.observedChecksum} ~ '^[0-9a-f]{64}$')`),
  check('file_storage_reconciliation_size_ck', sql`${t.observedByteSize} is null or ${t.observedByteSize} >= 0`),
  check('file_storage_reconciliation_verified_ck', sql`${t.result}<>'verified' or (${t.observedByteSize} is not null and ${t.observedChecksum} is not null)`)]);

/** Minimal nonprivate rollout state; the runtime cannot change it. */
export const fileCutoverState = pgTable('file_cutover_state', {
  id: text('id').primaryKey(), phase: text('phase').notNull(), sourceCommit: text('source_commit').notNull(),
  preparedAt: timestamp('prepared_at', { withTimezone: true }).notNull().defaultNow(),
  legacyDrainedAt: timestamp('legacy_drained_at', { withTimezone: true }),
  legacyQueuesRetiredAt: timestamp('legacy_queues_retired_at', { withTimezone: true }),
  finalizedAt: timestamp('finalized_at', { withTimezone: true }),
}, t => [check('file_cutover_singleton_ck', sql`${t.id}='073fe16'`),
  check('file_cutover_phase_ck', sql`${t.phase} in ('prepared','finalized') and (${t.phase}='finalized')=(${t.finalizedAt} is not null)`)]);

/** Old queue facts are retained privately before cancellation; canceled scans are never represented as passed. */
export const fileScanQueueArchive = pgTable('file_scan_queue_archive', {
  id: id(), schemaName: text('schema_name').notNull(), queueName: text('queue_name').notNull(),
  objectKind: text('object_kind').notNull(), objectId: text('object_id').notNull(),
  originalRow: jsonb('original_row').notNull(), originalRowHash: text('original_row_hash').notNull(),
  archivedAt: timestamp('archived_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [uniqueIndex('file_scan_queue_archive_fact_uq').on(t.schemaName, t.objectKind, t.objectId, t.originalRowHash),
  check('file_scan_queue_archive_hash_ck', sql`${t.originalRowHash} ~ '^[0-9a-f]{64}$'`),
  check('file_scan_queue_archive_kind_ck', sql`${t.objectKind} in ('queue','job','schedule')`)]);
