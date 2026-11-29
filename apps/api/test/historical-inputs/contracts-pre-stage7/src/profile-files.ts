import { z } from 'zod';

/** Exact private-file metadata; availability and owner-specific download permission are independent. */
export const profileFileSchema = z
  .strictObject({
    fileId: z.uuid(),
    versionId: z.uuid().nullable(),
    versionNumber: z.number().int().positive().nullable(),
    originalName: z.string().nullable(),
    byteSize: z.number().int().positive().nullable(),
    mediaType: z.string().nullable(),
    contentAvailable: z.boolean(),
    uploadedAt: z.iso.datetime().nullable(),
    canDownload: z.boolean(),
  })
  .superRefine((file, ctx) => {
    if ((file.versionId === null) !== (file.versionNumber === null))
      ctx.addIssue({
        code: 'custom',
        path: ['versionId'],
        message: 'file_version_pin_mismatch',
      });
    if (file.contentAvailable && (file.versionId === null || file.versionNumber === null))
      ctx.addIssue({
        code: 'custom',
        path: ['contentAvailable'],
        message: 'file_available_without_pin',
      });
    if (file.canDownload && (!file.contentAvailable || file.versionId === null || file.versionNumber === null))
      ctx.addIssue({
        code: 'custom',
        path: ['canDownload'],
        message: 'file_invalid',
      });
  });
export type ProfileFile = z.infer<typeof profileFileSchema>;

export const profileFileHistoryQuerySchema = z.strictObject({
  offset: z.coerce.number().int().nonnegative().max(1_000_000).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export const profileFileHistoryItemSchema = z.strictObject({
  id: z.uuid(),
  revisionId: z.uuid(),
  editVersion: z.number().int().nonnegative(),
  recordedAt: z.iso.datetime(),
  file: profileFileSchema,
});
export const profileFileHistorySchema = z.strictObject({
  items: z.array(profileFileHistoryItemSchema),
  total: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
  limit: z.number().int().positive().max(100),
});
export type ProfileFileHistory = z.infer<typeof profileFileHistorySchema>;

/** A frozen revision without a captured version never falls back to a later upload. */
export const unavailableProfileFile = (fileId: string): ProfileFile => ({
  fileId,
  versionId: null,
  versionNumber: null,
  originalName: null,
  byteSize: null,
  mediaType: null,
  contentAvailable: false,
  uploadedAt: null,
  canDownload: false,
});
