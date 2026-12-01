import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { id } from './_shared.js';
import { userAccounts } from './access.js';
import { dictionaryEntry } from './reference.js';

/** Canonical Release 2 tables. The old plural tables are preserved as legacy evidence. */
export const forecastVersion = pgTable(
  'forecast_version',
  {
    id: id(),
    horizonEndYear: integer('horizon_end_year').notNull(),
    importedAt: timestamp('imported_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    importedBy: uuid('imported_by')
      .notNull()
      .references(() => userAccounts.id),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    publishedBy: uuid('published_by').references(() => userAccounts.id),
    isCurrent: boolean('is_current').notNull().default(false),
  },
  (t) => [
    uniqueIndex('forecast_version_current_uq')
      .on(t.isCurrent)
      .where(sql`${t.isCurrent}`),
    check(
      'forecast_version_horizon_ck',
      sql`${t.horizonEndYear} between 1000 and 9999`,
    ),
    check(
      'forecast_version_publish_ck',
      sql`(${t.publishedAt} is null) = (${t.publishedBy} is null) and (not ${t.isCurrent} or ${t.publishedAt} is not null)`,
    ),
  ],
);

export const forecastImportIssue = pgTable(
  'forecast_import_issue',
  {
    id: id(),
    forecastVersionId: uuid('forecast_version_id')
      .notNull()
      .references(() => forecastVersion.id),
    rowNumber: integer('row_number').notNull(),
    field: text('field'),
    problem: text('problem').notNull(),
    sourceValues: jsonb('source_values').$type<Record<string, unknown>>(),
    resolution: text('resolution'),
    resolvedBy: uuid('resolved_by').references(() => userAccounts.id),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  },
  (t) => [
    index('forecast_import_issue_version_row_idx').on(
      t.forecastVersionId,
      t.rowNumber,
    ),
    check(
      'forecast_import_issue_row_ck',
      sql`${t.rowNumber} between 2 and 1048576`,
    ),
    check(
      'forecast_import_issue_field_ck',
      sql`${t.field} in ('source_id','kpved_code','kpved_name','tn_ved_code','commodity','subcommodity','description','unit','total_quantity')`,
    ),
    check('forecast_import_issue_problem_ck', sql`btrim(${t.problem}) <> ''`),
    check(
      'forecast_import_issue_permitted_source_ck',
      sql`${t.sourceValues} is null or (jsonb_typeof(${t.sourceValues}) = 'object' and (${t.sourceValues} - ARRAY['source_id','kpved_code','kpved_name','tn_ved_code','commodity','subcommodity','description','unit','total_quantity']) = '{}'::jsonb)`,
    ),
    check(
      'forecast_import_issue_resolution_ck',
      sql`(${t.resolution} is null and ${t.resolvedBy} is null and ${t.resolvedAt} is null) or (${t.resolution} is not null and btrim(${t.resolution}) <> '' and ${t.resolvedBy} is not null and ${t.resolvedAt} is not null)`,
    ),
  ],
);

export const forecastLine = pgTable(
  'forecast_line',
  {
    id: id(),
    forecastVersionId: uuid('forecast_version_id')
      .notNull()
      .references(() => forecastVersion.id),
    rowNumber: integer('row_number').notNull(),
    sourceId: text('source_id'),
    kpvedCode: text('kpved_code'),
    kpvedName: text('kpved_name'),
    kpvedEntryId: uuid('kpved_entry_id').references(() => dictionaryEntry.id),
    tnVedCode: text('tn_ved_code').notNull(),
    commodityId: uuid('commodity_id')
      .notNull()
      .references(() => dictionaryEntry.id),
    /** Legacy consolidated rows. A 2026-12-01 book row has subcommodityName instead (0112). */
    subcommodityId: uuid('subcommodity_id').references(() => dictionaryEntry.id),
    description: text('description').notNull(),
    unitId: uuid('unit_id')
      .notNull()
      .references(() => dictionaryEntry.id),
    totalQuantity: numeric('total_quantity').notNull(),
    /** Решение IMBC 01.12.2026: подкатегория книги — английский текст строки без справочника. */
    subcommodityName: text('subcommodity_name'),
    /** Решение IMBC 01.12.2026: FPAL хранится и показывается только сотрудникам IMBC. */
    fpalCode: text('fpal_code'),
  },
  (t) => [
    uniqueIndex('forecast_line_version_row_uq').on(
      t.forecastVersionId,
      t.rowNumber,
    ),
    index('forecast_line_edition_page_idx').on(t.forecastVersionId, t.id),
    index('forecast_line_version_tn_ved_idx').on(
      t.forecastVersionId,
      t.tnVedCode.op('text_pattern_ops'),
    ),
    foreignKey({
      name: 'forecast_line_subcommodity_parent_fk',
      columns: [t.subcommodityId, t.commodityId],
      foreignColumns: [dictionaryEntry.id, dictionaryEntry.parentEntryId],
    }),
    index('forecast_line_subcommodity_parent_idx').on(
      t.subcommodityId,
      t.commodityId,
    ),
    index('forecast_line_version_hierarchy_idx').on(
      t.forecastVersionId,
      t.commodityId,
      t.subcommodityId,
    ),
    check('forecast_line_row_ck', sql`${t.rowNumber} between 2 and 1048576`),
    check('forecast_line_tn_ved_ck', sql`${t.tnVedCode} ~ '^[0-9]{1,10}$'`),
    check('forecast_line_description_ck', sql`btrim(${t.description}) <> ''`),
    check(
      'forecast_line_subcommodity_source_ck',
      sql`(${t.subcommodityId} IS NOT NULL AND ${t.subcommodityName} IS NULL AND ${t.fpalCode} IS NULL)
  OR (${t.subcommodityId} IS NULL AND ${t.subcommodityName} IS NOT NULL AND ${t.subcommodityName} ~ '[^[:space:]]'
    AND ${t.subcommodityName}=btrim(${t.subcommodityName}) AND char_length(${t.subcommodityName})<=32767
    AND (${t.fpalCode} IS NULL OR (${t.fpalCode}=btrim(${t.fpalCode}) AND char_length(${t.fpalCode}) BETWEEN 1 AND 200
      AND ${t.fpalCode} !~ '[[:cntrl:]]')))`,
    ),
    // Negative values also require the explicit original-issue decision enforced by the insert seal.
    check(
      'forecast_line_finite_quantity_ck',
      sql`${t.totalQuantity} > '-Infinity'::numeric and ${t.totalQuantity} < 'Infinity'::numeric`,
    ),
  ],
);

export const forecastClassification = pgTable(
  'forecast_classification',
  {
    subcommodityId: uuid('subcommodity_id')
      .notNull()
      .references(() => dictionaryEntry.id),
    commodityTypeId: uuid('commodity_type_id')
      .notNull()
      .references(() => dictionaryEntry.id),
    approvedBy: uuid('approved_by')
      .notNull()
      .references(() => userAccounts.id),
    approvedAt: timestamp('approved_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.subcommodityId, t.commodityTypeId] })],
);

/**
 * NFR (стенд 01.12.2026, 0114): неизменяемая проекция опубликованного выпуска для чтения — подписи значений
 * справочников и строки с готовыми названиями на трёх языках. Заполняется при публикации; FPAL — только
 * через функции чтения (GEN-08), у роли приложения прав на таблицы нет.
 */
export const forecastEditionLabel = pgTable(
  'forecast_edition_label',
  {
    versionId: uuid('version_id').notNull().references(() => forecastVersion.id),
    entryId: uuid('entry_id').notNull(),
    label: jsonb('label').notNull(),
    nameKk: text('name_kk'),
    nameRu: text('name_ru'),
    nameEn: text('name_en'),
  },
  (t) => [primaryKey({ name: 'forecast_edition_label_pk', columns: [t.versionId, t.entryId] })],
);

export const forecastEditionRow = pgTable(
  'forecast_edition_row',
  {
    versionId: uuid('version_id').notNull().references(() => forecastVersion.id),
    lineId: uuid('line_id').notNull(),
    rowNumber: integer('row_number').notNull(),
    sourceGroup: text('source_group'),
    kpvedCode: text('kpved_code'),
    kpvedName: text('kpved_name'),
    kpvedEntryId: uuid('kpved_entry_id'),
    tnVedCode: text('tn_ved_code').notNull(),
    commodityId: uuid('commodity_id').notNull(),
    subcommodityId: uuid('subcommodity_id'),
    unitId: uuid('unit_id').notNull(),
    description: text('description').notNull(),
    totalQuantity: numeric('total_quantity').notNull(),
    fpalCode: text('fpal_code'),
    commodityKk: text('commodity_kk'),
    commodityRu: text('commodity_ru'),
    commodityEn: text('commodity_en'),
    subcommodityKk: text('subcommodity_kk'),
    subcommodityRu: text('subcommodity_ru'),
    subcommodityEn: text('subcommodity_en'),
    unitKk: text('unit_kk'),
    unitRu: text('unit_ru'),
    unitEn: text('unit_en'),
    searchText: text('search_text').notNull(),
  },
  (t) => [
    primaryKey({ name: 'forecast_edition_row_pk', columns: [t.versionId, t.lineId] }),
    uniqueIndex('forecast_edition_row_order_uq').on(t.versionId, t.rowNumber),
  ],
);

export const forecastEditionSummary = pgTable('forecast_edition_summary', {
  versionId: uuid('version_id').primaryKey().references(() => forecastVersion.id),
  rowCount: integer('row_count').notNull(),
});
