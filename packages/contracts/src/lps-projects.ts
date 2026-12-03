import { z } from 'zod';
import { lpsInvestmentSchema, lpsJobCountSchema, lpsUuidSchema } from './lps-fields.js';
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
/**
 * Every other field of the project record for the operator's project card. Owner decision 30.11.2026 (delta v1.4,
 * instead of the seven fields of LPS-09 of 16.11): the operator reads all fields and all attachments of a project.
 * Authoring metadata (who and when changed the record) is not a project field and stays with IMBC.
 */
export const lpsProjectDetailsSchema = z.strictObject({
  sourceType: lpsOperatorReferenceSchema,
  countries: z.array(lpsOperatorReferenceSchema),
  locations: z.array(z.strictObject({ city: z.string().nullable(), region: lpsOperatorReferenceSchema.nullable() })),
  investmentUsd: lpsInvestmentSchema,
  newJobs: lpsJobCountSchema,
  contacts: z.array(z.strictObject({
    fullName: z.string().nullable(), roleTitle: z.string().nullable(),
    emails: z.array(z.string()), phones: z.array(z.string()),
  })),
  comment: z.string().nullable(),
});
export const lpsOperatorProjectSchema = lpsProjectSchema.safeExtend({ details: lpsProjectDetailsSchema });
export type LpsProjectDetails = z.infer<typeof lpsProjectDetailsSchema>;
export type LpsOperatorProject = z.infer<typeof lpsOperatorProjectSchema>;
const overviewBucket = z.strictObject({ reference: lpsOperatorReferenceSchema.nullable(), count: z.number().int().positive() });
/**
 * Sums of the selected projects' financial fields (investment, new jobs) for the «Инвестиции, USD» and «Новые рабочие
 * места» tiles. `null` — no project of the selection has the value. Only the totals: no per-project figure.
 */
export const lpsPortfolioSchema = z.strictObject({
  investmentUsd: lpsInvestmentSchema,
  newJobs: z.number().int().nonnegative().nullable(),
});
export const lpsProjectOverviewSchema = lpsOperatorDashboardSchema.extend({
  commodityTypes: z.array(overviewBucket),
  potentialByStatus: z.array(z.strictObject({
    statusId: lpsUuidSchema, potential: lpsPotentialSchema.nullable(), count: z.number().int().positive(),
  })),
  /**
   * Portfolio sums (`lpsPortfolioSchema`): IMBC staff and, by the owner decision 30.11.2026 (delta v1.4), the operator.
   * The observer gets the same totals in its own overview (owner decision 03.12.2026), not through this schema.
   */
  portfolio: lpsPortfolioSchema.optional(),
});
export type LpsProject = z.infer<typeof lpsProjectSchema>;
export type LpsProjectQuery = z.infer<typeof lpsProjectQuerySchema>;
export type LpsProjectOverview = z.infer<typeof lpsProjectOverviewSchema>;
export type LpsProjectOverviewQuery = z.infer<typeof lpsProjectOverviewQuerySchema>;
