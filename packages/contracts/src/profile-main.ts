import { z } from 'zod';
import { parsePhoneNumberFromString } from 'libphonenumber-js/min';
import { ADATA_READ_STATES } from './prefill.js';
import { draftEmailSchema, draftPhoneSchema, normalizeProfilePhone, draftTextSchema, draftWebsiteSchema } from './profile-fields.js';
import { sectionReadSchema, sectionSaveInputSchema } from './profile-sections.js';
import { profileFileSchema } from './profile-files.js';

export const productionSiteWriteSchema = z.strictObject({
  /** Null creates a new server-owned stable identity (MAN-11). */
  identityId: z.uuid().nullable(),
  address: draftTextSchema,
  city: draftTextSchema,
  regionId: z.uuid().nullable(),
});
export type ProductionSiteWrite = z.infer<typeof productionSiteWriteSchema>;

/** MAN-06–11: legal data, OKED, BIN and login are deliberately absent from the strict write schema. */
export const mainInformationWriteSchema = z
  .strictObject({
    // Older open editors do not send brand fields; omitted preserves and explicit null clears.
    description: draftTextSchema.optional(),
    logoFileId: z.uuid().nullable().optional(),
    website: draftWebsiteSchema,
    companyPhone: draftPhoneSchema,
    contactEmail: draftEmailSchema,
    sites: z.array(productionSiteWriteSchema),
  })
  .superRefine(({ sites }, ctx) => {
    const identities = new Set<string>();
    sites.forEach((site, index) => {
      if (site.identityId && identities.has(site.identityId))
        ctx.addIssue({ code: 'custom', message: 'duplicate_site', path: ['sites', index, 'identityId'] });
      if (site.identityId) identities.add(site.identityId);
    });
  });
export type MainInformationWrite = z.infer<typeof mainInformationWriteSchema>;
/** SYS-06, A-18: a site with no region, city or address is not a production site. */
export const isEmptyProductionSite = (site: ProductionSiteWrite): boolean => !site.regionId && !site.city && !site.address;
/**
 * SYS-06, A-18: the save body rejects a new empty site row (`empty_entry`). A site imported with a region only stays valid,
 * and a stored site (with `identityId`) may keep cleared facts: an explicit clear of an e-Ondiris source address stays
 * NULL on the source-pinned site (Stage 4b). Reads keep the lenient `mainInformationWriteSchema`.
 */
// QA-04: check only the manufacturer's company phone on save. Reads of previously stored numbers
// and the independent contact-person and LPS forms keep their original contracts.
const companyPhoneOnSave = z.string().trim().max(100, 'company_phone_format').nullable().transform((value, ctx) => {
  if (!value) return null;
  const number = normalizeProfilePhone(value);
  const parsed = number && /^\+7\d{10}$/.test(number) ? parsePhoneNumberFromString(number) : undefined;
  if (parsed?.country === 'KZ' && parsed.isValid()) return parsed.number;
  ctx.addIssue({ code: 'custom', message: 'company_phone_format' });
  return z.NEVER;
});
export const mainInformationSaveSchema = mainInformationWriteSchema.safeExtend({ companyPhone: companyPhoneOnSave }).superRefine(({ sites }, ctx) => {
  sites.forEach((site, index) => {
    if (!site.identityId && isEmptyProductionSite(site))
      ctx.addIssue({ code: 'custom', message: 'empty_entry', path: ['sites', index] });
  });
});

export const mainInformationReadSchema = z.strictObject({
  bin: z.string().nullable(),
  loginEmail: z.string().nullable(),
  logo: profileFileSchema.nullable().optional(),
  editable: mainInformationWriteSchema,
  /** Stored region labels remain readable after an entry is retired (DATA-04). */
  selectedRegions: z.array(
    z.strictObject({
      id: z.uuid(),
      code: z.string(),
      names: z.strictObject({ kk: z.string().nullable(), ru: z.string().nullable(), en: z.string().nullable() }),
    }),
  ),
  legalInformation: z.strictObject({
    legalName: z.string().nullable(),
    alternativeName: z.string().nullable(),
    legalForm: z.string().nullable(),
    directorFullName: z.string().nullable(),
    stateRegisteredOn: z.string().nullable(),
    legalAddress: z.string().nullable(),
    founders: z.array(z.string()),
    oked: z.array(z.strictObject({ code: z.string(), name: z.string().nullable() })),
  }),
  source: z.strictObject({
    state: z.enum(ADATA_READ_STATES),
    readAt: z.iso.datetime().nullable(),
    provenance: z.enum(['adata', 'migration']).nullable(),
  }),
  registry: z.strictObject({ registered: z.boolean().nullable(), firstInclusionOn: z.string().nullable() }),
});
export type MainInformationRead = z.infer<typeof mainInformationReadSchema>;
export const ownMainInformationSchema = sectionReadSchema(mainInformationReadSchema);
export const saveMainInformationSchema = sectionSaveInputSchema(mainInformationSaveSchema);
