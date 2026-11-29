import { z } from 'zod';
import { legacyProfileFileSchema } from './legacy-file-contracts.js';

/** Version-1 receipt decoder only. Keep the original record and metadata validation frozen. */
const uuid = z.uuid();
const day = z.iso.date().refine((value) => Number(value.slice(0, 4)) > 0, { message: 'date_year' });
const timestamp = z.iso.datetime({ precision: 6 });
const comment = z
  .string()
  .max(10_000)
  .refine((value) => !/[\u0000\uD800-\uDFFF]/u.test(value), {
    message: 'text_format',
  })
  .nullable();

export const legacySiteSurveyRecordReadSchema = z
  .strictObject({
    id: uuid,
    profileId: uuid,
    organizationId: uuid,
    visitStartedOn: day.nullable(),
    visitEndedOn: day.nullable(),
    result: z.enum(['yes', 'no']),
    reportFileId: uuid.nullable(),
    reportFileVersionId: uuid.nullable(),
    reportFileVersionNumber: z.number().int().positive().nullable(),
    expiresOn: day.nullable(),
    comment,
    source: z.enum(['migration', 'expert']),
    recordedBy: uuid.nullable(),
    recordedAt: timestamp,
    updatedAt: timestamp,
    needsReconciliation: z.boolean(),
  })
  .superRefine((row, ctx) => {
    if (row.visitStartedOn === null && !row.needsReconciliation)
      ctx.addIssue({
        code: 'custom',
        message: 'unknown_visit_requires_reconciliation',
      });
    if (row.visitStartedOn !== null && row.visitEndedOn !== null && row.visitStartedOn > row.visitEndedOn)
      ctx.addIssue({ code: 'custom', message: 'visit_date_order' });
    const hasVersion = row.reportFileVersionId !== null;
    if (
      hasVersion !== (row.reportFileVersionNumber !== null) ||
      (hasVersion && row.reportFileId === null) ||
      (!hasVersion && row.reportFileId !== null && !row.needsReconciliation)
    )
      ctx.addIssue({ code: 'custom', message: 'report_version_pin_mismatch' });
  });

export const legacySiteSurveyRecordViewSchema = legacySiteSurveyRecordReadSchema
  .safeExtend({
    report: legacyProfileFileSchema.nullable(),
    recordedByName: z.string().nullable(),
  })
  .superRefine((row, ctx) => {
    if (
      row.reportFileId === null
        ? row.report !== null
        : row.report === null ||
          row.report.fileId !== row.reportFileId ||
          row.report.versionId !== row.reportFileVersionId ||
          row.report.versionNumber !== row.reportFileVersionNumber
    )
      ctx.addIssue({
        code: 'custom',
        path: ['report'],
        message: 'report_metadata_pin_mismatch',
      });
  });
export type LegacySiteSurveyRecordView = z.infer<typeof legacySiteSurveyRecordViewSchema>;
