import type { ProfileTier } from '@imbc/contracts';
import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';

/**
 * Уровень компании (решение владельца 30.11.2026 вместо вычисления по IMBC-19…21): выбор эксперта IMBC из
 * profile_tier_selection, но не ниже Tier 2, пока действует обследование площадки «Да» (IMBC-20, РЗ-02, РЗ-05).
 * Без выбора — прежнее значение: Tier 1 или Tier 2 по обследованию, так что опубликованные до выпуска профили
 * не меняются и переноса данных не нужно. Порядок перечисления profile_tier — tier_1 < tier_2 < tier_3, поэтому
 * `greatest`. Tier 3 по товарам (IMBC-21, AGAR/CDP) — отдельная квалификация и сюда не входит.
 * Один источник для каталога, страницы компании, выгрузок, PDF, pull API, дашборда и своего профиля.
 */
export const selectedTierSql = (profileId: SQLWrapper) =>
  sql<ProfileTier | null>`(select s.tier from profile_tier_selection s where s.profile_id=${profileId})`;

export const effectiveTierSql = (profileId: SQLWrapper, surveyed: SQLWrapper): SQL<ProfileTier> =>
  sql<ProfileTier>`greatest(coalesce(${selectedTierSql(profileId)},'tier_1'::profile_tier),case when ${surveyed} then 'tier_2'::profile_tier else 'tier_1'::profile_tier end)`;

const RANK: Record<ProfileTier, number> = { tier_1: 1, tier_2: 2, tier_3: 3 };

/** То же правило в TypeScript — для ответов, где выбор и обследование уже прочитаны. */
export function effectiveTier(selected: ProfileTier | null, surveyed: boolean): ProfileTier {
  const base = selected ?? 'tier_1';
  return surveyed && RANK[base] < RANK.tier_2 ? 'tier_2' : base;
}
