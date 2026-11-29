import { z } from 'zod';
const id = z.uuid(),
  revision = z.number().int().min(0).max(2147483646),
  line = z.string().max(120).trim().min(1),
  stamp = z.iso.datetime({ offset: true });
export const portalForecastDraftSchema = z.strictObject({ title: line, notes: z.string().max(2000), revision });
export const portalForecastTargetSchema = z.strictObject({ fileVersionId: id, revision });
export const portalForecastRestoreSchema = z.strictObject({
  expectedCurrentReleaseId: id,
  operationKey: id,
  reason: z.string().trim().min(1).max(1000),
});
const commodity = z.strictObject({ commodityId: id, label: z.string().max(1000), available: z.boolean() });
export const portalForecastReadSchema = z.strictObject({
  versionId: id.nullable(),
  releaseId: id.nullable(),
  items: z.array(commodity),
});
export const portalForecastDocSchema = z.strictObject({
  fileVersionId: id,
  name: z.string().min(1).max(1024),
  sizeBytes: z.number().int().positive(),
});
export const portalForecastDeskSchema = z.strictObject({
  versionId: id,
  revision,
  title: line.nullable(),
  notes: z.string().max(2000),
  state: z.enum(['draft', 'current', 'superseded']),
  items: z.array(commodity.extend({ document: portalForecastDocSchema.nullable() })),
});
export const portalForecastReleaseSchema = z.strictObject({
  author: z.string().max(500).nullable().optional(),
  id,
  versionId: id,
  previousId: id.nullable(),
  restoredFrom: id.nullable(),
  title: line.nullable(),
  notes: z.string().max(2000),
  at: stamp,
  current: z.boolean(),
  documents: z.number().int().nonnegative(),
  rowCount: z.number().int().nonnegative(),
});
export const portalForecastReleaseListSchema = z.strictObject({
  current: portalForecastReleaseSchema.nullable(),
  items: z.array(portalForecastReleaseSchema),
  total: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
});
export type PortalForecastDesk = z.infer<typeof portalForecastDeskSchema>;
export type PortalForecastRelease = z.infer<typeof portalForecastReleaseSchema>;
