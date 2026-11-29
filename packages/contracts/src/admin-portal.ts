import {z} from 'zod';
const count=z.int().nonnegative();
export const adminIntegrationStatus=z.strictObject({
 provider:z.enum(['adata','e_ondiris']),state:z.enum(['unobserved','accepted','working','unavailable']),observedAt:z.iso.datetime().nullable(),
});
export const adminOperationsOverviewSchema=z.strictObject({
 asOf:z.iso.datetime(),metrics:z.strictObject({activeUsers:count,activeRoles:count,userOrganizations:count,organizations:count,activeKeys:count,events24h:count}),
 integrations:z.tuple([adminIntegrationStatus.extend({provider:z.literal('adata')}),adminIntegrationStatus.extend({provider:z.literal('e_ondiris')})]),
 critical:z.array(z.strictObject({id:z.uuid(),at:z.iso.datetime(),kind:z.enum(['accountBlocked','apiKeyRevoked','denied','failed','other']),actorLabel:z.string().max(512).nullable()})).max(5),
});
export type AdminOperationsOverview=z.infer<typeof adminOperationsOverviewSchema>;
