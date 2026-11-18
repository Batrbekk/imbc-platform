import { z } from 'zod';

export const forecastResolutionStatement = 'imbc_forecast_resolution_reviewed_v1';
export const forecastPublicationStatement = 'imbc_forecast_edition_reviewed_v1';

const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const lastWorkbookRow = 1_048_576;
const cursor = z.number().int().min(1).max(lastWorkbookRow);
const sourceRow = cursor.min(2);
const content = z.string().trim().min(1).max(32767);
const count = z.number().int().nonnegative();
const decisionKind = z.enum(['withhold', 'correct', 'accept_negative']);

export const forecastVersionIdSchema = z.uuid().toLowerCase();

export const forecastCanonicalResolutionLineSchema = z.strictObject({
  sourceId: content.nullable(),
  kpvedCode: content.nullable(),
  kpvedName: content.nullable(),
  kpvedEntryId: z.uuid().nullable(),
  tnVedCode: z
    .string()
    .trim()
    .regex(/^[0-9]{1,10}$/),
  commodityId: z.uuid(),
  subcommodityId: z.uuid(),
  description: content,
  unitId: z.uuid(),
  totalQuantity: z
    .string()
    .trim()
    .max(1000)
    .regex(/^[+-]?(?:[0-9]+(?:[.][0-9]*)?|[.][0-9]+)(?:[eE][+-]?[0-9]+)?$/),
});

const decisionScope = {
  rowNumber: sourceRow,
  operationKey: z.uuid(),
  reason: z.string().trim().min(1).max(1000),
  statement: z.literal(forecastResolutionStatement),
};
const withhold = z.strictObject({ ...decisionScope, kind: z.literal('withhold') });
const correct = z.strictObject({
  ...decisionScope,
  kind: z.literal('correct'),
  line: forecastCanonicalResolutionLineSchema,
});
const acceptNegative = correct.extend({ kind: z.literal('accept_negative') });

export const forecastRowDecisionSchema = z.discriminatedUnion('kind', [withhold, correct, acceptNegative]);
export const forecastPublishEditionSchema = z.strictObject({
  operationKey: z.uuid(),
  expectedCurrentVersionId: z.uuid().nullable(),
  reviewedScopeSha256: sha256,
  statement: z.literal(forecastPublicationStatement),
});

const reviewer = {
  expectedAccountId: z.uuid().toLowerCase(),
  expectedOrganizationId: z.uuid().toLowerCase(),
};
export const forecastAdminReviewerSchema = z.strictObject(reviewer);
export const forecastAdminDecisionInputSchema = z.discriminatedUnion('kind', [
  withhold.extend(reviewer),
  correct.extend(reviewer),
  acceptNegative.extend(reviewer),
]);
export const forecastAdminPublishInputSchema = forecastPublishEditionSchema.extend(reviewer);
export type ForecastAdminDecisionInput = z.infer<typeof forecastAdminDecisionInputSchema>;
export type ForecastAdminPublishInput = z.infer<typeof forecastAdminPublishInputSchema>;

const pageSize = z.number().int().min(1).max(100);
const pageKind = z.enum(['eligible', 'issues']);
export const forecastReviewPageSchema = z.strictObject({
  kind: pageKind,
  afterRow: cursor.default(1),
  size: pageSize.default(50),
});
const digits = z
  .string()
  .regex(/^[1-9][0-9]{0,6}$/)
  .transform(Number);
export const forecastAdminReviewQuerySchema = z
  .strictObject({
    kind: pageKind,
    afterRow: digits.pipe(cursor).optional(),
    size: digits.pipe(pageSize).optional(),
  })
  .transform((value) => forecastReviewPageSchema.parse(value));

const editionScope = {
  versionId: forecastVersionIdSchema,
  scopeSha256: sha256,
  horizonEndYear: z.number().int().min(1000).max(9999),
  sourceRows: count,
  eligibleRows: count,
  correctedRows: count,
  withheldRows: count,
  unresolvedRows: count,
  excludedRows: count,
};
const label = z.strictObject({
  dictionary: z.enum(['forecast_commodity', 'forecast_subcommodity', 'unit', 'kpved']),
  code: z.string(),
  parent: z.uuid().nullable(),
  names: z.partialRecord(z.enum(['kk', 'ru', 'en']), z.string()),
});
export const forecastEditionPreviewSchema = z.strictObject({
  ...editionScope,
  expectedCurrentVersionId: z.uuid().nullable(),
  classificationLabels: z.record(z.uuid(), label),
});
export const forecastAdminPreviewSchema = forecastEditionPreviewSchema.extend({
  reviewer: forecastAdminReviewerSchema,
});
export const forecastEditionPublicationReceiptSchema = z.strictObject({
  ...editionScope,
  previousVersionId: z.uuid().nullable(),
  publishedBy: z.uuid(),
  publishedAt: z.iso.datetime({ offset: true }),
  replayed: z.boolean(),
});
export const forecastRowDecisionReceiptSchema = z.strictObject({
  decisionId: z.uuid(),
  versionId: forecastVersionIdSchema,
  rowNumber: sourceRow,
  kind: decisionKind,
  decidedBy: z.uuid(),
  decidedAt: z.iso.datetime({ offset: true }),
  replayed: z.boolean(),
});
export const forecastEligibleReviewLineSchema = forecastCanonicalResolutionLineSchema.extend({
  rowNumber: sourceRow,
  // PostgreSQL expands an exponent when it prints numeric. Keep the result exact.
  totalQuantity: z
    .string()
    .max(4000)
    .regex(/^-?[0-9]+(?:[.][0-9]+)?$/),
});
export const forecastSourceIssueFieldSchema = z.enum([
  'source_id',
  'kpved_code',
  'kpved_name',
  'tn_ved_code',
  'commodity',
  'subcommodity',
  'description',
  'unit',
  'total_quantity',
]);
export const forecastSourceIssueProblemSchema = z.enum([
  'required',
  'invalid_text',
  'invalid_code',
  'invalid_quantity',
  'negative_quantity',
  'unmapped_alias',
  'ambiguous_alias',
]);
export const forecastAdminIssueCellSchema = z.strictObject({
  kind: z.enum(['text', 'number', 'date', 'error', 'unsupported']),
  value: z.string().max(32767).nullable(),
});
const issue = z.strictObject({
  field: forecastSourceIssueFieldSchema,
  problem: forecastSourceIssueProblemSchema,
  sourceCell: forecastAdminIssueCellSchema.nullable(),
  resolvedAt: z.iso.datetime({ offset: true }).nullable(),
});
const reviewScope = {
  versionId: forecastVersionIdSchema,
  reviewer: forecastAdminReviewerSchema,
  nextAfterRow: sourceRow.nullable(),
};
export const forecastAdminReviewRowsSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    ...reviewScope,
    kind: z.literal('eligible'),
    rows: z.array(forecastEligibleReviewLineSchema.omit({ sourceId: true })).max(100),
  }),
  z.strictObject({
    ...reviewScope,
    kind: z.literal('issues'),
    rows: z
      .array(
        z.strictObject({
          rowNumber: sourceRow,
          decision: decisionKind.nullable(),
          issues: z.array(issue),
          negativeAcceptanceLine: forecastCanonicalResolutionLineSchema.nullable(),
        }),
      )
      .max(100),
  }),
]);
export type ForecastAdminPreview = z.infer<typeof forecastAdminPreviewSchema>;
export type ForecastAdminReviewRows = z.infer<typeof forecastAdminReviewRowsSchema>;
export type ForecastEditionPublicationReceipt = z.infer<typeof forecastEditionPublicationReceiptSchema>;
export type ForecastRowDecisionReceipt = z.infer<typeof forecastRowDecisionReceiptSchema>;
