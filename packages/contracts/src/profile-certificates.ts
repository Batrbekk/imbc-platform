import { z } from 'zod';
import { DOCUMENT_STATUSES } from './enums.js';
import { draftTextSchema } from './profile-fields.js';
import { profileFileSchema } from './profile-files.js';
import { sectionReadSchema, sectionSaveInputSchema } from './profile-sections.js';

export const COMPANY_ISO_CODES = ['ISO 9001', 'ISO 14001', 'ISO 45001'] as const;
export const CERTIFICATE_GROUPS = ['company', 'product', 'other'] as const;
const uuid = z.uuid().transform((value) => value.toLowerCase());
export const profileCertificateWriteSchema = z
  .strictObject({
    identityId: uuid,
    group: z.enum(CERTIFICATE_GROUPS).nullable(),
    certificateTypeId: uuid.nullable(),
    customTypeName: draftTextSchema,
    notHeld: z.boolean(),
    number: draftTextSchema,
    issuingBody: draftTextSchema,
    issuedOn: z.iso.date().nullable(),
    expiresOn: z.iso.date().nullable(),
    fileId: uuid.nullable(),
  })
  .superRefine((row, ctx) => {
    if (row.issuedOn !== null && row.expiresOn !== null && row.expiresOn < row.issuedOn)
      ctx.addIssue({ code: 'custom', path: ['expiresOn'], message: 'date_range_invalid' });
    if (
      row.notHeld &&
      [row.number, row.issuingBody, row.issuedOn, row.expiresOn, row.fileId].some((value) => value !== null)
    )
      ctx.addIssue({ code: 'custom', path: ['notHeld'], message: 'absence_fields_not_empty' });
  });
export type ProfileCertificateWrite = z.infer<typeof profileCertificateWriteSchema>;
export const certificatesWriteSchema = z
   .strictObject({
    certificates: z.array(profileCertificateWriteSchema),
    // MAN-23/33: optional write-only commands for links owned by the products revision.
    productLinkEdits: z.strictObject({
      revisionId: uuid, editVersion: z.number().int().nonnegative(),
      changes: z.array(z.strictObject({ certificateId: uuid, productIds: z.array(uuid) })).min(1),
    }).optional(),
  })
  .superRefine(({ certificates, productLinkEdits }, ctx) => {
    if (productLinkEdits) {
      const seen = new Set<string>();
      productLinkEdits.changes.forEach(({ certificateId, productIds }, i) => {
        if (seen.has(certificateId) || productIds.length !== new Set(productIds).size)
          ctx.addIssue({code: 'custom', path: ['productLinkEdits','changes',i], message: 'duplicate_reference'});
        seen.add(certificateId);
      });
    }
    const ids = new Set<string>();
    certificates.forEach((row, index) => {
      if (ids.has(row.identityId))
        ctx.addIssue({ code: 'custom', path: ['certificates', index, 'identityId'], message: 'duplicate_certificate' });
      ids.add(row.identityId);
    });
  });
export type CertificatesWrite = z.infer<typeof certificatesWriteSchema>;
export const profileCertificateTypeSchema = z.strictObject({
  id: z.uuid(),
  code: z.string(),
  names: z.strictObject({ kk: z.string().nullable(), ru: z.string().nullable(), en: z.string().nullable() }),
  customNameAllowed: z.boolean(),
});
export type ProfileCertificateType = z.infer<typeof profileCertificateTypeSchema>;
const certificateProductChoicesSchema = z.strictObject({
  revisionId: z.uuid(), editVersion: z.number().int().nonnegative(),
  items: z.array(z.strictObject({ identityId:z.uuid(), nameRu:z.string().nullable(), nameEn:z.string().nullable() })),
});
const certificateProductLinksSchema=z.array(z.strictObject({
  certificateIdentityId:z.uuid(),productIdentityId:z.uuid(),nameRu:z.string().nullable(),nameEn:z.string().nullable(),
}));
export const certificatesReadSchema = z.strictObject({
  editable: certificatesWriteSchema,
  certificates: z.array(
    z.strictObject({
      identityId: z.uuid(),
      certificateType: profileCertificateTypeSchema.nullable(),
      status: z.enum(DOCUMENT_STATUSES).nullable(),
      file: profileFileSchema.nullable(),
    }),
  ),
  productLinks:certificateProductLinksSchema.optional(),
  requiredTypes: z.array(profileCertificateTypeSchema),
  requirementSource: z.enum(['current', 'submission']),
});
export type CertificatesRead = z.infer<typeof certificatesReadSchema>;
export const certificateEditorChoicesSchema = certificatesReadSchema.pick({ requiredTypes: true, productLinks: true }).extend({ productChoices: certificateProductChoicesSchema.optional() });
export type CertificateEditorChoices = z.infer<typeof certificateEditorChoicesSchema>;
export const ownCertificatesSchema = sectionReadSchema(certificatesReadSchema);
export const saveCertificatesSchema = sectionSaveInputSchema(certificatesWriteSchema);
