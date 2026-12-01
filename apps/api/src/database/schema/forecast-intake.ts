import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uuid,
} from 'drizzle-orm/pg-core';
import { forecastVersion } from './forecast.js';
import { forecastPreparationApproval } from './forecast-preparation.js';
import { auditEntries } from './platform.js';

/** Source and approved reference provenance for the original draft, separate from the version lifecycle. */
export const forecastIntakeSource = pgTable(
  'forecast_intake_source',
  {
    versionId: uuid('version_id')
      .primaryKey()
      .references(() => forecastVersion.id),
    sourceSha256: text('source_sha256').notNull().unique(),
    sourceBytes: integer('source_bytes').notNull(),
    sheetName: text('sheet_name').notNull(),
    sourceRows: integer('source_rows').notNull(),
    draftRows: integer('draft_rows').notNull(),
    withheldRows: integer('withheld_rows').notNull(),
    issueCount: integer('issue_count').notNull(),
    approvedAliases: jsonb('approved_aliases').notNull(),
    approvedTnVedCodes: jsonb('approved_tn_ved_codes').notNull(),
    // Historical receipts remain readable to custodians; every future intake requires this reference.
    preparationApprovalId: uuid('preparation_approval_id'),
    auditEntryId: uuid('audit_entry_id')
      .notNull()
      .unique()
      .references(() => auditEntries.id),
  },
  (t) => [
    foreignKey({
      name: 'forecast_intake_preparation_fk',
      columns: [t.preparationApprovalId],
      foreignColumns: [forecastPreparationApproval.id],
    }),
    check(
      'forecast_intake_preparation_ck',
      sql`${t.preparationApprovalId} is not null`,
    ),
    check(
      'forecast_intake_digest_ck',
      sql`${t.sourceSha256} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      'forecast_intake_source_ck',
      sql`${t.sourceBytes} between 1 and 67108864 and char_length(${t.sheetName}) between 1 and 31 and ${t.sheetName}=btrim(${t.sheetName}) and ${t.sheetName} !~ '[[:cntrl:]]'`,
    ),
    check(
      'forecast_intake_row_counts_ck',
      sql`${t.sourceRows} between 0 and 249999 and ${t.draftRows} >= 0 and ${t.withheldRows} >= 0 and ${t.draftRows} + ${t.withheldRows} = ${t.sourceRows} and ${t.issueCount} >= ${t.withheldRows}`,
    ),
    check(
      'forecast_intake_reference_ck',
      sql`jsonb_typeof(${t.approvedAliases}) = 'object' and jsonb_typeof(${t.approvedTnVedCodes}) = 'array'`,
    ),
  ],
);

/** Optional, literal workbook group keyed by sealed source row; older imports carry no group fact. */
export const forecastSourceRowGroup = pgTable('forecast_source_row_group', {
  versionId: uuid('version_id').notNull().references(() => forecastVersion.id),
  rowNumber: integer('row_number').notNull(),
  label: text('label').notNull(),
}, t => [
  primaryKey({name:'forecast_source_row_group_pk',columns:[t.versionId,t.rowNumber]}),
  check('forecast_source_row_group_bounds_ck',sql`${t.rowNumber} between 2 and 1048576 and char_length(${t.label}) between 1 and 500 and ${t.label}=btrim(${t.label}) and ${t.label} !~ '[[:cntrl:]]'`),
]);
