import { z } from 'zod';

// Readonly navigation metadata for IMBC-21 product-scoped records. Names come only
// from an exact canonical products revision; a removed record keeps honest nulls.
const uuid = z.uuid();
const integer = z.union([z.number(), z.string().regex(/^[0-9]+$/).transform(Number)]).pipe(z.number().int());
const selectedIds = z.string().min(36).max(3699)
  .refine(value => value.split(',').every(id => uuid.safeParse(id).success), {message:'product_ids_format'})
  .refine(value => {const ids=value.toLowerCase().split(',');return ids.length<=100&&new Set(ids).size===ids.length;}, {message:'product_ids_duplicate_or_limit'});
export const agarCdpProductOptionsQuerySchema = z.strictObject({
  offset: integer.pipe(z.number().nonnegative().max(1_000_000)).optional(),
  limit: integer.pipe(z.number().positive().max(100)).optional(),
  ids: selectedIds.optional(),
}).superRefine((query,ctx) => {
  if(query.ids!==undefined&&(query.offset!==undefined||query.limit!==undefined))
    ctx.addIssue({code:'custom',path:['ids'],message:'selected_ids_exclude_paging'});
}).transform(query => ({ids:query.ids?.toLowerCase().split(',')??null,offset:query.offset??0,limit:query.ids===undefined?(query.limit??50):100}));

export const agarCdpProductOptionSchema = z.strictObject({
  productLineIdentityId: uuid,
  nameEn: z.string().nullable(),
  nameRu: z.string().nullable(),
  sectionRevisionId: uuid.nullable(),
  isCurrent: z.boolean(),
  descriptorSource: z.enum(['current','retained','unavailable']),
  recordId: uuid.nullable(),
}).superRefine((item,ctx) => {
  if(item.isCurrent!==(item.descriptorSource==='current')
    ||(item.descriptorSource==='unavailable')!==(item.sectionRevisionId===null)
    ||item.descriptorSource==='unavailable'&&(item.nameEn!==null||item.nameRu!==null||item.recordId===null))
    ctx.addIssue({code:'custom',message:'canonical_descriptor_mismatch'});
});
export const agarCdpProductOptionsSchema = z.strictObject({
  profileId: uuid,
  organizationId: uuid,
  sectionRevisionId: uuid.nullable(),
  items: z.array(agarCdpProductOptionSchema).max(100),
  total: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
  limit: z.number().int().positive().max(100),
}).superRefine((page,ctx) => {
  if(new Set(page.items.map(item=>item.productLineIdentityId.toLowerCase())).size!==page.items.length)
    ctx.addIssue({code:'custom',path:['items'],message:'product_duplicate'});
  if(page.items.length!==Math.min(page.limit,Math.max(0,page.total-page.offset)))
    ctx.addIssue({code:'custom',path:['items'],message:'product_page_mismatch'});
  for(const [index,item] of page.items.entries())if(item.isCurrent&&item.sectionRevisionId!==page.sectionRevisionId)
    ctx.addIssue({code:'custom',path:['items',index,'sectionRevisionId'],message:'current_revision_mismatch'});
});
export type AgarCdpProductOption = z.infer<typeof agarCdpProductOptionSchema>;
export type AgarCdpProductOptions = z.infer<typeof agarCdpProductOptionsSchema>;
