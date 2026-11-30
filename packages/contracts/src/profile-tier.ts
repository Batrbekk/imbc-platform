import { z } from 'zod';
import { PROFILE_TIERS } from './enums.js';

/**
 * «Изменить Tier» опубликованной компании (прототип `sme.js manageStatus`). Решение владельца 30.11.2026:
 * уровень выбирает эксперт IMBC (`tier.edit`, класс c_imbc), выбор пишется в аудит со старым и новым значением.
 */
export const profileTierChangeInputSchema = z.strictObject({ tier: z.enum(PROFILE_TIERS) });
export type ProfileTierChangeInput = z.infer<typeof profileTierChangeInputSchema>;

/**
 * `tier` — действующий уровень после записи: выбор эксперта, независимо от обследования. `siteSurveyed` сообщает о действующем обследовании. `selected` — сохранённый выбор эксперта.
 */
export const profileTierChangeResultSchema = z.strictObject({
  profileId: z.uuid(),
  tier: z.enum(PROFILE_TIERS),
  selected: z.enum(PROFILE_TIERS),
  siteSurveyed: z.boolean(),
  changedAt: z.iso.datetime(),
});
export type ProfileTierChangeResult = z.infer<typeof profileTierChangeResultSchema>;
