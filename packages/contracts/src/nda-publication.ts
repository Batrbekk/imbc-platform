import { z } from 'zod';

const versionNumber = z.number().int().min(1).max(2_147_483_647);

export const ndaAdminScopeHeaders = {
  account: 'x-imbc-nda-account',
  organization: 'x-imbc-nda-organization',
} as const;
export const ndaAdminScopeSchema = z.strictObject({ accountId: z.uuid(), organizationId: z.uuid() });
export type NdaAdminScope = z.infer<typeof ndaAdminScopeSchema>;

export const publishNdaVersionInputSchema = z.strictObject({
  operationKey: z.uuid(),
  previousVersionNumber: versionNumber.nullable(),
  body: z.string().min(1).max(50_000).refine((text) => text.trim().length > 0 && !text.includes('\0')),
});
export type PublishNdaVersionInput = z.infer<typeof publishNdaVersionInputSchema>;

export const ndaPublicationReceiptSchema = z.strictObject({
  id: z.uuid(),
  versionNumber,
  previousVersionNumber: versionNumber.nullable(),
  publishedAt: z.iso.datetime(),
  publishedBy: z.uuid(),
});

export const ndaVersionSummarySchema = ndaPublicationReceiptSchema.extend({
  publishedBy: z.uuid().nullable(),
  /** P2-19 (ADM-10): the publisher's full name, when the account has one; optional for an older API. */
  publishedByName: z.string().max(500).nullable().optional(),
  isCurrent: z.boolean(),
});
export const ndaVersionDetailSchema = ndaVersionSummarySchema.extend({ body: z.string() });
export const ndaVersionPageSchema = z.strictObject({
  items: z.array(ndaVersionSummarySchema).max(50),
  nextBeforeVersion: versionNumber.nullable(),
});

export const ndaVersionListQuerySchema = z.strictObject({
  beforeVersion: z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(versionNumber).optional(),
});
export const ndaVersionNumberParam = ndaVersionListQuerySchema.shape.beforeVersion.unwrap();
