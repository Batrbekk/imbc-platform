import { sql } from 'drizzle-orm';
import {
  pgTable,
  uuid,
  integer,
  check,
  text,
  primaryKey,
  foreignKey,
  bigint,
  uniqueIndex,
  index,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { id, createdAt } from './_shared.js';
import { forecastVersion } from './forecast.js';
import { dictionaryEntry } from './reference.js';
import { userAccounts } from './access.js';
import { auditEntries } from './platform.js';
import { fileObject, fileVersion } from './files.js';
/** A workbook can be staged before its human title/notes and PDFs are ready. */
export const portalForecastEdition = pgTable(
  'portal_forecast_edition',
  {
    versionId: uuid('version_id')
      .primaryKey()
      .references(() => forecastVersion.id),
    title: text('title').notNull(),
    notes: text('notes').notNull().default(''),
    revision: integer('revision').notNull(),
  },
  (t) => [
    check(
      'portal_forecast_edition_shape_ck',
      sql`${t.revision} > 0 and char_length(btrim(${t.title})) between 1 and 120 and char_length(${t.notes}) <= 2000`,
    ),
  ],
);
/** The PDF belongs to one actual commodity of a particular source version, never to a row or STR/KTRE product. */
export const portalForecastDocument = pgTable(
  'portal_forecast_document',
  {
    versionId: uuid('version_id')
      .notNull()
      .references(() => portalForecastEdition.versionId),
    commodityId: uuid('commodity_id')
      .notNull()
      .references(() => dictionaryEntry.id),
    fileObjectId: uuid('file_object_id')
      .notNull()
      .references(() => fileObject.id),
    fileVersionId: uuid('file_version_id').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.versionId, t.commodityId] }),
    index('portal_forecast_document_file_object_idx').on(t.fileObjectId),
    foreignKey({
      columns: [t.fileVersionId, t.fileObjectId],
      foreignColumns: [fileVersion.id, fileVersion.fileObjectId],
      name: 'portal_forecast_document_object_version_fk',
    }),
  ],
);
/** Restoring pins the original immutable payload in a new serial release. It does not rewrite the legal publication record. */
export const portalForecastRelease = pgTable(
  'portal_forecast_release',
  {
    id: id(),
    number: bigint('number', { mode: 'number' }).generatedAlwaysAsIdentity().notNull(),
    versionId: uuid('version_id')
      .notNull()
      .references(() => forecastVersion.id),
    operationKey: uuid('operation_key').notNull().unique(),
    previousId: uuid('previous_id').references((): AnyPgColumn => portalForecastRelease.id),
    restoredFrom: uuid('restored_from').references((): AnyPgColumn => portalForecastRelease.id),
    actorId: uuid('actor_id')
      .notNull()
      .references(() => userAccounts.id),
    auditId: uuid('audit_id')
      .notNull()
      .unique()
      .references(() => auditEntries.id),
    at: createdAt(),
    reason: text('reason'),
  },
  (t) => [
    uniqueIndex('portal_forecast_release_number_uq').on(t.number),
    check(
      'portal_forecast_release_reason_ck',
      sql`(${t.restoredFrom} is null and ${t.reason} is null) or (${t.restoredFrom} is not null and ${t.previousId} is not null and ${t.restoredFrom}<>${t.previousId} and char_length(btrim(${t.reason})) between 1 and 1000 and ${t.reason} is not null)`,
    ),
  ],
);
