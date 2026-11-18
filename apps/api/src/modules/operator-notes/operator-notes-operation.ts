import {randomUUID} from 'node:crypto';
import type {OperatorNoteRead} from '@imbc/contracts';
import {sql} from 'drizzle-orm';
import type {Database} from '../../database/database.module.js';
import type {OperatorNoteNative} from './operator-notes-store.js';
export type OperatorNoteHook=(phase:'audit'|'seal'|'row',tx:Database)=>Promise<void>;
export async function replaceOperatorNote(tx:Database,input:{actorId:string;ip:string|null;before:OperatorNoteNative|null;after:OperatorNoteNative;
 beforeView:OperatorNoteRead|null;afterView:OperatorNoteRead;key:string;fingerprint:string;hook?:OperatorNoteHook}){
 const op=randomUUID(),action=input.before===null?'operator_note.created':'operator_note.deleted',at=input.afterView.updatedAt,
  diff={operationId:op,actor:{type:'user',id:input.actorId},before:input.before,after:input.after,beforeView:input.beforeView,afterView:input.afterView,requestFingerprint:input.fingerprint};
 const audit=(await tx.execute<{id:string}>(sql`insert into audit_entries(at,user_id,organization_id,action,object_type,object_id,outcome,ip,diff)
  values(${at}::timestamptz,${input.actorId},${input.after.operator_organization_id},${action},'operator_note',${input.after.id},'ok',${input.ip}::inet,
  ${JSON.stringify(diff)}::jsonb) returning id`)).rows[0]!.id;
 await input.hook?.('audit',tx);
 await tx.execute(sql`insert into operator_note_operation(id,note_id,profile_id,manufacturer_organization_id,operator_organization_id,actor_id,action,
  idempotency_key,request_fingerprint,audit_entry_id,before_record,after_record,response_receipt,before_hash,after_hash,response_hash,recorded_at)
  values(${op},${input.after.id},${input.after.profile_id},${input.after.manufacturer_organization_id},${input.after.operator_organization_id},${input.actorId},${action},
  ${input.key},${input.fingerprint},${audit},${input.before===null?sql`null::jsonb`:sql`${JSON.stringify(input.before)}::jsonb`},
  ${JSON.stringify(input.after)}::jsonb,${JSON.stringify(input.afterView)}::jsonb,${input.before===null?null:'derive'},'derive','derive',${at}::timestamptz)`);
 await input.hook?.('seal',tx);
 await tx.execute(sql`select set_config('imbc.operator_note_operation_id',${op},true)`);
 if(input.before===null)await tx.execute(sql`insert into operator_note select (r).* from jsonb_populate_record(null::operator_note,${JSON.stringify(input.after)}::jsonb)r`);
 else await tx.execute(sql`update operator_note set deleted_at=${input.after.deleted_at}::timestamptz where id=${input.after.id}`);
 await input.hook?.('row',tx);
}
