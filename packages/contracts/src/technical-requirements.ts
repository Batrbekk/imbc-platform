import { z } from 'zod';

export const technicalRequirementsIdSchema = z.uuid().toLowerCase();
export const technicalRequirementsKindSchema = z.enum(['str', 'ktre']);
export type TechnicalRequirementsKind = z.infer<typeof technicalRequirementsKindSchema>;
export const preparedTechnicalRequirementsStatement = 'imbc_technical_requirements_prepared_pdf_v1';
const label = z
  .string()
  .trim()
  .min(1)
  .max(240)
  .regex(/^[^\p{Cc}]+$/u);
const timestamp = z.iso.datetime({ offset: true });
const reviewer = {
  expectedAccountId: technicalRequirementsIdSchema,
  expectedOrganizationId: technicalRequirementsIdSchema,
};
export const technicalRequirementsReviewerSchema = z.strictObject(reviewer);
const approved = {
  ...reviewer,
  statement: z.literal(preparedTechnicalRequirementsStatement),
};
export const technicalRequirementsCreateInputSchema = z.strictObject({
  ...reviewer,
  commodityGroupId: technicalRequirementsIdSchema,
  productLabel: label,
});
export const technicalRequirementsRenameInputSchema = z.strictObject({
  ...reviewer,
  expectedProductLabel: label,
  productLabel: label,
});
export const technicalRequirementsRetireInputSchema = z.strictObject({
  ...reviewer,
  expectedProductLabel: label,
  expectedStrFileId: technicalRequirementsIdSchema.nullable(),
  expectedKtreFileId: technicalRequirementsIdSchema.nullable(),
});
export const technicalRequirementsUploadFormSchema = z.strictObject({
  ...approved,
  expectedCurrentFileId: z.union([technicalRequirementsIdSchema, z.literal('none').transform(() => null)]),
});
export const technicalRequirementsReferenceInputSchema = z.strictObject({
  ...approved,
  expectedCurrentFileId: technicalRequirementsIdSchema.nullable(),
  fileObjectId: technicalRequirementsIdSchema,
  fileVersionId: technicalRequirementsIdSchema,
});
export const technicalRequirementsRemoveInputSchema = z.strictObject({
  ...reviewer,
  expectedCurrentFileId: technicalRequirementsIdSchema,
});
export const technicalRequirementsAdminPageQuerySchema = z.strictObject({
  ...reviewer,
  after: technicalRequirementsIdSchema.optional(),
  size: z
    .string()
    .regex(/^[1-9][0-9]{0,2}$/)
    .transform(Number)
    .pipe(z.number().int().max(100))
    .optional(),
});
export type TechnicalRequirementsAdminPageQuery = z.infer<typeof technicalRequirementsAdminPageQuerySchema>;
export const technicalRequirementsFileSchema = z.strictObject({
  id: technicalRequirementsIdSchema,
  kind: technicalRequirementsKindSchema,
  uploadedAt: timestamp,
  removedAt: timestamp.nullable(),
});
export const technicalRequirementsProductSchema = z.strictObject({
  id: technicalRequirementsIdSchema,
  commodityGroupId: technicalRequirementsIdSchema,
  productLabel: label,
  createdAt: timestamp,
  retiredAt: timestamp.nullable(),
  files: z.array(technicalRequirementsFileSchema).max(2),
});
const cursor = technicalRequirementsIdSchema.nullable();
export const technicalRequirementsProductPageSchema = z.strictObject({
  mode: z.literal('products'),
  items: z.array(technicalRequirementsProductSchema).max(100),
  nextAfter: cursor,
});
export const technicalRequirementsProductDetailSchema = z.strictObject({
  mode: z.literal('product'),
  product: technicalRequirementsProductSchema,
  history: z.array(technicalRequirementsFileSchema).max(100),
  nextAfter: cursor,
});
export const technicalRequirementsAdminListSchema = technicalRequirementsProductPageSchema.extend({
  reviewer: technicalRequirementsReviewerSchema,
});
export const technicalRequirementsAdminDetailSchema = technicalRequirementsProductDetailSchema.extend({
  reviewer: technicalRequirementsReviewerSchema,
});
export const technicalRequirementsFileReceiptSchema = z.strictObject({
  productId: technicalRequirementsIdSchema,
  kind: technicalRequirementsKindSchema,
  file: technicalRequirementsFileSchema.nullable(),
});
export type TechnicalRequirementsAdminList = z.infer<typeof technicalRequirementsAdminListSchema>;
export type TechnicalRequirementsAdminDetail = z.infer<typeof technicalRequirementsAdminDetailSchema>;
export type TechnicalRequirementsFileReceipt = z.infer<typeof technicalRequirementsFileReceiptSchema>;
