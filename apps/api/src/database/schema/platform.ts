import { type SQL, sql } from 'drizzle-orm';
import {
  boolean,
  bigint,
  check,
  date,
  foreignKey,
  index,
  inet,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, id } from './_shared.js';
import { organizations, userAccounts } from './access.js';
import { commodityGroup, profileTier, snapshotPeriod, updateStatus } from './enums.js';
import { manufacturerProfiles } from './profiles.js';

/*
 * Справочники — по DBML в reference.ts, журнал писем — в notifications.ts; скелетные `dictionaries`,
 * `dictionary_entries` и `notifications_sent` удалены contract этапа 2 (0011).
 */

/**
 * Журнал аудита (AUD-01…03): append-only, 5 лет. Роль приложения не имеет
 * UPDATE/DELETE (см. миграцию 9999_grants). Партиционирование по месяцам —
 * отдельной ручной миграцией перед production.
 */
export const auditEntries = pgTable(
  'audit_entries',
  {
    id: id(),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
    userId: uuid('user_id'),
    organizationId: uuid('organization_id'),
    action: text('action').notNull(),
    objectType: text('object_type').notNull(),
    objectId: text('object_id'),
    outcome: text('outcome').notNull().default('ok'),
    diff: jsonb('diff'),
    isAccountEvent: boolean('is_account_event').notNull().default(false),
    ip: inet('ip'),
  },
  (t) => [
    index('audit_entries_at_idx').on(t.at),
    index('audit_entries_object_idx').on(t.objectType, t.objectId),
    index('audit_entries_user_idx').on(t.userId, t.at),
  ],
);

/** Снимки активности недели и месяца (AUD-04). */
export const activitySnapshots = pgTable(
  'activity_snapshots',
  {
    id: id(),
    period: snapshotPeriod('period').notNull(),
    periodStart: date('period_start').notNull(),
    counts: jsonb('counts').notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('activity_snapshots_uq').on(t.period, t.periodStart)],
);

/**
 * Проекция каталога: одна строка на видимый профиль, собрана только из верифицированных
 * редакций (архитектура §10). Видимый профиль — Verified и due diligence green/amber при любом
 * статусе актуальности (раздел 4); unresponsive остаётся в выдаче (UPD-04) и идёт ниже остальных.
 * Её читают поиск, страница компании, выгрузки, pull API и дашборд — и ничего больше. Исключение —
 * собственный профиль производителя (ProfilesService.own): одна строка своего профиля, только поле
 * tier (IMBC-22, GEN-11).
 */
export const catalogVisible = pgTable(
  'catalog_visible',
  {
    profileId: uuid('profile_id')
      .primaryKey()
      .references(() => manufacturerProfiles.id, { onDelete: 'cascade' }),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    bin: text('bin').notNull(),
    nameEn: text('name_en').notNull(),
    nameRu: text('name_ru').notNull(),
    nameNormalized: text('name_normalized').notNull(),
    /** Короткая ОПФ, код LegalFormCode (LLP, JSC, IE…); NULL — форма не узнана (delta v1.4, миграция 0111). */
    legalForm: text('legal_form'),
    region: text('region').notNull(),
    commodityGroups: commodityGroup('commodity_groups').array().notNull(),
    commodityTypes: text('commodity_types').array().notNull(),
    tnvedCodes: text('tnved_codes').array().notNull(),
    kpvedCodes: text('kpved_codes').array().notNull(),
    okedCodes: text('oked_codes').array().notNull(),
    certificateTypes: text('certificate_types').array().notNull(),
    certificatesValidUntil: jsonb('certificates_valid_until').notNull(),
    mainTnved: text('main_tnved'),
    // Three canonical INTEGER personnel components can sum above INTEGER, still safely below JS 2^53.
    headcountTotal: bigint('headcount_total', { mode: 'number' }),
    siteSurveyed: boolean('site_surveyed').notNull().default(false),
    /**
     * Прежний тир (IMBC-19, IMBC-20) из site_surveyed — для предыдущей версии приложения (NFR-06). Текущий код читает
     * уровень через effectiveTierSql: выбор эксперта из profile_tier_selection (решение владельца 30.11.2026).
     */
    tier: profileTier('tier')
      .notNull()
      .generatedAlwaysAs(
        (): SQL =>
          sql`case when ${catalogVisible.siteSurveyed} then 'tier_2'::profile_tier else 'tier_1'::profile_tier end`,
      ),
    unifiedRegister: boolean('unified_register').notNull().default(false),
    worksWithCount: smallint('works_with_count').notNull().default(0),
    updateStatus: updateStatus('update_status').notNull(),
    pendingChanges: boolean('pending_changes').notNull().default(false),
    verifiedAt: timestamp('verified_at', { withTimezone: true }).notNull(),
    /** Полный набор полей страницы компании (OPR-10, OPR-11, DATA-35). */
    card: jsonb('card').notNull(),
    refreshedAt: timestamp('refreshed_at', { withTimezone: true }).notNull().defaultNow(),
    projectionVersion: integer('projection_version').notNull().default(1),
  },
  (t) => [
    check('catalog_projection_version_ck', sql`${t.projectionVersion} in (1, 2)`),
    uniqueIndex('catalog_profile_org_uq').on(t.profileId, t.organizationId),
    foreignKey({
      name: 'catalog_profile_org_fk',
      columns: [t.profileId, t.organizationId],
      foreignColumns: [manufacturerProfiles.id, manufacturerProfiles.organizationId],
    }).onDelete('cascade'),
    index('catalog_name_trgm_idx').using('gin', sql`${t.nameNormalized} gin_trgm_ops`),
    index('catalog_groups_idx').using('gin', t.commodityGroups),
    index('catalog_types_idx').using('gin', t.commodityTypes),
    index('catalog_certs_idx').using('gin', t.certificateTypes),
    index('catalog_oked_idx').using('gin', t.okedCodes),
    index('catalog_region_idx').on(t.region),
    index('catalog_verified_idx').on(t.verifiedAt),
  ],
);
