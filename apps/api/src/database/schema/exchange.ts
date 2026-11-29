import { sql } from 'drizzle-orm';
import { boolean, check, foreignKey, index, integer, jsonb, numeric, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, id } from './_shared.js';
import { organizations, userAccounts } from './access.js';
import { commodityGroup, exportFormat, runResult, subscriptionPeriod } from './enums.js';
import { fileObject, fileVersion } from './files.js';

/** OPR-15–18: operator-owned saved search, preserving the existing expand table. */
export const exportSubscriptions = pgTable('export_subscriptions', {
  id: id(),
  ownerId: uuid('owner_id')
    .notNull()
    .references(() => userAccounts.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  filters: jsonb('filters').notNull(),
  // OPR-04: no historical subscription is reinterpreted on upgrade.
  groupAndType: text('group_and_type').notNull().default('independent'),
  format: exportFormat('format').notNull(),
  period: subscriptionPeriod('period').notNull(),
  paused: boolean('paused').notNull().default(false),
  pausedReason: text('paused_reason'),
  createKey: uuid('create_key'),
  portalOwnerOrg: uuid('portal_owner_org').references(() => organizations.id),
  settingsVersion: integer('settings_version').notNull().default(1),
  originalSettings: jsonb('original_settings'),
  nextDueAt: timestamp('next_due_at', { withTimezone: true }),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  createdAt: createdAt(),
}, table => [
  uniqueIndex('export_subscriptions_owner_idempotency_uq').on(table.ownerId, table.createKey),
  index('export_subscriptions_due_idx').on(table.nextDueAt, table.id)
    .where(sql`${table.createKey} is not null and not ${table.paused} and ${table.deletedAt} is null`),
  check('export_subscriptions_group_and_type_ck',sql`${table.groupAndType} in ('independent','same-product')`),
  check('export_subscriptions_managed_state_ck', sql`${table.createKey} is null or
    case when ${table.deletedAt} is not null or ${table.paused} then
      ${table.paused} and coalesce(${table.pausedReason} in ('user', 'inactive_account'), false)
      and ${table.nextDueAt} is null
    else ${table.pausedReason} is null and ${table.nextDueAt} is not null end`),
]);

/** A personal on-demand operation is reserved before rendering and never delivers mail. */
export const portalExportRequests = pgTable('portal_export_request', {
  id:id(), ownerId:uuid('owner_id').notNull().references(()=>userAccounts.id), orgId:uuid('org_id').notNull().references(()=>organizations.id),
  operationId:uuid('operation_id').notNull(), name:text('name').notNull(), format:exportFormat('format').notNull(), filters:jsonb('filters').notNull(),
  storageKey:uuid('storage_key').notNull().defaultRandom(), state:text('state').notNull().default('processing'), policySha:text('policy_sha').notNull(),
  createdAt:createdAt(), purgedAt:timestamp('purged_at',{withTimezone:true}), purgeRetryAt:timestamp('purge_retry_at',{withTimezone:true}),
},t=>[uniqueIndex('portal_export_operation_uq').on(t.ownerId,t.operationId),uniqueIndex('portal_export_key_uq').on(t.storageKey),
  index('portal_export_owner_time_idx').on(t.ownerId,t.orgId,t.createdAt),check('portal_export_state_ck',sql`${t.state} in ('processing','ready','failed')`)]);
export const portalSubscriptionEdits = pgTable('portal_subscription_edit',{
  id:id(), ownerId:uuid('owner_id').notNull().references(()=>userAccounts.id), orgId:uuid('org_id').notNull().references(()=>organizations.id),
  subscriptionId:uuid('subscription_id').notNull().references(()=>exportSubscriptions.id), operationId:uuid('operation_id').notNull(),
  intent:jsonb('intent').notNull(), receipt:jsonb('receipt').notNull(), createdAt:createdAt(),
},t=>[uniqueIndex('portal_subscription_edit_owner_key_uq').on(t.ownerId,t.operationId)]);

/** Subscription output. The historical unbound receipts remain intact; one-off exports are streamed. */
export const exportFiles = pgTable(
  'export_files',
  {
    id: id(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => userAccounts.id, { onDelete: 'cascade' }),
    onDemandId:uuid('on_demand_id').references(()=>portalExportRequests.id),
    subscriptionId: uuid('subscription_id').references(() => exportSubscriptions.id, { onDelete: 'set null' }),
    format: exportFormat('format').notNull(),
    filters: jsonb('filters').notNull(),
    result: runResult('result').notNull(),
    rowCount: integer('row_count'),
    bucket: text('bucket'),
    objectKey: text('object_key'),
    sha256: text('sha256'),
    contractVersion: text('contract_version').notNull().default('1'),
    error: text('error'),
    createdAt: createdAt(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    fileObjectId: uuid('file_object_id'),
    fileVersionId: uuid('file_version_id'),
    requiresFocal: boolean('requires_focal').notNull().default(false),
    requiresTier3: boolean('requires_tier3').notNull().default(false),
    purgeRetryAt: timestamp('purge_retry_at', { withTimezone: true }),
  },
  (t) => [
    index('export_files_owner_idx').on(t.ownerId, t.createdAt),
    uniqueIndex('export_file_on_demand_uq').on(t.onDemandId),
    uniqueIndex('export_files_id_subscription_uq').on(t.id, t.subscriptionId),
    uniqueIndex('export_files_bound_object_uq').on(t.fileObjectId),
    foreignKey({
      name: 'export_files_bound_version_fk',
      columns: [t.fileVersionId, t.fileObjectId], foreignColumns: [fileVersion.id, fileVersion.fileObjectId],
    }),
    check('export_files_bound_receipt_ck', sql`(${t.fileObjectId} is null and ${t.fileVersionId} is null)
      or (${t.fileObjectId} is not null and ${t.fileVersionId} is not null
        and ((${t.subscriptionId} is not null) <> (${t.onDemandId} is not null)) and ${t.result} = 'success'
        and ${t.rowCount} is not null and ${t.rowCount} >= 0 and ${t.error} is null
        and ${t.bucket} is null and ${t.objectKey} is null
        and ${t.expiresAt} = ${t.createdAt} + interval '2160 hours')`),
  ],
);

/**
 * Append-only terminal run at a unique due instant. A failure retains a controlled
 * machine reason and cannot have a file. Successful files bind to the same subscription.
 */
export const subscriptionRuns = pgTable('subscription_run', {
  selection:jsonb('selection'), generationOrg:uuid('generation_org').references(()=>organizations.id),
  id: id(),
  subscriptionId: uuid('export_subscription_id').notNull()
    .references(() => exportSubscriptions.id, { onDelete: 'cascade' }),
  scheduledFor: timestamp('scheduled_for', { withTimezone: true }).notNull(),
  ranAt: timestamp('ran_at', { withTimezone: true }).notNull().defaultNow(),
  result: runResult('result').notNull(),
  rowCount: integer('row_count'),
  exportFileId: uuid('export_file_id'),
  error: text('error'),
}, (table) => [
  uniqueIndex('subscription_run_slot_uq').on(table.subscriptionId, table.scheduledFor),
  uniqueIndex('subscription_run_file_uq').on(table.exportFileId),
  index('subscription_run_history_idx').on(table.subscriptionId, table.ranAt, table.id),
  foreignKey({
    name: 'subscription_run_file_subscription_fk',
    columns: [table.exportFileId, table.subscriptionId],
    foreignColumns: [exportFiles.id, exportFiles.subscriptionId],
  }),
  check('subscription_run_terminal_ck', sql`
    case when ${table.result} = 'success' then ${table.rowCount} is not null
      and ${table.rowCount} >= 0 and ${table.exportFileId} is not null and ${table.error} is null
    else ${table.rowCount} is null and ${table.exportFileId} is null
      and coalesce(${table.error} in ('catalog_unavailable', 'render_failed', 'storage_unavailable'), false) end`),
  check('subscription_run_after_slot_ck', sql`${table.ranAt} >= ${table.scheduledFor}`),
]);

/** Версии прогноза; опубликованная заменяет предыдущую одним указателем (ADM-20…22). */
export const forecastVersions = pgTable('forecast_versions', {
  id: id(),
  sourceFileId: uuid('source_file_id').references(() => fileObject.id),
  importReport: jsonb('import_report'),
  rowCount: integer('row_count').notNull().default(0),
  isPublished: boolean('is_published').notNull().default(false),
  publishedAt: timestamp('published_at', { withTimezone: true }),
  importedBy: uuid('imported_by').references(() => userAccounts.id),
  createdAt: createdAt(),
});

/** Строка прогноза (FC-05): без оператора и без FPAL. ~85 тыс. строк на версию. */
export const forecastLines = pgTable(
  'forecast_lines',
  {
    id: id(),
    versionId: uuid('version_id')
      .notNull()
      .references(() => forecastVersions.id, { onDelete: 'cascade' }),
    tnved: text('tnved').notNull(),
    commodityGroup: commodityGroup('commodity_group').notNull(),
    commodityType: text('commodity_type').notNull(),
    description: text('description').notNull(),
    unit: text('unit').notNull(),
    totalQuantity: numeric('total_quantity', { precision: 18, scale: 3 }).notNull(),
  },
  (t) => [
    index('forecast_lines_filter_idx').on(t.versionId, t.commodityGroup, t.commodityType),
    index('forecast_lines_tnved_idx').on(t.versionId, t.tnved.op('text_pattern_ops')),
  ],
);

/** Файлы обобщённых технических спецификаций (FC-08, ADM-23). */
export const techSpecFiles = pgTable('tech_spec_files', {
  id: id(),
  name: text('name').notNull(),
  commodityGroup: commodityGroup('commodity_group').notNull(),
  fileId: uuid('file_id')
    .notNull()
    .references(() => fileObject.id),
  createdAt: createdAt(),
  removedAt: timestamp('removed_at', { withTimezone: true }),
});
