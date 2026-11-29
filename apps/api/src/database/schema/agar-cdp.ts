import { sql } from 'drizzle-orm';
import { boolean, check, foreignKey, index, jsonb, numeric, pgEnum, pgTable, primaryKey, smallint, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { id } from './_shared.js';
import { userAccounts } from './access.js';
import { fileObject, fileVersion } from './files.js';
import { auditEntries } from './platform.js';
import { manufacturerProfile, productLineIdentity } from './profile.js';

/** IMBC-21/23/24, exact canonical kinds/statuses; legacy development records remain untouched. */
export const agarCdpKind = pgEnum('agar_cdp_kind', ['agar', 'cdp']);
export const agarCdpStatus = pgEnum('agar_cdp_status', [
  'requested', 'shortlisted', 'visit_done', 'technical_assessment_done', 'report_issued',
  'recommendations_in_progress', 'recommendation_issued', 'paused', 'discontinued',
]);
export const agarCdpSource = pgEnum('agar_cdp_source', ['expert', 'migration', 'manufacturer_request']);

export const agarCdpRecord = pgTable('agar_cdp_record', {
  id: id(), productLineIdentityId: uuid('product_line_identity_id').notNull(),
  profileId: uuid('profile_id').notNull(), organizationId: uuid('organization_id').notNull(),
  kind: agarCdpKind('kind').notNull(), status: agarCdpStatus('status').notNull(),
  executionPercent: numeric('execution_percent', { precision: 5, scale: 2 }),
  reportFileId: uuid('report_file_id'), reportFileVersionId: uuid('report_file_version_id'), comment: text('comment'),
  requestedByManufacturer: boolean('requested_by_manufacturer').notNull().default(false),
  recordedBy: uuid('recorded_by').references(() => userAccounts.id), source: agarCdpSource('source').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [
  uniqueIndex('agar_cdp_record_product_uq').on(t.productLineIdentityId),
  uniqueIndex('agar_cdp_record_id_profile_org_uq').on(t.id, t.profileId, t.organizationId),
  index('agar_cdp_record_profile_idx').on(t.profileId, t.id),
  foreignKey({ name: 'agar_cdp_record_profile_org_fk', columns: [t.profileId, t.organizationId],
    foreignColumns: [manufacturerProfile.id, manufacturerProfile.organizationId] }),
  foreignKey({ name: 'agar_cdp_record_product_scope_fk', columns: [t.productLineIdentityId, t.profileId, t.organizationId],
    foreignColumns: [productLineIdentity.id, productLineIdentity.profileId, productLineIdentity.organizationId] }),
  foreignKey({ name: 'agar_cdp_record_report_org_fk', columns: [t.reportFileId, t.organizationId],
    foreignColumns: [fileObject.id, fileObject.organizationId] }),
  foreignKey({ name: 'agar_cdp_record_report_version_fk', columns: [t.reportFileVersionId, t.reportFileId],
    foreignColumns: [fileVersion.id, fileVersion.fileObjectId] }),
  check('agar_cdp_record_percent_ck', sql`${t.executionPercent} is null or ${t.executionPercent} between 0 and 100`),
  check('agar_cdp_record_request_ck', sql`${t.status} <> 'requested' or ${t.requestedByManufacturer}`),
  check('agar_cdp_record_report_pin_ck', sql`(${t.reportFileId} is null and ${t.reportFileVersionId} is null)
    or (${t.reportFileId} is not null and (${t.reportFileVersionId} is not null or ${t.source}='migration'))`),
  check('agar_cdp_record_expert_actor_ck', sql`${t.source}<>'expert' or ${t.recordedBy} is not null`),
  check('agar_cdp_record_request_origin_ck', sql`${t.source}::text<>'manufacturer_request' or
    (${t.kind}='agar' and ${t.requestedByManufacturer} and ${t.recordedBy} is null)`),
  check('agar_cdp_record_clock_ck', sql`${t.updatedAt} >= ${t.createdAt}`),
  check('agar_cdp_record_comment_ck', sql`length(${t.comment}) <= 10000`),
]);

/** Native complete rows and immutable original DTO receipt; normalized pin FKs retain both historical sides. */
export const agarCdpOperation = pgTable('agar_cdp_operation', {
  id: uuid('id').primaryKey(), recordId: uuid('record_id').notNull(), profileId: uuid('profile_id').notNull(),
  organizationId: uuid('organization_id').notNull(), actorId: uuid('actor_id').notNull().references(() => userAccounts.id),
  action: text('action').notNull(), idempotencyKey: uuid('idempotency_key').notNull(), requestFingerprint: text('request_fingerprint').notNull(),
  transactionId: text('transaction_id').notNull().default(sql`pg_current_xact_id()::text`),
  auditEntryId: uuid('audit_entry_id').notNull().references(() => auditEntries.id),
  beforeRecord: jsonb('before_record'), afterRecord: jsonb('after_record').notNull(), responseReceipt: jsonb('response_receipt').notNull(),
  beforeRecordHash: text('before_record_hash'), afterRecordHash: text('after_record_hash').notNull(), responseHash: text('response_hash').notNull(),
  beforeFileObjectId: uuid('before_file_object_id'), beforeFileVersionId: uuid('before_file_version_id'),
  afterFileObjectId: uuid('after_file_object_id'), afterFileVersionId: uuid('after_file_version_id'),
  recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull(),
}, t => [
  uniqueIndex('agar_cdp_operation_actor_key_uq').on(t.actorId, t.idempotencyKey),
  uniqueIndex('agar_cdp_operation_record_transaction_uq').on(t.recordId, t.transactionId),
  uniqueIndex('agar_cdp_operation_audit_uq').on(t.auditEntryId),
  index('agar_cdp_operation_history_idx').on(t.profileId, t.recordId, t.recordedAt, t.id),
  foreignKey({ name: 'agar_cdp_operation_record_scope_fk', columns: [t.recordId, t.profileId, t.organizationId],
    foreignColumns: [agarCdpRecord.id, agarCdpRecord.profileId, agarCdpRecord.organizationId] }),
  foreignKey({ name: 'agar_cdp_operation_profile_org_fk', columns: [t.profileId, t.organizationId],
    foreignColumns: [manufacturerProfile.id, manufacturerProfile.organizationId] }),
  foreignKey({ name: 'agar_cdp_operation_before_report_org_fk', columns: [t.beforeFileObjectId, t.organizationId],
    foreignColumns: [fileObject.id, fileObject.organizationId] }),
  foreignKey({ name: 'agar_cdp_operation_before_version_fk', columns: [t.beforeFileVersionId, t.beforeFileObjectId],
    foreignColumns: [fileVersion.id, fileVersion.fileObjectId] }),
  foreignKey({ name: 'agar_cdp_operation_after_report_org_fk', columns: [t.afterFileObjectId, t.organizationId],
    foreignColumns: [fileObject.id, fileObject.organizationId] }),
  foreignKey({ name: 'agar_cdp_operation_after_version_fk', columns: [t.afterFileVersionId, t.afterFileObjectId],
    foreignColumns: [fileVersion.id, fileVersion.fileObjectId] }),
  check('agar_cdp_operation_action_ck', sql`${t.action} in ('agar_cdp.created','agar_cdp.updated','agar_cdp.migrated','agar_cdp.requested')`),
  check('agar_cdp_operation_fingerprint_ck', sql`${t.requestFingerprint} ~ '^[0-9a-f]{64}$'`),
  check('agar_cdp_operation_before_ck', sql`(${t.action}='agar_cdp.requested' or
    (${t.action} in ('agar_cdp.created','agar_cdp.migrated'))=(${t.beforeRecord} is null))
    and (${t.beforeRecord} is null)=(${t.beforeRecordHash} is null)`),
]);

/** Product-level qualification, rebuilt alongside the exact verified catalogue; no Class C payload. */
export const catalogTier3Product = pgTable('catalog_tier3_product', {
  profileId: uuid('profile_id').notNull().references(() => manufacturerProfile.id),
  productLineIdentityId: uuid('product_line_identity_id').notNull().references(() => productLineIdentity.id),
}, t => [
  primaryKey({ name: 'catalog_tier3_product_pk', columns: [t.profileId, t.productLineIdentityId] }),
  foreignKey({ name: 'catalog_tier3_product_scope_fk', columns: [t.productLineIdentityId, t.profileId],
    foreignColumns: [productLineIdentity.id, productLineIdentity.profileId] }),
]);

/** Annual programme roster: the qualification at admission can differ from today's catalogue. */
export const agarProgramParticipant = pgTable('agar_program_participant', {
  programYear: smallint('program_year').notNull(),
  profileId: uuid('profile_id').notNull(),
  tierAtEntry: smallint('tier_at_entry').notNull().default(3),
  status: text('status').notNull(),
  sourceReference: text('source_reference'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [
  primaryKey({ name: 'agar_program_participant_pk', columns: [t.programYear, t.profileId] }),
  foreignKey({ name: 'agar_program_participant_profile_id_fkey', columns: [t.profileId], foreignColumns: [manufacturerProfile.id] }).onDelete('restrict'),
  check('agar_program_year_ck', sql`${t.programYear} between 2000 and 9999`),
  check('agar_program_entry_tier_ck', sql`${t.tierAtEntry} = 3`),
  check('agar_program_status_ck', sql`${t.status} in ('under_assessment','recommendations_issued','in_implementation','ceased')`),
]);
