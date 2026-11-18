import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { organizations, userAccounts } from './access.js';
import { auditEntries } from './platform.js';

/** Append-only statement from the IMBC administrator who prepared the exact book and taxonomy. */
export const forecastPreparationApproval = pgTable(
  'forecast_preparation_approval',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sourceSha256: text('source_sha256').notNull(),
    sourceBytes: integer('source_bytes').notNull(),
    horizonEndYear: integer('horizon_end_year').notNull(),
    approvedAliases: jsonb('approved_aliases').notNull(),
    approvedTnVedCodes: jsonb('approved_tn_ved_codes').notNull(),
    classificationLabels: jsonb('classification_labels').notNull(),
    referenceSha256: text('reference_sha256').notNull(),
    statement: text('statement').notNull(),
    approvedBy: uuid('approved_by').notNull(),
    organizationId: uuid('organization_id').notNull(),
    approvedAt: timestamp('approved_at', { withTimezone: true }).notNull(),
    auditEntryId: uuid('audit_entry_id')
      .notNull()
      .unique()
      .references(() => auditEntries.id),
  },
  (t) => [
    foreignKey({
      name: 'forecast_prepare_actor_fk',
      columns: [t.approvedBy],
      foreignColumns: [userAccounts.id],
    }),
    foreignKey({
      name: 'forecast_prepare_org_fk',
      columns: [t.organizationId],
      foreignColumns: [organizations.id],
    }),
    unique('forecast_preparation_exact_scope_uq').on(
      t.approvedBy,
      t.organizationId,
      t.sourceSha256,
      t.sourceBytes,
      t.horizonEndYear,
      t.referenceSha256,
    ),
    check(
      'forecast_preparation_hashes_ck',
      sql`${t.sourceSha256} ~ '^[0-9a-f]{64}$' and ${t.referenceSha256} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      'forecast_preparation_source_ck',
      sql`${t.sourceBytes} between 1 and 67108864 and ${t.horizonEndYear} between 1000 and 9999`,
    ),
    check(
      'forecast_preparation_statement_ck',
      sql`${t.statement} = 'imbc_retained_forecast_prepared_v1' and jsonb_typeof(${t.approvedAliases}) = 'object' and jsonb_typeof(${t.approvedTnVedCodes}) = 'array' and jsonb_typeof(${t.classificationLabels}) = 'array'`,
    ),
  ],
);
