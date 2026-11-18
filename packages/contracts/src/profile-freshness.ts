import { z } from 'zod';
import { SECTION_KINDS } from './profile-sections.js';
const date=z.iso.date();
export const profileFreshnessSchema=z.strictObject({
 profileId:z.uuid(),organizationId:z.uuid(),state:z.enum(['active','outdated','unresponsive']),anchorOn:date,currentQuarterOn:date,
 missedQuarters:z.int().min(0),responseDueOn:date.nullable(),outdatedByCertificate:z.boolean(),generation:z.string().regex(/^[1-9][0-9]{0,18}$/),version:z.int().min(1).max(2147483647),
 confirmedSections:z.array(z.enum(SECTION_KINDS)).max(7).refine(v=>new Set(v).size===v.length),updatedAt:z.iso.datetime({offset:true}),
});
export const profileFreshnessConfirmSchema=z.strictObject({operationKey:z.uuid(),generation:z.string().regex(/^[1-9][0-9]{0,18}$/).refine(v=>/^[1-9][0-9]{0,18}$/.test(v)&&BigInt(v)<=9223372036854775807n),version:z.int().min(1).max(2147483647),sectionKind:z.enum(SECTION_KINDS).nullable()});
export const profileFreshnessReceiptSchema=z.strictObject({operationId:z.uuid(),profileId:z.uuid(),kind:z.enum(['quarter','section']),sectionKind:z.enum(SECTION_KINDS).nullable(),confirmedAt:z.iso.datetime({offset:true}),state:profileFreshnessSchema}).refine(v=>(v.kind==='section')===(v.sectionKind!==null));
export type ProfileFreshness=z.infer<typeof profileFreshnessSchema>;
export type ProfileFreshnessConfirm=z.infer<typeof profileFreshnessConfirmSchema>;
export type ProfileFreshnessReceipt=z.infer<typeof profileFreshnessReceiptSchema>;
export const FRESHNESS_PROBLEM_CODES=['quarterly_changed','quarterly_not_verified','quarterly_confirmation_kind','quarterly_section_confirmed','quarterly_operation_conflict'] as const;

export const profileFreshnessHistoryQuerySchema=z.strictObject({offset:z.coerce.number().int().min(0).max(1000000).default(0),limit:z.coerce.number().int().min(1).max(100).default(25)});
export const profileFreshnessHistorySchema=z.strictObject({total:z.int().min(0),items:z.array(z.strictObject({id:z.uuid(),actorId:z.uuid().nullable(),at:z.iso.datetime({offset:true}),action:z.string(),before:profileFreshnessSchema,after:profileFreshnessSchema.extend({kind:z.enum(['quarter_notice','second_notice','unresponsive_notice']).optional(),sentAt:z.iso.datetime({offset:true}).optional()})})).max(100)});
export type ProfileFreshnessHistoryQuery=z.infer<typeof profileFreshnessHistoryQuerySchema>;
