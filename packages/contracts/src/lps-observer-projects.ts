import { z } from 'zod';
import { LOCALES } from './enums.js';
import { lpsUuidSchema, lpsPlannedLaunchSchema, lpsSearchTextSchema } from './lps-fields.js';
import { lpsPortfolioSchema, lpsPotentialSchema } from './lps-projects.js';
import { lpsOperatorReferenceSchema as ref } from './lps-operator.js';
const n = z.int().nonnegative(),
  refKey = z.union([lpsUuidSchema, z.literal('unknown')]);
const list = (item: z.ZodType<string>) =>
  z
    .union([item, z.array(item).max(150)])
    .transform((x) => [...new Set(Array.isArray(x) ? x : [x])])
    .default([]);
export const lpsObserverProjectOverviewQuerySchema = z.strictObject({
  q: lpsSearchTextSchema,
  statusIds: list(lpsUuidSchema),
  regionIds: list(refKey),
  commodityTypeIds: list(refKey),
  potentials: z
    .union([lpsPotentialSchema, z.array(lpsPotentialSchema).max(3)])
    .transform((x) => [...new Set(Array.isArray(x) ? x : [x])])
    .default([]),
  locale: z.enum(LOCALES).default('kk'),
});
export const lpsObserverProjectQuerySchema = lpsObserverProjectOverviewQuerySchema.extend({
  limit: z.coerce.number().int().min(1).max(200).default(20),
  offset: z.coerce.number().int().nonnegative().max(2000000).default(0),
  direction: z.enum(['asc', 'desc']).default('asc'),
  sort: z
    .enum(['company', 'scopeDescription', 'status', 'regions', 'commodityTypes', 'potential', 'plannedLaunch'])
    .default('company'),
});
export const lpsObserverProjectSchema = z.strictObject({
  id: lpsUuidSchema,
  companyName: z.string(),
  scopeDescription: z.string(),
  status: ref,
  regions: z.array(ref),
  commodityTypes: z.array(ref),
  potential: lpsPotentialSchema.nullable(),
  plannedLaunch: lpsPlannedLaunchSchema,
  manufacturerProfileId: lpsUuidSchema.nullable(),
});
export const lpsObserverProjectListSchema = z.strictObject({
  items: z.array(lpsObserverProjectSchema),
  total: n,
  limit: z.int().positive(),
  offset: n,
});
const buck = z.strictObject({ reference: ref.nullable(), count: z.int().positive() });
export const lpsObserverProjectOverviewSchema = z.strictObject({
  totalEntries: n,
  statuses: z.array(buck.extend({ reference: ref })),
  regions: z.array(buck),
  commodityTypes: z.array(buck),
  potentialByStatus: z.array(
    z.strictObject({ statusId: lpsUuidSchema, potential: lpsPotentialSchema.nullable(), count: z.int().positive() }),
  ),
  /**
   * Owner decision 03.12.2026: the observer sees the «Инвестиции, USD» and «Новые рабочие места» totals of its
   * selection, as the operator does. Only the two sums: the open project projection stays without financial fields.
   */
  portfolio: lpsPortfolioSchema,
});
export type LpsObserverProject = z.output<typeof lpsObserverProjectSchema>;
export type LpsObserverProjectList = z.output<typeof lpsObserverProjectListSchema>;
export type LpsObserverProjectOverview = z.output<typeof lpsObserverProjectOverviewSchema>;
export type LpsObserverProjectQuery = z.output<typeof lpsObserverProjectQuerySchema>;
export type LpsObserverProjectOverviewQuery = z.output<typeof lpsObserverProjectOverviewQuerySchema>;
