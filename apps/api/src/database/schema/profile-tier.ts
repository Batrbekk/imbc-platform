import { sql } from 'drizzle-orm';
import { check, foreignKey, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { userAccounts } from './access.js';
import { profileTier } from './enums.js';
import { manufacturerProfile } from './profile.js';

/**
 * Уровень компании, выбранный экспертом IMBC (решение владельца 30.11.2026 вместо вычисления по IMBC-19…21).
 * Одна строка на профиль: текущий выбор; история — в audit_entries (`tier.edit`). Нет строки — выбора не было,
 * и действует прежнее правило: Tier 1 у проверенного профиля, Tier 2 при действующем обследовании площадки
 * (`effectiveTierSql`). Действующее обследование «Да» держит уровень не ниже Tier 2 (РЗ-02, IMBC-20).
 * Tier 3 по товарам (IMBC-21, AGAR/CDP) хранится отдельно в catalog_tier3_product и этой строкой не задаётся.
 */
export const profileTierSelection = pgTable(
  'profile_tier_selection',
  {
    profileId: uuid('profile_id').primaryKey(),
    organizationId: uuid('organization_id').notNull(),
    tier: profileTier('tier').notNull(),
    /** initial_review — в решении «Одобрить и опубликовать», manual — «Изменить Tier». */
    source: text('source').notNull(),
    chosenBy: uuid('chosen_by')
      .notNull()
      .references(() => userAccounts.id),
    chosenAt: timestamp('chosen_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'profile_tier_selection_profile_org_fk',
      columns: [t.profileId, t.organizationId],
      foreignColumns: [manufacturerProfile.id, manufacturerProfile.organizationId],
    }).onDelete('cascade'),
    check('profile_tier_selection_source_ck', sql`${t.source} in ('initial_review','manual')`),
  ],
);
