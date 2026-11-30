import {z} from 'zod';
const count=z.int().nonnegative();
export const adminIntegrationStatus=z.strictObject({
 provider:z.enum(['adata','e_ondiris']),state:z.enum(['unobserved','accepted','working','unavailable']),observedAt:z.iso.datetime().nullable(),
});
export const adminOperationsOverviewSchema=z.strictObject({
 asOf:z.iso.datetime(),metrics:z.strictObject({activeUsers:count,activeRoles:count,userOrganizations:count,organizations:count,activeKeys:count,events24h:count}),
 integrations:z.tuple([adminIntegrationStatus.extend({provider:z.literal('adata')}),adminIntegrationStatus.extend({provider:z.literal('e_ondiris')})]),
 critical:z.array(z.strictObject({id:z.uuid(),at:z.iso.datetime(),kind:z.enum(['accountBlocked','apiKeyRevoked','companyArchived','ndaPublished','denied','failed','other']),actorLabel:z.string().max(512).nullable()})).max(5),
});
export type AdminOperationsOverview=z.infer<typeof adminOperationsOverviewSchema>;

export const adminRegistryFilterSchema=z.strictObject({q:z.string().trim().max(150).default(''),state:z.enum(['all','active','archived','published']).default('all'),offset:z.coerce.number().int().min(0).max(2_000_000).default(0),limit:z.coerce.number().int().min(1).max(100).default(25)});
export const adminRegistryRow=z.strictObject({id:z.uuid(),name:z.string(),bin:z.string().nullable(),archived:z.boolean(),published:z.boolean(),version:z.int().nonnegative(),updatedAt:z.iso.datetime()});
export const adminRegistryPage=z.strictObject({items:z.array(adminRegistryRow),offset:count,limit:count,total:count});
export const adminRegistryChangeSchema=z.strictObject({archived:z.boolean(),version:z.int().min(0).max(2147483646),operationKey:z.uuid()});
export const adminRegistryReceipt=z.strictObject({id:z.uuid(),archived:z.boolean(),version:z.int().positive()});
export type AdminRegistryRow=z.infer<typeof adminRegistryRow>;

export const adminOperatorsSchema=z.strictObject({items:z.array(z.strictObject({id:z.uuid(),name:z.string(),type:z.literal('operator')}))});
/** Действующие ключи Pull API по организациям операторов: колонка «Доступ к API» на вкладке «Организации» (ADM-03, ADM-05). Секретов и префиксов нет. */
export const adminOperatorAccessSchema=z.strictObject({items:z.array(z.strictObject({id:z.uuid(),activeKeys:count}))});
export type AdminOperatorAccess=z.infer<typeof adminOperatorAccessSchema>;
export const adminFileFormats=['PDF','DOCX','XLSX','JPG','PNG'] as const;
const portalFileFormats=z.array(z.enum(adminFileFormats)).min(1).max(5).refine(a=>new Set(a).size===a.length);
export const adminRuntimeSettings=z.strictObject({version:count,maxFileMb:z.int().min(1).max(25),formats:portalFileFormats,idleMinutes:z.int().min(5).max(30)});
export type AdminRuntimeSettings=z.infer<typeof adminRuntimeSettings>;
