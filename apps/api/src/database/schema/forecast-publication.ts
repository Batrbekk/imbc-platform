import { sql } from 'drizzle-orm';
import {
  check,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { id } from './_shared.js';
import { organizations, userAccounts } from './access.js';
import { forecastPreparationApproval } from './forecast-preparation.js';
import { forecastVersion } from './forecast.js';
import { auditEntries } from './platform.js';

/** One terminal, audited IMBC disposition per problematic source row. */
export const forecastRowResolution = pgTable(
  'forecast_row_resolution',
  {
    id: id(),
    operationKey: uuid('operation_key').notNull().unique(),
    versionId: uuid('version_id')
      .notNull()
      .references(() => forecastVersion.id),
    rowNumber: integer('row_number').notNull(),
    kind: text('kind').notNull(),
    reason: text('reason').notNull(),
    linePayload: jsonb('line_payload'),
    statement: text('statement').notNull(),
    actorId: uuid('actor_id')
      .notNull()
      .references(() => userAccounts.id),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    decidedAt: timestamp('decided_at', { withTimezone: true }).notNull(),
    auditEntryId: uuid('audit_entry_id')
      .notNull()
      .unique()
      .references(() => auditEntries.id),
  },
  (t) => [
    unique('forecast_row_resolution_scope_uq').on(t.versionId, t.rowNumber),
    check(
      'forecast_row_resolution_row_ck',
      sql`${t.rowNumber} between 2 and 1048576`,
    ),
    check(
      'forecast_row_resolution_kind_ck',
      sql`(${t.kind} = 'withhold' and ${t.linePayload} is null)
    or (${t.kind} in ('correct','accept_negative') and jsonb_typeof(${t.linePayload}) is not distinct from 'object')`,
    ),
    check(
      'forecast_row_resolution_attestation_ck',
      sql`${t.reason} ~ '[^[:space:]]' and char_length(${t.reason}) <= 1000
    and ${t.statement} = 'imbc_forecast_resolution_reviewed_v1'`,
    ),
  ],
);

/** Immutable edition proof; only forecast_version.is_current may later change. */
export const forecastPublication = pgTable(
  'forecast_publication',
  {
    versionId: uuid('version_id')
      .primaryKey()
      .references(() => forecastVersion.id),
    operationKey: uuid('operation_key').notNull().unique(),
    previousVersionId: uuid('previous_version_id').references(
      () => forecastVersion.id,
    ),
    preparationApprovalId: uuid('preparation_approval_id')
      .notNull()
      .references(() => forecastPreparationApproval.id),
    scopeSha256: text('scope_sha256').notNull(),
    scope: jsonb('scope').notNull(),
    classificationLabels: jsonb('classification_labels').notNull(),
    statement: text('statement').notNull(),
    actorId: uuid('actor_id')
      .notNull()
      .references(() => userAccounts.id),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    publishedAt: timestamp('published_at', { withTimezone: true }).notNull(),
    auditEntryId: uuid('audit_entry_id')
      .notNull()
      .unique()
      .references(() => auditEntries.id),
  },
  (t) => [
    check(
      'forecast_publication_scope_ck',
      sql`${t.scopeSha256} ~ '^[0-9a-f]{64}$'
    and jsonb_typeof(${t.scope}) = 'object' and jsonb_typeof(${t.classificationLabels}) = 'object'
    and ${t.previousVersionId} is distinct from ${t.versionId}`,
    ),
    check(
      'forecast_publication_attestation_ck',
      sql`${t.statement} = 'imbc_forecast_edition_reviewed_v1'`,
    ),
  ],
);
