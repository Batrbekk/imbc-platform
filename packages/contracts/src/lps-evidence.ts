import { z } from 'zod';
import { LPS_STAFF_ROLES, lpsUuidSchema } from './lps-fields.js';

const uuid = lpsUuidSchema;
const decision = z
  .string()
  .trim()
  .min(1)
  .max(10_000)
  .refine((value) => !value.includes('\0'), { message: 'invalid_text' });
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const approvedOutcome = z.enum(['imported', 'flagged']);
const nullableText = z.string().nullable();
const cell = z.strictObject({
  address: z.string(),
  type: z.string(),
  value: nullableText,
  numericLexical: nullableText,
  numberFormat: z.string(),
  formula: nullableText,
  comment: nullableText,
  hyperlink: nullableText,
});
const originalLpsRow = z.strictObject({
  sheet: z.string(),
  row: z.number().int().min(2),
  cells: z.array(cell),
  flags: z.array(z.string()),
  bin: z.null(),
});

export const lpsEvidenceQuerySchema = z.strictObject({
  offset: z.coerce.number().int().min(0).max(2_147_483_647).default(0),
  limit: z.coerce.number().int().min(1).max(50).default(10),
});
export const lpsSourceResolutionWriteSchema = z.strictObject({
  expectedAccountId: uuid,
  expectedOrganizationId: uuid,
  expectedRole: z.enum(LPS_STAFF_ROLES),
  operationKey: uuid,
  supersedesId: uuid.nullable(),
  decision,
});
export const lpsSourceResolutionSchema = z.strictObject({
  id: uuid,
  revision: z.number().int().positive(),
  supersedesId: uuid.nullable(),
  decision,
  recordedBy: uuid,
  recordedAt: z.iso.datetime(),
});
const page = {
  entryId: uuid,
  total: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
};
export const lpsEvidencePageSchema = z.strictObject({
  ...page,
  items: z.array(
    z.strictObject({
      rowId: uuid,
      batchId: uuid,
      sourceFilename: z.string(),
      sourceSha256: sha256,
      rawSha256: sha256,
      raw: originalLpsRow,
      acceptedPlan: z.strictObject({
        id: uuid,
        outcome: approvedOutcome,
        reason: nullableText,
        evidenceCells: z.array(z.string()),
      }),
      currentResolution: lpsSourceResolutionSchema.nullable(),
    }),
  ),
});
export const lpsSourceResolutionPageSchema = z.strictObject({
  ...page,
  rowId: uuid,
  items: z.array(lpsSourceResolutionSchema),
});
export type LpsEvidenceQuery = z.infer<typeof lpsEvidenceQuerySchema>;
export type LpsSourceResolution = z.infer<typeof lpsSourceResolutionSchema>;
export type LpsSourceResolutionWrite = z.infer<typeof lpsSourceResolutionWriteSchema>;
