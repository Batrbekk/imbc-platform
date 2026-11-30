import { z } from 'zod';
import { lpsInvestmentSchema, lpsUuidSchema } from './lps-fields.js';
import {
  LPS_OPERATOR_SORT_COLUMNS,
  lpsOperatorDashboardQuerySchema, lpsOperatorDashboardSchema, lpsOperatorEntrySchema,
  lpsOperatorListSchema, lpsOperatorQuerySchema, lpsOperatorReferenceSchema,
} from './lps-operator.js';

export const LPS_POTENTIALS = ['high', 'medium', 'low'] as const;
export const lpsPotentialSchema = z.enum(LPS_POTENTIALS);
export const LPS_PROJECT_SORT_COLUMNS = [...LPS_OPERATOR_SORT_COLUMNS, 'potential', 'commodityTypes'] as const;
export type LpsPotential = z.infer<typeof lpsPotentialSchema>;
const list = <T extends z.ZodType<string>>(schema: T) =>
  z.union([schema, z.array(schema)]).transform(value => [...new Set(Array.isArray(value) ? value : [value])]).default([]);
const extensions = {
  potentials: list(lpsPotentialSchema),
  commodityTypeIds: list(z.union([lpsUuidSchema, z.literal('unknown')])),
};
export const lpsProjectQuerySchema = lpsOperatorDashboardQuerySchema.safeExtend({
  ...extensions, limit: lpsOperatorQuerySchema.shape.limit.default(20),
  offset: lpsOperatorQuerySchema.shape.offset, direction: lpsOperatorQuerySchema.shape.direction,
  sort: z.enum(LPS_PROJECT_SORT_COLUMNS).default('company'),
});
export const lpsProjectOverviewQuerySchema = lpsOperatorDashboardQuerySchema.safeExtend(extensions);
export const lpsProjectSchema = lpsOperatorEntrySchema.safeExtend({
  potential: lpsPotentialSchema.nullable(),
  /** Only present while the associated manufacturer is currently exposed in the catalog. */
  manufacturerProfileId: lpsUuidSchema.nullable(),
  commodityTypes: z.array(lpsOperatorReferenceSchema),
});
export const lpsProjectListSchema = lpsOperatorListSchema.extend({ items: z.array(lpsProjectSchema) });
const overviewBucket = z.strictObject({ reference: lpsOperatorReferenceSchema.nullable(), count: z.number().int().positive() });
export const lpsProjectOverviewSchema = lpsOperatorDashboardSchema.extend({
  commodityTypes: z.array(overviewBucket),
  potentialByStatus: z.array(z.strictObject({
    statusId: lpsUuidSchema, potential: lpsPotentialSchema.nullable(), count: z.number().int().positive(),
  })),
  /**
   * Sums of the selected projects' financial fields (investment, new jobs). Only readers of the full LPS record
   * (LPS_STAFF_ROLES) receive them; the operator's projection has no financial fields (roles-matrix 28.11, «Портфель»),
   * so the key is absent from its answer. `null` — no project of the selection has the value.
   */
  portfolio: z.strictObject({
    investmentUsd: lpsInvestmentSchema,
    newJobs: z.number().int().nonnegative().nullable(),
  }).optional(),
});
export type LpsProject = z.infer<typeof lpsProjectSchema>;
export type LpsProjectQuery = z.infer<typeof lpsProjectQuerySchema>;
export type LpsProjectOverview = z.infer<typeof lpsProjectOverviewSchema>;
export type LpsProjectOverviewQuery = z.infer<typeof lpsProjectOverviewQuerySchema>;
