import { z } from 'zod';
import { legalFormFieldSchema } from './legal-form.js';
import { companyPageSchema } from './company.js';
import { mainInformationReadSchema } from './profile-main.js';
import { profileContactSchema } from './profile-contacts.js';
import { citizenShareSchema, personnelCountSchema } from './profile-personnel.js';
import { productsReadSchema, productReferenceSchema } from './profile-products.js';
import { productionEquipmentWriteSchema, productionPhotoDetailSchema } from './profile-production.js';
import { profileCertificateTypeSchema } from './profile-certificates.js';
import { profileDocumentTypeSchema } from './profile-documents.js';
import { profileFileSchema } from './profile-files.js';
import { SECTION_KINDS } from './profile-sections.js';

/** Business-only public schema: editor options, account identities and source diagnostics have no slot. */
const { uploadedAt: _uploadTime, ...publicFileFields } = profileFileSchema.shape;
export const catalogPublicFileSchema = z.strictObject(publicFileFields).superRefine((file,ctx)=>{
  const validated=profileFileSchema.safeParse({...file,uploadedAt:null});
  if(!validated.success)for(const issue of validated.error.issues)ctx.addIssue({code:'custom',path:issue.path,message:issue.message});
});
export const catalogMainSchema = z.strictObject({
  description: z.string().nullable().optional(), logo: catalogPublicFileSchema.nullable().optional(),
  legalInformation: mainInformationReadSchema.shape.legalInformation,
  website: z.string().nullable(), companyPhone: z.string().nullable(), contactEmail: z.string().nullable(),
  registry: mainInformationReadSchema.shape.registry,
  regions: mainInformationReadSchema.shape.selectedRegions,
  sites: z.array(z.strictObject({ identityId: z.uuid(), address: z.string().nullable(), city: z.string().nullable(),
    regionId: z.uuid().nullable(), regionCode: z.string().nullable() })),
});
export const catalogContactSchema=profileContactSchema.omit({isFocalPoint:true}).extend({role:productReferenceSchema.nullable()});
export const catalogContactsSchema = z.strictObject({ contacts: z.array(catalogContactSchema) });
export const catalogPersonnelSchema = z.strictObject({
  managersCount: personnelCountSchema, engineersCount: personnelCountSchema, productionWorkersCount: personnelCountSchema,
  nonresidentCount: personnelCountSchema, citizenCount: personnelCountSchema.optional(), citizenSharePct: citizenShareSchema.optional(), totalHeadcount: z.number().int().nonnegative().nullable(),
  organisationCharts: z.array(catalogPublicFileSchema), cvs: z.array(catalogPublicFileSchema),
});
export const catalogProductsSchema = z.strictObject({
  lines: productsReadSchema.shape.lines, selectedReferences: productsReadSchema.shape.selectedReferences,
  extract: catalogPublicFileSchema.nullable(),
});
export const catalogProductionSchema = z.strictObject({
  areaSqm: z.string().nullable(), workshopCount: z.number().int().nonnegative().nullable(), utilisationPercent: z.string().nullable(),
  processes: z.array(productReferenceSchema), photos: z.array(catalogPublicFileSchema), photoDetails:z.array(productionPhotoDetailSchema).optional(),
  equipment: z.array(productionEquipmentWriteSchema.omit({ photoId: true }).extend({
    type: productReferenceSchema.nullable(), photo: catalogPublicFileSchema.nullable(),
  })),
});
export const catalogCertificateSchema = z.strictObject({
  identityId: z.uuid(), group: z.enum(['company','product','other']).nullable(), certificateType: profileCertificateTypeSchema.nullable(),
  customTypeName: z.string().nullable(), notHeld: z.boolean(), number: z.string().nullable(), issuingBody: z.string().nullable(),
  issuedOn: z.iso.date().nullable(), expiresOn: z.iso.date().nullable(), verified: z.boolean(),
  validity: z.enum(['valid','expired','absence','unverified']), file: catalogPublicFileSchema.nullable(),
});
export const catalogCertificatesSchema = z.strictObject({ certificates: z.array(catalogCertificateSchema) });
export const catalogDocumentsSchema = z.strictObject({ documents: z.array(z.strictObject({
  identityId: z.uuid(), documentType: profileDocumentTypeSchema.nullable(), customName: z.string().nullable(),
  verified: z.boolean(), file: catalogPublicFileSchema.nullable(),
})) });
export const catalogVerifiedSectionsSchema = z.strictObject({
  main_information: catalogMainSchema, contacts: catalogContactsSchema, personnel: catalogPersonnelSchema,
  products: catalogProductsSchema, production: catalogProductionSchema, certificates: catalogCertificatesSchema, documents: catalogDocumentsSchema,
});
export type CatalogVerifiedSections = z.infer<typeof catalogVerifiedSectionsSchema>;
export const catalogPublicCompanySchema = companyPageSchema.extend({
  contractVersion: z.literal(2), view: z.literal('public'), legalName: z.string().nullable(), suppliedNameEn: z.string().nullable(),
  /** Delta v1.4: код короткой формы собственности и её запись по-русски (ТОО, АО) — для pull API. Имена — без формы. */
  legalForm: legalFormFieldSchema, legalFormShort: z.string().nullable().optional(),
  profileRegisteredAt: z.iso.datetime(), regions: z.array(z.string()), verifiedSections: catalogVerifiedSectionsSchema,
}).strict();
export const catalogObserverCompanySchema = catalogPublicCompanySchema.omit({ focalPoint: true, tier3Products: true }).strict();
export type CatalogPublicCompany = z.infer<typeof catalogPublicCompanySchema>;
const provenance = { revisionId: z.uuid().nullable(), basis: z.enum(['working','pending','candidate','verified','missing']), state: z.enum(['working','submitted','verified','rejected','superseded']).nullable() };
export const catalogSelectedSectionSchema = z.discriminatedUnion('kind', [
  z.strictObject({kind:z.literal('main_information'),...provenance,data:catalogMainSchema.nullable()}),
  z.strictObject({kind:z.literal('contacts'),...provenance,data:z.strictObject({contacts:z.array(profileContactSchema)}).nullable()}),
  z.strictObject({kind:z.literal('personnel'),...provenance,data:catalogPersonnelSchema.nullable()}),
  z.strictObject({kind:z.literal('products'),...provenance,data:catalogProductsSchema.nullable()}),
  z.strictObject({kind:z.literal('production'),...provenance,data:catalogProductionSchema.nullable()}),
  z.strictObject({kind:z.literal('certificates'),...provenance,data:catalogCertificatesSchema.nullable()}),
  z.strictObject({kind:z.literal('documents'),...provenance,data:catalogDocumentsSchema.nullable()}),
]);
export const catalogInternalCompanySchema = z.strictObject({contractVersion:z.literal(2),
  view: z.literal('internal'), profileId: z.uuid(), organizationId: z.uuid(), bin: z.string(), profileStatus: z.string(),
  profileRegisteredAt: z.iso.datetime(), verifiedAt: z.iso.datetime().nullable(),
  nameRu: z.string().optional(), nameEn: z.string().optional(), legalForm: legalFormFieldSchema,
  selectedSections: z.array(catalogSelectedSectionSchema).length(SECTION_KINDS.length).superRefine((sections,ctx)=>{if(new Set(sections.map(s=>s.kind)).size!==SECTION_KINDS.length)ctx.addIssue({code:'custom',message:'Exactly one selected section of every kind is required'});for(const [i,s]of sections.entries()){if((s.basis==='missing')!==(s.revisionId===null&&s.state===null&&s.data===null))ctx.addIssue({code:'custom',path:[i],message:'Missing provenance must preserve absence'});if(s.basis!=='missing'&&(s.revisionId===null||s.state===null||s.data===null))ctx.addIssue({code:'custom',path:[i],message:'Selected provenance requires actual revision facts'});if(s.basis==='verified'&&s.state!=='verified')ctx.addIssue({code:'custom',path:[i,'state'],message:'Verified basis requires a verified revision'});}}), published: catalogPublicCompanySchema.nullable(),
});
export type CatalogInternalCompany = z.infer<typeof catalogInternalCompanySchema>;
export const catalogCompanyReadSchema = z.discriminatedUnion('view',[catalogPublicCompanySchema,catalogInternalCompanySchema]);
export type CatalogCompanyRead = z.infer<typeof catalogCompanyReadSchema>;

export const catalogPullPageSchema=z.strictObject({contractVersion:z.literal(2),items:z.array(catalogPublicCompanySchema),total:z.number().int().nonnegative(),page:z.number().int().positive(),pageSize:z.number().int().positive()});
