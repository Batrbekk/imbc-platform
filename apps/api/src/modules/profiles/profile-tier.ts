import type { ProfileTier } from '@imbc/contracts';
import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';

/** A recorded expert selection wins. Only companies without a selection fall back to the legacy survey rule. */
export const selectedTierSql = (profileId: SQLWrapper) =>
  sql<ProfileTier | null>`(select s.tier from profile_tier_selection s where s.profile_id=${profileId})`;

export const effectiveTierSql = (profileId: SQLWrapper, surveyed: SQLWrapper): SQL<ProfileTier> =>
  sql<ProfileTier>`coalesce(${selectedTierSql(profileId)},case when ${surveyed} then 'tier_2'::profile_tier else 'tier_1'::profile_tier end)`;

export function effectiveTier(selected: ProfileTier | null, surveyed: boolean): ProfileTier {
  return selected ?? (surveyed ? 'tier_2' : 'tier_1');
}
