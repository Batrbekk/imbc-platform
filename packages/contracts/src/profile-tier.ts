import { z } from 'zod';
import { PROFILE_TIERS } from './enums.js';

/**
 * «Изменить Tier» опубликованной компании (прототип `sme.js manageStatus`). Решение владельца 30.11.2026:
 * уровень выбирает эксперт IMBC (`tier.edit`, класс c_imbc), выбор пишется в аудит со старым и новым значением.
 */
export const profileTierChangeInputSchema = z.strictObject({ tier: z.enum(PROFILE_TIERS) });
export type ProfileTierChangeInput = z.infer<typeof profileTierChangeInputSchema>;

/**
 * `tier` — действующий уровень после записи: выбор эксперта, но не ниже Tier 2, пока действует обследование
 * площадки (`surveyFloor`, РЗ-02, IMBC-20). `selected` — сохранённый выбор эксперта.
 */
export const profileTierChangeResultSchema = z.strictObject({
  profileId: z.uuid(),
  tier: z.enum(PROFILE_TIERS),
  selected: z.enum(PROFILE_TIERS),
  surveyFloor: z.boolean(),
  changedAt: z.iso.datetime(),
});
export type ProfileTierChangeResult = z.infer<typeof profileTierChangeResultSchema>;
