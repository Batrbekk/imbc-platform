import { z } from 'zod';

/** Historical receipt evidence only; these states are not part of the current file workflow. */
export const LEGACY_FILE_SCAN_STATES = ['pending', 'passed', 'rejected'] as const;
export type LegacyFileScanState = (typeof LEGACY_FILE_SCAN_STATES)[number];
export const LEGACY_FILE_REJECTION_REASONS = ['malware', 'encrypted', 'scan_limits', 'unverifiable'] as const;
export type LegacyFileRejectionReason = (typeof LEGACY_FILE_REJECTION_REASONS)[number];

/** Exact version-1 ProfileFile decoder. Preserve its original validation, including nullable pins. */
export const legacyProfileFileSchema = z
  .strictObject({
    fileId: z.uuid(),
    versionId: z.uuid().nullable(),
    versionNumber: z.number().int().positive().nullable(),
    originalName: z.string().nullable(),
    byteSize: z.number().int().positive().nullable(),
    mediaType: z.string().nullable(),
    scanState: z.enum(LEGACY_FILE_SCAN_STATES).nullable(),
    rejectionReason: z.enum(LEGACY_FILE_REJECTION_REASONS).nullable(),
    uploadedAt: z.iso.datetime().nullable(),
    canDownload: z.boolean(),
  })
  .superRefine((file, ctx) => {
    if (file.canDownload && (file.versionId === null || file.scanState !== 'passed'))
      ctx.addIssue({
        code: 'custom',
        path: ['canDownload'],
        message: 'file_invalid',
      });
  });
export type LegacyProfileFile = z.infer<typeof legacyProfileFileSchema>;
