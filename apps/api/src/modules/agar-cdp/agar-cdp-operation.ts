import {randomUUID} from 'node:crypto';
import type {AgarCdpRecordView} from '@imbc/contracts';
import {sql} from 'drizzle-orm';
import type {Database} from '../../database/database.module.js';
import type {AgarNativeRow} from './agar-cdp-store.js';
export type AgarMutationPhase='audit'|'seal'|'row'|'projection';
export type AgarMutationHook=(phase:AgarMutationPhase,tx:Database)=>Promise<void>;
export async function replaceAgarRecord(tx:Database,input:{actorId:string;ip:string|null;before:AgarNativeRow|null;after:AgarNativeRow;
 beforeView:AgarCdpRecordView|null;afterView:AgarCdpRecordView;idempotencyKey:string;fingerprint:string;assessmentStatus?:string;hook?:AgarMutationHook}):Promise<void>{
 const op=randomUUID(),action=input.before?'agar_cdp.updated':'agar_cdp.created',row=input.after;
 const diff={...(input.assessmentStatus?{assessmentStatus:input.assessmentStatus}:{}),operationId:op,actor:{type:'user',id:input.actorId},before:input.before,after:row,
  beforeView:input.beforeView,afterView:input.afterView,requestFingerprint:input.fingerprint};
 const audit=(await tx.execute<{id:string}>(sql`insert into audit_entries(at,user_id,organization_id,action,object_type,object_id,outcome,diff,ip)
  values(${row.updated_at}::timestamptz,${input.actorId},${row.organization_id},${action},'agar_cdp_record',${row.id},'ok',${JSON.stringify(diff)}::jsonb,${input.ip}) returning id`)).rows[0]!.id;
 await input.hook?.('audit',tx);
 await tx.execute(sql`insert into agar_cdp_operation(id,record_id,profile_id,organization_id,actor_id,action,idempotency_key,request_fingerprint,audit_entry_id,
  before_record,after_record,response_receipt,before_record_hash,after_record_hash,response_hash,recorded_at)
  values(${op},${row.id},${row.profile_id},${row.organization_id},${input.actorId},${action},${input.idempotencyKey},${input.fingerprint},${audit},
  ${input.before===null?null:JSON.stringify(input.before)}::jsonb,${JSON.stringify(row)}::jsonb,${JSON.stringify(input.afterView)}::jsonb,
  ${input.before===null?null:'derive'},'derive','derive',${row.updated_at}::timestamptz)`);
 await input.hook?.('seal',tx);await tx.execute(sql`select set_config('imbc.agar_cdp_operation_id',${op},true)`);
 if(input.before)await tx.execute(sql`update agar_cdp_record set status=${row.status},execution_percent=${row.execution_percent}::numeric,
  report_file_id=${row.report_file_id}::uuid,report_file_version_id=${row.report_file_version_id}::uuid,comment=${row.comment},updated_at=${row.updated_at}::timestamptz
  where id=${row.id} and profile_id=${row.profile_id} and organization_id=${row.organization_id}`);
 else await tx.execute(sql`insert into agar_cdp_record select * from jsonb_populate_record(null::agar_cdp_record,${JSON.stringify(row)}::jsonb)`);
 await input.hook?.('row',tx);
}
