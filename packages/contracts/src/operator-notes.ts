import {z} from 'zod';
const uuid=z.uuid(),at=z.iso.datetime({precision:6});
/** OPR22–24: preserve the entered text, with bounded valid PostgreSQL Unicode. */
export const operatorNoteBodySchema=z.string().max(10_000).refine(v=>v.trim().length>0,{message:'note_body_required'})
 .refine(v=>!/[\u0000\uD800-\uDFFF]/u.test(v),{message:'text_format'});
export const operatorNoteCreateSchema=z.strictObject({body:operatorNoteBodySchema});
export const operatorNoteDeleteSchema=z.strictObject({expectedUpdatedAt:at});
export const operatorNoteIdempotencyKeySchema=uuid;
export const operatorNoteReadSchema=z.strictObject({id:uuid,profileId:uuid,manufacturerOrganizationId:uuid,
 operatorOrganizationId:uuid,operatorOrganizationName:z.string(),authorId:uuid,authorName:z.string().nullable(),
 body:operatorNoteBodySchema,createdAt:at,deletedAt:at.nullable(),updatedAt:at}).superRefine((r,c)=>{
 if(r.updatedAt!==(r.deletedAt??r.createdAt)||r.deletedAt!==null&&r.deletedAt<=r.createdAt)
  c.addIssue({code:'custom',path:['updatedAt'],message:'note_clock_mismatch'});
});
export const operatorNotesListQuerySchema=z.strictObject({offset:z.coerce.number().int().nonnegative().max(1_000_000).default(0),
 limit:z.coerce.number().int().positive().max(100).default(50)});
export const operatorNotesListSchema=z.strictObject({profileId:uuid,manufacturerOrganizationId:uuid,
 operatorOrganizationId:uuid.nullable(),canWrite:z.boolean(),items:z.array(operatorNoteReadSchema).max(100),
 total:z.number().int().nonnegative(),offset:z.number().int().nonnegative(),limit:z.number().int().positive().max(100)}).superRefine((p,c)=>{
 if(p.canWrite&&p.operatorOrganizationId===null)c.addIssue({code:'custom',path:['canWrite'],message:'operator_scope_required'});
 for(const [i,r]of p.items.entries())if(r.profileId!==p.profileId||r.manufacturerOrganizationId!==p.manufacturerOrganizationId
  ||p.operatorOrganizationId!==null&&r.operatorOrganizationId!==p.operatorOrganizationId||r.deletedAt!==null)
   c.addIssue({code:'custom',path:['items',i],message:'note_list_scope_mismatch'});
 if(new Set(p.items.map(r=>r.id)).size!==p.items.length||p.items.length!==Math.min(p.limit,Math.max(0,p.total-p.offset)))
  c.addIssue({code:'custom',path:['items'],message:'note_page_mismatch'});
});
export const operatorNoteHistoryQuerySchema=z.strictObject({beforeId:uuid.optional(),limit:z.coerce.number().int().positive().max(50).default(25)});
const origin=['id','profileId','manufacturerOrganizationId','operatorOrganizationId','authorId','body','createdAt'] as const;
export const operatorNoteHistoryEntrySchema=z.strictObject({id:uuid,at,action:z.enum(['operator_note.created','operator_note.deleted']),
 actorId:uuid,actorName:z.string().nullable(),before:operatorNoteReadSchema.nullable(),after:operatorNoteReadSchema}).superRefine((e,c)=>{
 if(e.actorId!==e.after.authorId||e.at!==e.after.updatedAt||(e.action==='operator_note.created')!==(e.before===null)
  ||(e.action==='operator_note.created')!==(e.after.deletedAt===null))c.addIssue({code:'custom',message:'note_history_action_mismatch'});
 if(e.before!==null){for(const k of origin)if(e.before[k]!==e.after[k])c.addIssue({code:'custom',path:['after',k],message:'note_origin_mismatch'});
  if(e.before.deletedAt!==null)c.addIssue({code:'custom',path:['before','deletedAt'],message:'note_already_deleted'});}
});
export const operatorNoteHistorySchema=z.strictObject({items:z.array(operatorNoteHistoryEntrySchema).max(50),nextCursor:uuid.nullable()})
 .superRefine((p,c)=>{const first=p.items[0]?.after;if(!first)return;for(const [i,e]of p.items.entries())for(const k of origin)
  if(e.after[k]!==first[k])c.addIssue({code:'custom',path:['items',i,'after',k],message:'note_history_scope_mismatch'});});
export type OperatorNoteRead=z.infer<typeof operatorNoteReadSchema>;
