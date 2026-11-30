import {z} from 'zod';
import type { Role } from './enums.js';

/** Bind a browser's audit read to the identity and scope already shown on its screen. */
export function activityAuditViewer(actor: { id: string; organizationId: string; role: Role }): string {
  return `${actor.id}:${actor.organizationId}:${actor.role}`;
}
const viewer=z.string().min(1).max(100).optional();
const offset=z.coerce.number().int().min(0).max(10000000).default(0),limit=z.coerce.number().int().min(1).max(100).default(25);
export const auditQuerySchema=z.strictObject({offset,limit,viewer,event:z.uuid().optional(),action:z.string().regex(/^[a-zA-Z0-9_.-]{1,100}$/).optional(),objectType:z.string().regex(/^[a-z_]{1,64}$/).optional(),objectId:z.string().max(256).optional(),userId:z.uuid().optional(),organizationId:z.uuid().optional(),outcome:z.enum(['ok','denied','failed']).optional(),from:z.iso.datetime({offset:true}).optional(),to:z.iso.datetime({offset:true}).optional()}).refine(v=>!v.from||!v.to||new Date(v.from)<=new Date(v.to));
export const auditEntrySchema=z.strictObject({id:z.uuid(),at:z.iso.datetime({offset:true}),userId:z.uuid().nullable(),organizationId:z.uuid().nullable(),userName:z.string().nullable().optional(),organizationName:z.string().nullable().optional(),action:z.string(),objectType:z.string(),objectId:z.string().nullable(),outcome:z.enum(['ok','denied','failed']),diff:z.unknown().nullable(),isAccountEvent:z.boolean(),ip:z.string().nullable()});
export const auditPageSchema=z.strictObject({total:z.int().min(0),items:z.array(auditEntrySchema).max(100)});
export const snapshotQuerySchema=z.strictObject({offset,limit,viewer,period:z.enum(['week','month']).optional()});
export const activitySnapshotSchema=z.strictObject({id:z.uuid(),period:z.enum(['week','month']),periodStart:z.iso.date(),periodEnd:z.iso.date(),newRegistrations:z.int().min(0),takenAt:z.iso.datetime({offset:true}),counts:z.array(z.strictObject({dimension:z.enum(['profile_status','update_status','region','commodity_group']),dimensionKey:z.string(),manufacturerCount:z.int().min(0)}))});
export const activitySnapshotPageSchema=z.strictObject({total:z.int().min(0),items:z.array(activitySnapshotSchema).max(100)});
export type AuditQuery=z.infer<typeof auditQuerySchema>;
export type SnapshotQuery=z.infer<typeof snapshotQuerySchema>;

export * from './director-audit.js';
