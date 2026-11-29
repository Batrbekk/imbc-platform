import { z } from 'zod';
import { LOCALES } from './enums.js';

const id = z.uuid().toLowerCase();
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const horizon = z.number().int().min(1000).max(9999);
const count = z.number().int().nonnegative();
const alias = z.strictObject({
  source: z.string().trim().min(1).max(32767),
  dictionaryEntryId: id,
});
const reviewer = z.strictObject({ expectedAccountId: id, expectedOrganizationId: id });
export const forecastIntakeAliasBytes = 16 * 1024 * 1024;
export const forecastPreparationStatement = 'imbc_retained_forecast_prepared_v1' as const;

export const forecastIntakeAliasesSchema = z.strictObject({
  commodities: z.array(alias).max(5000),
  subcommodities: z.array(alias.extend({ parentCommodityId: id })).max(50000),
  units: z.array(alias).max(5000),
  kpved: z.array(alias).max(50000),
});
export const forecastIntakeSubmissionSchema = z.strictObject({
  horizonEndYear: horizon,
  approvedAliases: forecastIntakeAliasesSchema,
});
export const forecastIntakeApprovalSchema = forecastIntakeSubmissionSchema.extend({
  reviewedSourceSha256: digest,
  reviewedReferenceSha256: digest,
  statement: z.literal(forecastPreparationStatement),
});
export const forecastIntakeStageSchema = forecastIntakeSubmissionSchema.extend({
  preparationApprovalId: id,
});

export const forecastIntakeReviewCommandSchema = forecastIntakeSubmissionSchema.extend(reviewer.shape);
export const forecastIntakeApprovalCommandSchema = forecastIntakeApprovalSchema.extend(reviewer.shape);
export const forecastIntakeStageCommandSchema = forecastIntakeStageSchema.extend(reviewer.shape);

const totals = {
  sourceRows: count,
  draftRows: count,
  withheldRows: count,
  issueCount: count,
};
const base = {
  reviewer,
  sourceSha256: digest,
  horizonEndYear: horizon,
};
const previewCell = z.string().max(32767).nullable();
export const forecastIntakePreviewSchema = z.strictObject({
  hasGroup: z.boolean(),
  rows: z.array(z.strictObject({group: previewCell, code: previewCell, commodity: previewCell, subcategory: previewCell, unit: previewCell, total: previewCell})).max(4),
});
export const forecastIntakeReviewSchema = z.strictObject({
  preview: forecastIntakePreviewSchema.optional(),
  ...base,
  ...totals,
  referenceSha256: digest,
  classificationLabels: z.array(z.strictObject({
    id,
    dictionary: z.enum(['forecast_commodity', 'forecast_subcommodity', 'unit', 'kpved']),
    code: z.string().min(1),
    parent: id.nullable(),
    names: z.partialRecord(z.enum(LOCALES), z.string()),
  })),
});
export const forecastIntakeApprovalReceiptSchema = z.strictObject({
  ...base,
  referenceSha256: digest,
  approvalId: id,
  approvedBy: id,
  approvedAt: z.iso.datetime(),
  replayed: z.boolean(),
});
export const forecastIntakeStageReceiptSchema = z.strictObject({
  ...base,
  ...totals,
  versionId: id,
  importedBy: id,
  preparationApprovalId: id,
  replayed: z.boolean(),
});

export type ForecastIntakeAliases = z.infer<typeof forecastIntakeAliasesSchema>;
export type ForecastIntakeReview = z.infer<typeof forecastIntakeReviewSchema>;
export type ForecastIntakeStageReceipt = z.infer<typeof forecastIntakeStageReceiptSchema>;
