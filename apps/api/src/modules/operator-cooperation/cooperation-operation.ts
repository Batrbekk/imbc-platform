import {randomUUID} from 'node:crypto';
import {sql} from 'drizzle-orm';
import type {Database} from '../../database/database.module.js';
import type {CooperationNative} from './cooperation-store.js';
export type CooperationHook=(phase:'audit'|'seal'|'row',tx:Database)=>Promise<void>;
export async function replaceCooperation(tx:Database,i:{actorId:string,ip:string|null,before:CooperationNative|null,after:CooperationNative,beforeView:unknown,afterView:unknown,receipt:unknown,key:string,fingerprint:string,action:'works_with.requested'|'works_with.decided',hook?:CooperationHook}){
 const op=randomUUID(),diff={operationId:op,actor:{type:'user',id:i.actorId},before:i.before,after:i.after,beforeView:i.beforeView,afterView:i.afterView,requestFingerprint:i.fingerprint};
 const audit=(await tx.execute<{id:string}>(sql`insert into audit_entries(at,user_id,organization_id,action,object_type,object_id,outcome,ip,diff) values(${i.after.updated_at}::timestamptz,${i.actorId},${i.after.operator_organization_id},${i.action},'works_with',${i.after.id},'ok',${i.ip}::inet,${JSON.stringify(diff)}::jsonb)returning id`)).rows[0]!.id;
 await i.hook?.('audit',tx);
 await tx.execute(sql`insert into works_with_mark_change(id,mark_id,profile_id,manufacturer_organization_id,operator_organization_id,actor_id,action,idempotency_key,request_fingerprint,audit_entry_id,before_record,after_record,response_receipt,before_hash,after_hash,response_hash,recorded_at)values(${op},${i.after.id},${i.after.profile_id},${i.after.manufacturer_organization_id},${i.after.operator_organization_id},${i.actorId},${i.action},${i.key},${i.fingerprint},${audit},${i.before===null?sql`null::jsonb`:sql`${JSON.stringify(i.before)}::jsonb`},${JSON.stringify(i.after)}::jsonb,${JSON.stringify(i.receipt)}::jsonb,${i.before===null?null:'derive'},'derive','derive',${i.after.updated_at}::timestamptz)`);
 await i.hook?.('seal',tx);await tx.execute(sql`select set_config('imbc.works_with_operation_id',${op},true)`);
 if(i.before===null)await tx.execute(sql`insert into works_with_mark select(r).*from jsonb_populate_record(null::works_with_mark,${JSON.stringify(i.after)}::jsonb)r`);
 else await tx.execute(sql`update works_with_mark set request_id=${i.after.request_id},requested=${i.after.requested},confirmed=${i.after.confirmed},requested_by=${i.after.requested_by},requested_at=${i.after.requested_at}::timestamptz,updated_at=${i.after.updated_at}::timestamptz,decision=${i.after.decision},decided_by=${i.after.decided_by},decided_at=${i.after.decided_at}::timestamptz where id=${i.after.id}`);
 await i.hook?.('row',tx);
}
