import { profileTierChangeResultSchema, type ProfileTier } from "@imbc/contracts";

import { api } from "@/lib/api";

/** PUT /v1/profiles/:profileId/tier — «Изменить Tier» (решение владельца 30.11.2026, право tier.edit проверяет сервер). */
export const changeProfileTier = async (profileId: string, tier: ProfileTier) =>
  profileTierChangeResultSchema.parse(
    await api(`/v1/profiles/${encodeURIComponent(profileId)}/tier`, { method: "PUT", json: { tier } }),
  );
