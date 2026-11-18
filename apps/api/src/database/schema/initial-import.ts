import { sql } from 'drizzle-orm';
import {
  pgTable,
  pgView,
  uuid,
  text,
  integer,
  boolean,
  jsonb,
  timestamp,
  unique,
  foreignKey,
  primaryKey,
  check,
  index,
} from 'drizzle-orm/pg-core';
import { id } from './_shared.js';
import { userAccounts, organizations } from './access.js';
import { manufacturerProfile } from './profile.js';
import { auditEntries } from './platform.js';
import { fileObject, fileVersion } from './files.js';
import { lpsEntry } from './lps.js';
import { siteSurveyRecord } from './site-survey.js';
import { canonicalMajorOperator } from './operator-cooperation.js';
const at = (name: string) => timestamp(name, { withTimezone: true }).notNull().defaultNow();
export const importBatch = pgTable(
  'import_batch',
  {
    id: id(),
    sourceKind: text('source_kind').notNull(),
    sourceFilename: text('source_filename').notNull(),
    sourceSha256: text('source_sha256').notNull(),
    sourceBytes: integer('source_bytes').notNull(),
    sheetName: text('sheet_name').notNull(),
    sourceMetadata: jsonb('source_metadata').notNull(),
    trial: boolean('trial').notNull().default(true),
    rowCount: integer('row_count').notNull(),
    startedAt: at('started_at'),
    startedBy: uuid('started_by')
      .notNull()
      .references(() => userAccounts.id),
    auditEntryId: uuid('audit_entry_id')
      .notNull()
      .references(() => auditEntries.id),
  },
  (t) => [
    unique().on(t.sourceKind, t.sourceSha256),
    unique().on(t.id, t.sourceKind),
    check('import_batch_source_kind_check', sql`${t.sourceKind} in ('manufacturer','lps')`),
    check('import_batch_source_sha256_check', sql`${t.sourceSha256} ~ '^[0-9a-f]{64}$'`),
    check('import_batch_source_bytes_check', sql`${t.sourceBytes}>0 and ${t.sourceBytes}<=16777216`),
    check('import_batch_trial_check', sql`${t.trial}`),
    check('import_batch_row_count_check', sql`${t.rowCount} between 1 and 2000`),
  ],
);
export const importRow = pgTable(
  'import_row',
  {
    id: id(),
    batchId: uuid('batch_id')
      .notNull()
      .references(() => importBatch.id),
    bin: text('bin'),
    sheetName: text('sheet_name').notNull(),
    excelRowNumber: integer('excel_row_number').notNull(),
    outcome: text('outcome').notNull(),
    reason: text('reason'),
    raw: jsonb('raw').notNull(),
    flags: jsonb('flags').notNull(),
    rawSha256: text('raw_sha256').notNull(),
  },
  (t) => [
    unique().on(t.batchId, t.sheetName, t.excelRowNumber),
    unique().on(t.id, t.batchId),
    check('import_row_excel_row_number_check', sql`${t.excelRowNumber}>1`),
    check('import_row_outcome_check', sql`${t.outcome} in ('imported','flagged','rejected')`),
    check('import_row_raw_sha256_check', sql`${t.rawSha256} ~ '^[0-9a-f]{64}$'`),
  ],
);
export const importResolution = pgTable(
  'import_resolution',
  {
    id: id(),
    batchId: uuid('batch_id')
      .notNull()
      .references(() => importBatch.id),
    rowId: uuid('row_id').notNull(),
    kind: text('kind').notNull(),
    detail: jsonb('detail').notNull(),
    resolvedAt: at('resolved_at'),
    resolvedBy: uuid('resolved_by')
      .notNull()
      .references(() => userAccounts.id),
    supersedesId: uuid('supersedes_id'),
    auditEntryId: uuid('audit_entry_id')
      .notNull()
      .references(() => auditEntries.id),
  },
  (t) => [
    foreignKey({ columns: [t.rowId, t.batchId], foreignColumns: [importRow.id, importRow.batchId] }),
    foreignKey({ columns: [t.supersedesId], foreignColumns: [t.id] }),
    unique().on(t.id, t.batchId),
    unique().on(t.supersedesId),
    index('import_resolution_row_idx').on(t.rowId, t.resolvedAt, t.id),
    check('import_resolution_kind_check', sql`${t.kind}='row_plan'`),
  ],
);
export const importAttestation = pgTable(
  'import_attestation',
  {
    id: id(),
    batchId: uuid('batch_id')
      .notNull()
      .references(() => importBatch.id),
    kind: text('kind').notNull(),
    manifestSha256: text('manifest_sha256').notNull(),
    manifest: jsonb('manifest').notNull(),
    detail: jsonb('detail').notNull(),
    attestedBy: uuid('attested_by')
      .notNull()
      .references(() => userAccounts.id),
    attestedAt: at('attested_at'),
    auditEntryId: uuid('audit_entry_id')
      .notNull()
      .references(() => auditEntries.id),
  },
  (t) => [
    unique().on(t.batchId, t.kind),
    unique().on(t.id, t.batchId),
    check('import_attestation_kind_check', sql`${t.kind} in ('sme_seal','imbc_acceptance')`),
    check('import_attestation_manifest_sha256_check', sql`${t.manifestSha256} ~ '^[0-9a-f]{64}$'`),
  ],
);
export const importApplyRun = pgTable(
  'import_apply_run',
  {
    id: id(),
    batchId: uuid('batch_id')
      .notNull()
      .unique()
      .references(() => importBatch.id),
    sourceKind: text('source_kind').notNull().unique(),
    smeSealId: uuid('sme_seal_id').notNull(),
    acceptanceId: uuid('acceptance_id').notNull(),
    manifestSha256: text('manifest_sha256').notNull(),
    appliedBy: uuid('applied_by')
      .notNull()
      .references(() => userAccounts.id),
    appliedAt: at('applied_at'),
    report: jsonb('report').notNull(),
    auditEntryId: uuid('audit_entry_id')
      .notNull()
      .references(() => auditEntries.id),
  },
  (t) => [
    foreignKey({ columns: [t.batchId, t.sourceKind], foreignColumns: [importBatch.id, importBatch.sourceKind] }),
    foreignKey({
      columns: [t.smeSealId, t.batchId],
      foreignColumns: [importAttestation.id, importAttestation.batchId],
    }),
    foreignKey({
      columns: [t.acceptanceId, t.batchId],
      foreignColumns: [importAttestation.id, importAttestation.batchId],
    }),
    unique().on(t.id, t.batchId),
  ],
);
export const importTarget = pgTable(
  'import_target',
  {
    id: id(),
    batchId: uuid('batch_id')
      .notNull()
      .references(() => importBatch.id),
    targetKind: text('target_kind').notNull(),
    scopeKey: text('scope_key').notNull(),
    targetId: uuid('target_id').notNull(),
    organizationId: uuid('organization_id').references(() => organizations.id),
    payloadSha256: text('payload_sha256').notNull(),
  },
  (t) => [
    unique().on(t.batchId, t.targetKind, t.scopeKey),
    unique().on(t.id, t.batchId),
    index('import_target_lps_entry_lookup_idx')
      .on(t.targetId)
      .where(sql`${t.targetKind}='lps_entry'`),
    check(
      'import_target_target_kind_check',
      sql`${t.targetKind} in ('manufacturer_profile','product_line_identity','lps_company','lps_entry','site_survey_record','imbc_note','migration_cooperation_fact','agar_cdp_record','certificate_identity')`,
    ),
    check('import_target_payload_sha256_check', sql`${t.payloadSha256} ~ '^[0-9a-f]{64}$'`),
  ],
);
export const importSourceLink = pgTable(
  'import_source_link',
  { rowId: uuid('row_id').notNull(), batchId: uuid('batch_id').notNull(), targetId: uuid('target_id').notNull() },
  (t) => [
    primaryKey({ columns: [t.rowId, t.targetId] }),
    index('import_source_link_target_row_idx').on(t.targetId, t.rowId),
    foreignKey({ columns: [t.rowId, t.batchId], foreignColumns: [importRow.id, importRow.batchId] }),
    foreignKey({ columns: [t.targetId, t.batchId], foreignColumns: [importTarget.id, importTarget.batchId] }),
  ],
);
export const importCooperationFact = pgTable(
  'import_cooperation_fact',
  {
    id: id(),
    batchId: uuid('batch_id').notNull(),
    rowId: uuid('row_id').notNull(),
    profileId: uuid('profile_id').notNull(),
    organizationId: uuid('organization_id').notNull(),
    operatorOrganizationId: uuid('operator_organization_id')
      .notNull()
      .references(() => canonicalMajorOperator.organizationId),
    acceptedAttestationId: uuid('accepted_attestation_id').notNull(),
    confirmed: boolean('confirmed').notNull().default(true),
    source: text('source').notNull().default('migration'),
  },
  (t) => [
    foreignKey({ columns: [t.rowId, t.batchId], foreignColumns: [importRow.id, importRow.batchId] }),
    foreignKey({
      columns: [t.profileId, t.organizationId],
      foreignColumns: [manufacturerProfile.id, manufacturerProfile.organizationId],
    }),
    foreignKey({
      columns: [t.acceptedAttestationId, t.batchId],
      foreignColumns: [importAttestation.id, importAttestation.batchId],
    }),
    unique().on(t.rowId, t.operatorOrganizationId),
    check('import_cooperation_fact_confirmed_check', sql`${t.confirmed}`),
    check('import_cooperation_fact_source_check', sql`${t.source}='migration'`),
  ],
);

export const importPdfMapBatch = pgTable(
  'import_pdf_map_batch',
  {
    id: id(),
    batchId: uuid('batch_id')
      .notNull()
      .references(() => importBatch.id),
    acceptedAttestationId: uuid('accepted_attestation_id').notNull(),
    sourceFilename: text('source_filename').notNull(),
    sourceSha256: text('source_sha256').notNull(),
    sourceBytes: integer('source_bytes').notNull(),
    sourceMetadata: jsonb('source_metadata').notNull(),
    rowCount: integer('row_count').notNull(),
    stagedBy: uuid('staged_by')
      .notNull()
      .references(() => userAccounts.id),
    stagedAt: at('staged_at'),
    auditEntryId: uuid('audit_entry_id')
      .notNull()
      .references(() => auditEntries.id),
  },
  (t) => [
    unique().on(t.batchId, t.sourceSha256),
    unique().on(t.id, t.batchId),
    foreignKey({
      columns: [t.acceptedAttestationId, t.batchId],
      foreignColumns: [importAttestation.id, importAttestation.batchId],
    }),
    check('import_pdf_map_batch_source_sha256_check', sql`${t.sourceSha256} ~ '^[0-9a-f]{64}$'`),
    check('import_pdf_map_batch_row_count_check', sql`${t.rowCount} between 1 and 2000`),
    check('import_pdf_map_batch_source_bytes_check', sql`${t.sourceBytes} between 1 and 16777216`),
  ],
);
export const importPdfMapRow = pgTable(
  'import_pdf_map_row',
  {
    id: id(),
    mapId: uuid('map_id').notNull(),
    batchId: uuid('batch_id').notNull(),
    sourceRowNumber: integer('source_row_number').notNull(),
    raw: jsonb('raw').notNull(),
    rawSha256: text('raw_sha256').notNull(),
  },
  (t) => [
    unique().on(t.mapId, t.sourceRowNumber),
    unique().on(t.id, t.mapId, t.batchId),
    foreignKey({ columns: [t.mapId, t.batchId], foreignColumns: [importPdfMapBatch.id, importPdfMapBatch.batchId] }),
    check('import_pdf_map_row_source_row_number_check', sql`${t.sourceRowNumber} between 2 and 2001`),
    check('import_pdf_map_row_raw_sha256_check', sql`${t.rawSha256} ~ '^[0-9a-f]{64}$'`),
  ],
);
export const importPdfMapResolution = pgTable(
  'import_pdf_map_resolution',
  {
    id: id(),
    rowId: uuid('row_id').notNull().unique(),
    mapId: uuid('map_id').notNull(),
    batchId: uuid('batch_id').notNull(),
    acceptedAttestationId: uuid('accepted_attestation_id').notNull(),
    surveyRecordId: uuid('survey_record_id')
      .notNull()
      .references(() => siteSurveyRecord.id),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    fileObjectId: uuid('file_object_id').notNull(),
    fileVersionId: uuid('file_version_id').notNull(),
    detail: jsonb('detail').notNull(),
    receipt: jsonb('receipt').notNull(),
    beforeRecord: jsonb('before_record').notNull(),
    afterRecord: jsonb('after_record').notNull(),
    resolvedBy: uuid('resolved_by')
      .notNull()
      .references(() => userAccounts.id),
    resolvedAt: at('resolved_at'),
    auditEntryId: uuid('audit_entry_id')
      .notNull()
      .references(() => auditEntries.id),
  },
  (t) => [
    foreignKey({
      columns: [t.rowId, t.mapId, t.batchId],
      foreignColumns: [importPdfMapRow.id, importPdfMapRow.mapId, importPdfMapRow.batchId],
    }),
    foreignKey({
      columns: [t.acceptedAttestationId, t.batchId],
      foreignColumns: [importAttestation.id, importAttestation.batchId],
    }),
    foreignKey({
      columns: [t.fileObjectId, t.organizationId],
      foreignColumns: [fileObject.id, fileObject.organizationId],
    }),
    foreignKey({
      columns: [t.fileVersionId, t.fileObjectId],
      foreignColumns: [fileVersion.id, fileVersion.fileObjectId],
    }),
  ],
);

/** The SQL view retains the exact source relationship without copying accepted rows or plans. */
export const lpsEntrySource = pgView('lps_entry_source', {
  entryId: uuid('lps_entry_id').notNull(),
  rowId: uuid('import_row_id').notNull(),
  batchId: uuid('batch_id').notNull(),
  targetId: uuid('target_id').notNull(),
  acceptedPlanId: uuid('accepted_plan_id').notNull(),
}).existing();

export const lpsSourceResolution = pgTable(
  'lps_source_resolution',
  {
    id: id(),
    entryId: uuid('lps_entry_id').notNull(),
    rowId: uuid('row_id').notNull(),
    targetId: uuid('target_id').notNull(),
    revision: integer('revision').notNull(),
    supersedesId: uuid('supersedes_id'),
    recordedBy: uuid('recorded_by').notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull(),
    operationKey: uuid('operation_key').notNull(),
    decision: text('decision').notNull(),
    auditEntryId: uuid('audit_entry_id').notNull(),
  },
  (t) => [
    foreignKey({
      name: 'lps_source_resolution_lps_entry_id_fkey',
      columns: [t.entryId],
      foreignColumns: [lpsEntry.id],
    }),
    foreignKey({
      name: 'lps_source_resolution_recorded_by_fkey',
      columns: [t.recordedBy],
      foreignColumns: [userAccounts.id],
    }),
    foreignKey({ name: 'lps_source_resolution_supersedes_id_fkey', columns: [t.supersedesId], foreignColumns: [t.id] }),
    foreignKey({
      name: 'lps_source_resolution_audit_entry_id_fkey',
      columns: [t.auditEntryId],
      foreignColumns: [auditEntries.id],
    }),
    foreignKey({
      name: 'lps_source_resolution_source_fk',
      columns: [t.rowId, t.targetId],
      foreignColumns: [importSourceLink.rowId, importSourceLink.targetId],
    }),
    unique('lps_source_resolution_revision_uq').on(t.entryId, t.rowId, t.revision),
    unique('lps_source_resolution_operation_uq').on(t.entryId, t.rowId, t.recordedBy, t.operationKey),
    unique('lps_source_resolution_audit_uq').on(t.auditEntryId),
    unique('lps_source_resolution_supersedes_uq').on(t.supersedesId),
    check('lps_source_resolution_revision_ck', sql`${t.revision}>0 AND (${t.revision}=1)=(${t.supersedesId} IS NULL)`),
    check(
      'lps_source_resolution_decision_ck',
      sql`char_length(${t.decision}) BETWEEN 1 AND 10000 AND ${t.decision}=btrim(${t.decision})`,
    ),
  ],
);
