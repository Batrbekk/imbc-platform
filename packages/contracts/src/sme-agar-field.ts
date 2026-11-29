import { z } from 'zod';
import { AGAR_PROGRAM_STATUSES } from './catalog.js';
import { agarCdpTimestampSchema } from './agar-cdp.js';
import { profileFileSchema } from './profile-files.js';
const id = z.uuid(),
  status = z.enum(AGAR_PROGRAM_STATUSES);
const plan = z
  .string()
  .trim()
  .min(1)
  .max(10000)
  .refine((v) => !/[\u0000\uD800-\uDFFF]/u.test(v));
export const smeAgarDecisionInputSchema = z
  .strictObject({
    expectedRevision: z.string().regex(/^(0|[1-9]\d{0,18})$/),
    expectedUpdatedAt: agarCdpTimestampSchema,
    productLineId: id,
    documentId: id,
    status,
    plan,
    reportFileId: id.nullable(),
  })
  .superRefine((b, x) => {
    if (b.status === 'recommendations_issued' && !b.reportFileId)
      x.addIssue({ code: 'custom', path: ['reportFileId'], message: 'recommendation_requires_pdf' });
  });
export const smeAgarFieldSchema = z.strictObject({
  profileId: id,
  recordId: id,
  expectedUpdatedAt: agarCdpTimestampSchema,
  product: z.strictObject({
    id,
    productLineId: id,
    nameRu: z.string().nullable(),
    nameEn: z.string().nullable(),
    tnVed: z.string().nullable(),
    kpved: z.array(z.string()),
    site: z.string().nullable(),
    current: z.boolean(),
  }),
  str: z.strictObject({ productId: id, documentId: id, label: z.string().min(1) }).nullable(),
  decision: z
    .strictObject({
      status,
      plan,
      at: agarCdpTimestampSchema,
      report: profileFileSchema.nullable(),
      programYear: z.number().int().min(2000).max(9999).nullable(),
    })
    .nullable(),
});
export type SmeAgarField = z.infer<typeof smeAgarFieldSchema>;
export type SmeAgarDecisionInput = z.infer<typeof smeAgarDecisionInputSchema>;
