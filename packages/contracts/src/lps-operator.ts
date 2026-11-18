import { z } from 'zod';
import { LOCALES } from './enums.js';
import { lpsDateSchema, lpsPlannedLaunchSchema, lpsSearchTextSchema, lpsUuidSchema } from './lps-fields.js';

/** LPS-09: human-approved seven business fields; no staff graph or authoring metadata. */
export const LPS_OPERATOR_SORT_COLUMNS = ['company', 'scopeDescription', 'status', 'commodityGroups', 'regions', 'plannedLaunch', 'lastUpdatedOn'] as const;
export const lpsOperatorReferenceSchema = z.strictObject({
  id: lpsUuidSchema, code: z.string(),
  names: z.strictObject({ en: z.string().nullable(), ru: z.string().nullable(), kk: z.string().nullable() }),
});
export const lpsOperatorEntrySchema = z.strictObject({
  id: lpsUuidSchema,
  company: z.strictObject({ id: lpsUuidSchema, name: z.string() }),
  scopeDescription: z.string(), status: lpsOperatorReferenceSchema,
  commodityGroups: z.array(lpsOperatorReferenceSchema), regions: z.array(lpsOperatorReferenceSchema),
  plannedLaunch: lpsPlannedLaunchSchema, lastUpdatedOn: lpsDateSchema.nullable(),
}).superRefine((value, ctx) => {
  for (const key of ['commodityGroups', 'regions'] as const) {
    if (new Set(value[key].map(item => item.id)).size !== value[key].length)
      ctx.addIssue({ code: 'custom', path: [key], message: 'duplicate_reference' });
  }
});
const list = (schema: z.ZodType<string>) => z.union([schema, z.array(schema)]).transform(value => [...new Set(Array.isArray(value) ? value : [value])]).default([]);
const reference = z.union([lpsUuidSchema, z.literal('unknown')]);
export const lpsOperatorFiltersSchema = z.strictObject({
  q: lpsSearchTextSchema, statusIds: list(lpsUuidSchema),
  commodityGroupIds: list(reference), regionIds: list(reference),
  lastUpdatedFrom: lpsDateSchema.optional(), lastUpdatedTo: lpsDateSchema.optional(),
}).refine(value => !value.lastUpdatedFrom || !value.lastUpdatedTo || value.lastUpdatedFrom <= value.lastUpdatedTo,
  { path: ['lastUpdatedTo'], message: 'date_range' });
export const lpsOperatorQuerySchema = lpsOperatorFiltersSchema.safeExtend({
  offset: z.coerce.number().int().nonnegative().default(0), limit: z.coerce.number().int().min(1).max(200).default(50),
  sort: z.enum(LPS_OPERATOR_SORT_COLUMNS).default('company'), direction: z.enum(['asc', 'desc']).default('asc'),
  locale: z.enum(LOCALES).default('kk'),
});
export const lpsOperatorDashboardQuerySchema = lpsOperatorFiltersSchema.safeExtend({ locale: z.enum(LOCALES).default('kk') });
export const lpsOperatorListSchema = z.strictObject({
  items: z.array(lpsOperatorEntrySchema), total: z.number().int().nonnegative(), offset: z.number().int().nonnegative(), limit: z.number().int().positive(),
});
const bucket = z.strictObject({ reference: lpsOperatorReferenceSchema.nullable(), count: z.number().int().positive() });
const statusBucket = z.strictObject({ reference: lpsOperatorReferenceSchema, count: z.number().int().positive() });
export const lpsOperatorDashboardSchema = z.strictObject({
  totalEntries: z.number().int().nonnegative(), totalCompanies: z.number().int().nonnegative(),
  statuses: z.array(statusBucket), commodityGroups: z.array(bucket), regions: z.array(bucket),
});
export type LpsOperatorEntry = z.infer<typeof lpsOperatorEntrySchema>;
export type LpsOperatorReference = z.infer<typeof lpsOperatorReferenceSchema>;
export type LpsOperatorFilters = z.infer<typeof lpsOperatorFiltersSchema>;
export type LpsOperatorQuery = z.infer<typeof lpsOperatorQuerySchema>;
export type LpsOperatorDashboard = z.infer<typeof lpsOperatorDashboardSchema>;
