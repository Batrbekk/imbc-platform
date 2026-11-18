import { MAX_FILE_BYTES } from '@imbc/contracts';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, id } from './_shared.js';
import { organizations, userAccounts } from './access.js';
import { dataClass, filePurpose } from './enums.js';

/*
 * Файлы по DBML (`file_object`, `file_version`, `org_chart_sample`): байты — в объектном хранилище,
 * в одном приватном рабочем бакете; строка домена указывает на file_object (DATA-05).
 * Скелетные `file_objects` и `file_versions` удалены contract этапа 2 (0011); колонки скелета профиля,
 * обследований и прогноза, ссылавшиеся на них, ссылаются на file_object и file_version.
 */

/** Файл: владелец, назначение и класс данных. Организация пуста только у отчёта обследования без БИН. */
export const fileObject = pgTable(
  'file_object',
  {
    id: id(),
    organizationId: uuid('organization_id').references(() => organizations.id),
    purpose: filePurpose('purpose').notNull(),
    dataClass: dataClass('data_class').notNull(),
    createdAt: createdAt(),
    /** A never-bound upload claimed for purge cannot be downloaded, rebound, re-versioned. */
    purgeRequestedAt: timestamp('purge_requested_at', { withTimezone: true }),
  },
  (t) => [uniqueIndex('file_object_id_org_uq').on(t.id, t.organizationId)],
);

/**
 * Immutable version metadata (DATA-05/06); previous versions and owner pins remain historical evidence.
 * storage_verified_at is operational registration evidence and is not a business status or a live S3 guarantee.
 * The existing positive/version/storage-key constraints remain; upload-purpose size policy stays in upload validation.
 */
export const fileVersion = pgTable(
  'file_version',
  {
    id: id(),
    fileObjectId: uuid('file_object_id')
      .notNull()
      .references(() => fileObject.id),
    versionNumber: integer('version_number').notNull(),
    originalName: text('original_name').notNull(),
    byteSize: bigint('byte_size', { mode: 'number' }).notNull(),
    declaredMediaType: text('declared_media_type').notNull(),
    /** Тип по содержимому, а не по имени (DATA-06). */
    detectedMediaType: text('detected_media_type'),
    checksum: text('checksum').notNull(),
    /** Last confirmed private storage registration/legacy transfer, not a live object-store guarantee. */
    storageVerifiedAt: timestamp('storage_verified_at', { withTimezone: true }),
    uploadedAt: timestamp('uploaded_at', { withTimezone: true }).notNull().defaultNow(),
    uploadedBy: uuid('uploaded_by').references(() => userAccounts.id),
    /** Случайный ключ объекта без имени файла (NFR-09). */
    storageKey: text('storage_key').notNull(),
  },
  (t) => [
    uniqueIndex('file_version_number_uq').on(t.fileObjectId, t.versionNumber),
    uniqueIndex('file_version_id_object_uq').on(t.id, t.fileObjectId),
    uniqueIndex('file_version_storage_key_uq').on(t.storageKey),
    check('file_version_number_ck', sql`${t.versionNumber} > 0`),
    check('file_version_byte_size_ck', sql`${t.byteSize} between 1 and ${sql.raw(String(MAX_FILE_BYTES))}`),
  ],
);

/**
 * Optional organisation-chart sample (MAN-19, ADM-11). Upload activates the newest sample in the same transaction.
 * A stable advisory lock serializes the first-ever concurrent uploads; previous rows retain history.
 * The default false requires explicit transactional activation rather than making an arbitrary raw insertion current.
 */
export const orgChartSample = pgTable(
  'org_chart_sample',
  {
    id: id(),
    fileObjectId: uuid('file_object_id')
      .notNull()
      .references(() => fileObject.id),
    uploadedBy: uuid('uploaded_by')
      .notNull()
      .references(() => userAccounts.id),
    uploadedAt: timestamp('uploaded_at', { withTimezone: true }).notNull(),
    isCurrent: boolean('is_current').notNull().default(false),
  },
  (t) => [
    uniqueIndex('org_chart_sample_file_uq').on(t.fileObjectId),
    // Частичный уникальный индекс не откладывается: смена текущего образца — два UPDATE (снять, затем поставить).
    uniqueIndex('org_chart_sample_current_uq')
      .on(t.isCurrent)
      .where(sql`${t.isCurrent}`),
  ],
);
