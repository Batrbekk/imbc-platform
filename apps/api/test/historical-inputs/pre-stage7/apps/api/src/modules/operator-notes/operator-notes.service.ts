import {createHash,randomUUID} from 'node:crypto';
import {Inject,Injectable} from '@nestjs/common';
import {sql} from 'drizzle-orm';
import type pg from 'pg';
import {operatorNoteCreateSchema,operatorNoteDeleteSchema,operatorNoteIdempotencyKeySchema,operatorNoteReadSchema,operatorNotesListQuerySchema,
 operatorNotesListSchema,operatorNoteHistoryQuerySchema,operatorNoteHistorySchema,type OperatorNoteRead} from '@imbc/contracts';
import {isUuid} from '../../common/actor-transaction.js';
import {AuditService} from '../../common/audit.service.js';
import {parseOrThrow,ProblemException} from '../../common/problem.js';
import {parseResponse} from '../../common/response.js';
import {PG_POOL,type Database} from '../../database/database.module.js';
import type {AuthUser} from '../auth/auth.types.js';
import {runOperatorNotes,operatorNoteMissing,type OperatorNotesScope} from './operator-notes-scope.js';
import {lockedOperatorNote,normalizeOperatorNote,operatorNoteClock,operatorNoteView,type OperatorNoteNative} from './operator-notes-store.js';
import {replaceOperatorNote,type OperatorNoteHook} from './operator-notes-operation.js';
const route='/v1/profiles/:profileId/operator-notes',conflict=()=>new ProblemException(409,'conflict','Заметка изменилась или ключ операции уже использован. Обновите список.');
const hash=(action:string,p:string,id:string|null,input:unknown)=>createHash('sha256').update(JSON.stringify({action,profileId:p.toLowerCase(),noteId:id?.toLowerCase()??null,input})).digest('hex');
@Injectable()
export class OperatorNotesService{
 constructor(@Inject(PG_POOL)private readonly pool:pg.Pool,private readonly audit:AuditService){}
 protected async mutationHook(_phase:Parameters<OperatorNoteHook>[0],_tx:Database):Promise<void>{}
 private run<T>(a:AuthUser,p:string,edit:boolean,suffix:string,ip:string|null,work:(tx:Database,s:OperatorNotesScope)=>Promise<T>){
  return runOperatorNotes(this.pool,this.audit,a,p,edit,route+suffix,ip,work);
 }
 list(a:AuthUser,p:string,query:unknown,ip:string|null=null){return this.run(a,p,false,'',ip,async(tx,s)=>{
  const page=parseOrThrow(operatorNotesListQuerySchema,query),result=(await tx.execute<{items:unknown[];total:number}>(sql`
   with scoped as(select * from operator_note n where n.profile_id=${s.profileId} and n.manufacturer_organization_id=${s.manufacturerOrganizationId} and n.deleted_at is null
    ${s.operatorOrganizationId===null?sql``:sql`and n.operator_organization_id=${s.operatorOrganizationId}`}),
   page as(select * from scoped order by created_at desc,id desc limit ${page.limit} offset ${page.offset})
   select (select count(*)::int from scoped) as total,coalesce((select jsonb_agg(operator_note_view(to_jsonb(n)) order by created_at desc,id desc) from page n),'[]'::jsonb) as items`)).rows[0]!;
  return parseResponse(operatorNotesListSchema,{...s,...result,...page},'заметки оператора');
 });}
 read(a:AuthUser,p:string,id:string,ip:string|null=null){return this.run(a,p,false,'/:noteId',ip,async(tx,s)=>{
  if(!isUuid(id))throw operatorNoteMissing();const row=await lockedOperatorNote(tx,s,id);if(!row)throw operatorNoteMissing();return operatorNoteView(tx,row);
 });}
 create(a:AuthUser,p:string,body:unknown,idempotency:unknown,ip:string|null=null){return this.run(a,p,true,'',ip,async(tx,s)=>{
  const input=parseOrThrow(operatorNoteCreateSchema,body),key=parseOrThrow(operatorNoteIdempotencyKeySchema,idempotency).toLowerCase(),fingerprint=hash('create',s.profileId,null,input),
   replay=await this.replay(tx,s,a.id,key,fingerprint,'operator_note.created',null);if(replay)return replay;
  const after=await normalizeOperatorNote(tx,{id:randomUUID(),profile_id:s.profileId,manufacturer_organization_id:s.manufacturerOrganizationId,
   operator_organization_id:s.operatorOrganizationId!,author_id:a.id,body:input.body,created_at:await operatorNoteClock(tx,null),deleted_at:null});
  return this.replace(tx,a,ip,null,after,key,fingerprint);
 });}
 delete(a:AuthUser,p:string,id:string,body:unknown,idempotency:unknown,ip:string|null=null){return this.run(a,p,true,'/:noteId',ip,async(tx,s)=>{
  if(!isUuid(id))throw operatorNoteMissing();const input=parseOrThrow(operatorNoteDeleteSchema,body),key=parseOrThrow(operatorNoteIdempotencyKeySchema,idempotency).toLowerCase(),
   fingerprint=hash('delete',s.profileId,id,input),replay=await this.replay(tx,s,a.id,key,fingerprint,'operator_note.deleted',id);if(replay)return replay;
  const before=await lockedOperatorNote(tx,s,id);if(!before||before.author_id!==a.id)throw operatorNoteMissing();
  if(before.deleted_at!==null||!(await tx.execute<{matches:boolean}>(sql`select ${before.created_at}::timestamptz=${input.expectedUpdatedAt}::timestamptz as matches`)).rows[0]!.matches)throw conflict();
  const after=await normalizeOperatorNote(tx,{...before,deleted_at:await operatorNoteClock(tx,before)});
  return this.replace(tx,a,ip,before,after,key,fingerprint);
 });}
 private async replace(tx:Database,a:AuthUser,ip:string|null,before:OperatorNoteNative|null,after:OperatorNoteNative,key:string,fingerprint:string){
  const beforeView=before?await operatorNoteView(tx,before):null,afterView=await operatorNoteView(tx,after);
  await replaceOperatorNote(tx,{actorId:a.id,ip,before,after,beforeView,afterView,key,fingerprint,hook:(phase,t)=>this.mutationHook(phase,t)});return afterView;
 }
 history(a:AuthUser,p:string,id:string,query:unknown,ip:string|null=null){return this.run(a,p,false,'/:noteId/history',ip,async(tx,s)=>{
  if(!isUuid(id)||!await lockedOperatorNote(tx,s,id))throw operatorNoteMissing();const page=parseOrThrow(operatorNoteHistoryQuerySchema,query);
  if(page.beforeId&&!(await tx.execute(sql`select id from operator_note_operation where audit_entry_id=${page.beforeId} and note_id=${id}
   and profile_id=${s.profileId} and manufacturer_organization_id=${s.manufacturerOrganizationId}
   ${s.operatorOrganizationId===null?sql``:sql`and operator_organization_id=${s.operatorOrganizationId}`} `)).rows.length)throw operatorNoteMissing();
  const rows=(await tx.execute<{id:string;at:string;action:string;actorId:string;actorName:string|null;before:unknown;after:unknown}>(sql`
   select a.id,to_char(a.at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at,a.action,op.actor_id as "actorId",u.full_name as "actorName",
    a.diff->'beforeView' as before,op.response_receipt as after from operator_note_operation op join audit_entries a on a.id=op.audit_entry_id
    left join user_accounts u on u.id=op.actor_id where op.note_id=${id} and op.profile_id=${s.profileId} and op.manufacturer_organization_id=${s.manufacturerOrganizationId}
    ${s.operatorOrganizationId===null?sql``:sql`and op.operator_organization_id=${s.operatorOrganizationId}`}
    and a.user_id=op.actor_id and a.organization_id=op.operator_organization_id and a.action=op.action and a.object_type='operator_note' and a.object_id=op.note_id::text and a.outcome='ok'
    ${page.beforeId?sql`and (a.at,a.id)<(select at,id from audit_entries where id=${page.beforeId})`:sql``}
    order by a.at desc,a.id desc limit ${page.limit+1}`)).rows;
  const items=rows.slice(0,page.limit);return parseResponse(operatorNoteHistorySchema,{items,nextCursor:rows.length>page.limit?items.at(-1)!.id:null},'история заметки оператора');
 });}
 private async replay(tx:Database,s:OperatorNotesScope,actorId:string,key:string,fingerprint:string,action:string,id:string|null):Promise<OperatorNoteRead|null>{
  const op=(await tx.execute<{noteId:string;profileId:string;manufacturerOrganizationId:string;operatorOrganizationId:string;action:string;fingerprint:string;receipt:unknown;valid:boolean}>(sql`
   select op.note_id as "noteId",op.profile_id as "profileId",op.manufacturer_organization_id as "manufacturerOrganizationId",op.operator_organization_id as "operatorOrganizationId",
    op.action,op.request_fingerprint as fingerprint,op.response_receipt as receipt,op.response_hash=operator_note_row_hash(op.response_receipt)
    and op.after_hash=operator_note_row_hash(op.after_record) and a.diff->'after'=op.after_record and a.diff->'afterView'=op.response_receipt
    and a.diff->>'operationId'=op.id::text and a.diff->>'requestFingerprint'=op.request_fingerprint and a.user_id=op.actor_id
    and a.organization_id=op.operator_organization_id and a.action=op.action and a.object_type='operator_note' and a.object_id=op.note_id::text and a.outcome='ok' as valid
   from operator_note_operation op join audit_entries a on a.id=op.audit_entry_id where op.actor_id=${actorId} and op.idempotency_key=${key}`)).rows[0];
  if(!op)return null;if(op.profileId!==s.profileId||op.manufacturerOrganizationId!==s.manufacturerOrganizationId||op.operatorOrganizationId!==s.operatorOrganizationId
   ||op.action!==action||op.fingerprint!==fingerprint||id!==null&&op.noteId.toLowerCase()!==id.toLowerCase())throw conflict();
  if(!op.valid)throw new Error('Operator note replay lacks immutable correlated audit seal');const receipt=parseResponse(operatorNoteReadSchema,op.receipt,'подтверждение заметки оператора');
  if(receipt.authorId!==actorId||receipt.id!==op.noteId||receipt.profileId!==s.profileId||receipt.operatorOrganizationId!==s.operatorOrganizationId)
   throw new Error('Operator note receipt scope mismatch');return receipt;
 }
}
