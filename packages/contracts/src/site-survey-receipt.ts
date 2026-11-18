import { z } from 'zod';
import { legacySiteSurveyRecordViewSchema } from './legacy-site-survey-receipt.js';
import { siteSurveyRecordViewSchema, type SiteSurveyRecordView } from './site-survey.js';

export const SITE_SURVEY_RECEIPT_CONTRACT_VERSIONS = [1, 2] as const;
export const versionedSiteSurveyReceiptSchema = z.discriminatedUnion('version', [
  z.strictObject({
    version: z.literal(1),
    original: legacySiteSurveyRecordViewSchema,
  }),
  z.strictObject({
    version: z.literal(2),
    original: siteSurveyRecordViewSchema,
  }),
]);
export type VersionedSiteSurveyReceipt = z.infer<typeof versionedSiteSurveyReceiptSchema>;

/** Parse the immutable original, never strip legacy fields or infer its version from its contents. */
export function parseVersionedSiteSurveyReceipt(version: unknown, input: unknown): VersionedSiteSurveyReceipt {
  return versionedSiteSurveyReceiptSchema.parse({ version, original: input });
}

export const siteSurveyReceiptCapabilitiesSchema = z
  .strictObject({
    fileId: z.uuid(),
    versionId: z.uuid(),
    versionNumber: z.number().int().positive(),
    contentAvailable: z.boolean(),
    canDownload: z.boolean(),
  })
  .refine((value) => !value.canDownload || value.contentAvailable, {
    message: 'file_invalid',
  });
export type SiteSurveyReceiptCapabilities = z.infer<typeof siteSurveyReceiptCapabilitiesSchema>;

/**
 * The caller verifies the original receipt against its immutable audit/record before supplying fresh,
 * owner-scoped capabilities. No capability response may replace an original file or captured version.
 */
export function projectVersionedSiteSurveyReceipt(
  parsed: VersionedSiteSurveyReceipt,
  fresh: SiteSurveyReceiptCapabilities | null,
): SiteSurveyRecordView {
  const receipt = versionedSiteSurveyReceiptSchema.parse(parsed);
  const capabilities = siteSurveyReceiptCapabilitiesSchema.nullable().parse(fresh);
  const original = receipt.original;
  if (
    capabilities &&
    (!original.report ||
      original.report.fileId !== capabilities.fileId ||
      original.report.versionId !== capabilities.versionId ||
      original.report.versionNumber !== capabilities.versionNumber)
  )
    throw new z.ZodError([
      {
        code: 'custom',
        path: ['report'],
        message: 'report_metadata_pin_mismatch',
      },
    ]);

  // Explicit projection keeps original metadata intact and intentionally omits only legacy scan evidence.
  const report =
    original.report === null
      ? null
      : {
          fileId: original.report.fileId,
          versionId: original.report.versionId,
          versionNumber: original.report.versionNumber,
          originalName: original.report.originalName,
          byteSize: original.report.byteSize,
          mediaType: original.report.mediaType,
          uploadedAt: original.report.uploadedAt,
          contentAvailable: capabilities?.contentAvailable ?? false,
          canDownload: capabilities?.canDownload ?? false,
        };
  return siteSurveyRecordViewSchema.parse({ ...original, report });
}
