import { z } from 'zod';

const text = z
  .string()
  .max(50_000)
  .refine((value) => !value.includes('\0'));
const requiredText = text.refine((value) => value.trim().length > 0);
export const portalNdaTexts = z.strictObject({ ru: text, kk: text, en: text });
export const portalNdaEditionTexts = z.strictObject({ ru: requiredText, kk: requiredText, en: requiredText });
const label = z.string().trim().min(1).max(32);
const version = z.number().int().positive().max(2147483647);
const revision = z.number().int().nonnegative().max(2147483646);
const interval = { validFrom: z.iso.date().nullable(), validUntil: z.iso.date().nullable() };
const validInterval = (value: { validFrom: string | null; validUntil: string | null }) =>
  value.validUntil === null || (value.validFrom !== null && value.validFrom <= value.validUntil);
export const portalNdaDraftInput = z
  .strictObject({
    revision,
    label,
    texts: portalNdaTexts,
    notes: z
      .string()
      .max(2000)
      .refine((x) => !x.includes('\0')),
    requireReacceptance: z.boolean(),
    ...interval,
  })
  .refine(validInterval);
export const portalNdaEdition = portalNdaDraftInput.safeExtend({
  id: z.uuid(),
  state: z.enum(['draft', 'active', 'archived']),
  versionNumber: version.nullable(),
  updatedAt: z.iso.datetime(),
});
export const portalNdaPublish = z.strictObject({
  revision: version,
  previousVersionNumber: version.nullable(),
  operationKey: z.uuid(),
});
export const portalNdaRemove = z.strictObject({ revision: version });
export type PortalNdaDraft = z.infer<typeof portalNdaDraftInput>;
export type PortalNdaEdition = z.infer<typeof portalNdaEdition>;
export const portalNdaSummary = z.strictObject({
  id: z.uuid(),
  revision: version,
  label,
  state: z.enum(['draft', 'active', 'archived']),
  versionNumber: version.nullable(),
  requireReacceptance: z.boolean(),
  ...interval,
  updatedAt: z.iso.datetime(),
  signed: z.number().int().nonnegative(),
  author: z.string().max(500).nullable(),
});
export const portalNdaList = z.strictObject({
  items: z.array(portalNdaSummary).max(25),
  active: portalNdaSummary.nullable(),
  activeCounts: z
    .strictObject({ signed: z.number().int().nonnegative(), eligible: z.number().int().nonnegative() })
    .refine((c) => c.signed <= c.eligible),
  currentVersionNumber: version.nullable(),
  total: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
  limit: z.literal(25),
});
