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
/**
 * FC-10, решение IMBC 01.12.2026: справочники книги — из неё самой. Категории (Commodity_name, только
 * английский), единицы «как в книге», коды КПВЭД и ТНВЭД заводятся автоматически; ответ — согласованные
 * соответствия для проверки, подтверждения и загрузки той же книги.
 */
export const forecastBookReferencesCommandSchema = z.strictObject({ horizonEndYear: horizon, ...reviewer.shape });
/** SME-06: only the approved workbook can supply the horizon for the specialist's single-file upload. */
export const expertForecastBookReferencesCommandSchema = forecastBookReferencesCommandSchema.partial({ horizonEndYear: true });
export const forecastBookReferencesSchema = z.strictObject({
  reviewer,
  sourceSha256: digest,
  horizonEndYear: horizon,
  approvedAliases: forecastIntakeAliasesSchema,
  /** New dictionary values this step created; existing ones are reused. */
  created: z.strictObject({ commodities: count, units: count, kpved: count, tnVed: count }),
  /** Book values whose dictionary entry IMBC retired: their rows stay withheld for a decision. */
  retired: count,
});
export type ForecastBookReferences = z.infer<typeof forecastBookReferencesSchema>;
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
  /** The 2026-12-01 single-sheet book (with FPAL_code), not the legacy consolidated A:J sheet. */
  book: z.boolean().optional(),
  rows: z.array(z.strictObject({group: previewCell, code: previewCell, commodity: previewCell, subcategory: previewCell, unit: previewCell, total: previewCell})).max(4),
});
/** FC-05: possible operator, project or brand names; a hint for the specialist, never a blocker. */
export const forecastSensitiveTermsSchema = z.strictObject({
  rows: count,
  terms: z.array(z.strictObject({ term: z.string().min(1).max(500), rows: count })).max(200),
  sample: z.array(z.strictObject({
    rowNumber: z.number().int().min(2).max(1048576),
    field: z.enum(['description', 'subcommodity']),
    term: z.string().min(1).max(500),
  })).max(200),
});
export const forecastIntakeReviewSchema = z.strictObject({
  preview: forecastIntakePreviewSchema.optional(),
  sensitiveTerms: forecastSensitiveTermsSchema.optional(),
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
