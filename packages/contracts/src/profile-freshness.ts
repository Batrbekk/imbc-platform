import { z } from 'zod';
import { SECTION_KINDS, sectionReadSchema } from './profile-sections.js';
import { mainInformationReadSchema } from './profile-main.js';
import { contactsReadSchema } from './profile-contacts.js';
import { personnelReadSchema } from './profile-personnel.js';
import { productsReadSchema } from './profile-products.js';
import { productionReadSchema } from './profile-production.js';
import { certificatesReadSchema } from './profile-certificates.js';
import { documentsReadSchema } from './profile-documents.js';
const date=z.iso.date();
const generation = z.string().regex(/^[1-9][0-9]{0,18}$/);
export const profileFreshnessSchema=z.strictObject({
 profileId:z.uuid(),organizationId:z.uuid(),state:z.enum(['active','outdated','unresponsive']),anchorOn:date,currentQuarterOn:date,
 missedQuarters:z.int().min(0),responseDueOn:date.nullable(),outdatedByCertificate:z.boolean(),generation,version:z.int().min(1).max(2147483647),
 confirmedSections:z.array(z.enum(SECTION_KINDS)).max(7).refine(v=>new Set(v).size===v.length),updatedAt:z.iso.datetime({offset:true}),
});
/** The viewing account and live permission are separate from immutable audit and receipt state. */
export const profileFreshnessViewSchema = profileFreshnessSchema.extend({ accountId: z.uuid(), canConfirm: z.boolean() });
export type ProfileFreshnessView = z.infer<typeof profileFreshnessViewSchema>;
const reviewed = <K extends (typeof SECTION_KINDS)[number], T extends z.ZodType>(kind: K, schema: T) =>
 sectionReadSchema(schema).extend({
  kind: z.literal(kind), profileStatus: z.literal('verified'), revisionState: z.literal('verified'),
  revisionId: z.uuid(), readOnly: z.literal(true),
 });
export const profileFreshnessReviewSchema = z.strictObject({
 accountId: z.uuid(), organizationId: z.uuid(), profileId: z.uuid(), generation,
 section: z.discriminatedUnion('kind', [
  reviewed('main_information', mainInformationReadSchema), reviewed('contacts', contactsReadSchema),
  reviewed('personnel', personnelReadSchema), reviewed('products', productsReadSchema),
  reviewed('production', productionReadSchema), reviewed('certificates', certificatesReadSchema),
  reviewed('documents', documentsReadSchema),
 ]),
});
export type ProfileFreshnessReview = z.infer<typeof profileFreshnessReviewSchema>;
export const profileFreshnessConfirmSchema=z.strictObject({
 expectedAccountId:z.uuid(),expectedOrganizationId:z.uuid(),expectedProfileId:z.uuid(),operationKey:z.uuid(),
 generation:z.string().regex(/^[1-9][0-9]{0,18}$/).refine(v=>/^[1-9][0-9]{0,18}$/.test(v)&&BigInt(v)<=9223372036854775807n),
 version:z.int().min(1).max(2147483647),sectionKind:z.enum(SECTION_KINDS).nullable(),
});
export const profileFreshnessReceiptSchema=z.strictObject({operationId:z.uuid(),profileId:z.uuid(),kind:z.enum(['quarter','section']),sectionKind:z.enum(SECTION_KINDS).nullable(),confirmedAt:z.iso.datetime({offset:true}),state:profileFreshnessSchema}).refine(v=>(v.kind==='section')===(v.sectionKind!==null));
export type ProfileFreshness=z.infer<typeof profileFreshnessSchema>;
export type ProfileFreshnessConfirm=z.infer<typeof profileFreshnessConfirmSchema>;
export type ProfileFreshnessReceipt=z.infer<typeof profileFreshnessReceiptSchema>;
export const FRESHNESS_PROBLEM_CODES=['quarterly_changed','quarterly_scope_changed','quarterly_not_verified','quarterly_confirmation_kind','quarterly_section_confirmed','quarterly_operation_conflict'] as const;

export const profileFreshnessHistoryQuerySchema=z.strictObject({offset:z.coerce.number().int().min(0).max(1000000).default(0),limit:z.coerce.number().int().min(1).max(100).default(25)});
export const profileFreshnessHistorySchema=z.strictObject({total:z.int().min(0),items:z.array(z.strictObject({id:z.uuid(),actorId:z.uuid().nullable(),at:z.iso.datetime({offset:true}),action:z.string(),before:profileFreshnessSchema,after:profileFreshnessSchema.extend({kind:z.enum(['quarter_notice','second_notice','unresponsive_notice']).optional(),sentAt:z.iso.datetime({offset:true}).optional()})})).max(100)});
export type ProfileFreshnessHistoryQuery=z.infer<typeof profileFreshnessHistoryQuerySchema>;
