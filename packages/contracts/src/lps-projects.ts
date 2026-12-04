import { z } from 'zod';
import { lpsUuidSchema } from './lps-fields.js';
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
  // OBS-01 (owner decision 05.12.2026, instead of 30.11 and 03.12.2026): no investment or job sums for any reader. The
  // portal shows the approved static «$59M+» and «350+» to every role; a sum over a one-project selection disclosed that
  // project's closed figures to the operator and the observer.
});
export type LpsProject = z.infer<typeof lpsProjectSchema>;
export type LpsProjectQuery = z.infer<typeof lpsProjectQuerySchema>;
export type LpsProjectOverview = z.infer<typeof lpsProjectOverviewSchema>;
export type LpsProjectOverviewQuery = z.infer<typeof lpsProjectOverviewQuerySchema>;
