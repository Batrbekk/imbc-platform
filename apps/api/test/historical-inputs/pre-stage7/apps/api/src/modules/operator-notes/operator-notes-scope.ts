import {Logger} from '@nestjs/common';
import {sql} from 'drizzle-orm';
import type pg from 'pg';
import {actorTransaction,isUuid} from '../../common/actor-transaction.js';
import type {AuditService} from '../../common/audit.service.js';
import {policyForTransaction} from '../../common/policy.js';
import {ProblemException} from '../../common/problem.js';
import type {Database} from '../../database/database.module.js';
import type {AuthUser} from '../auth/auth.types.js';
export type OperatorNotesScope={profileId:string;manufacturerOrganizationId:string;operatorOrganizationId:string|null;canWrite:boolean};
class Missing extends ProblemException{constructor(){super(404,'not_found','Не найдено');}}
class Denied extends ProblemException{constructor(){super(403,'forbidden','Нет прав на заметки оператора.');}}
export const operatorNoteMissing=()=>new Missing();
const logger=new Logger('OperatorNotes');
export async function runOperatorNotes<T>(pool:pg.Pool,audit:AuditService,actor:AuthUser,p:string,edit:boolean,route:string,ip:string|null,
 work:(tx:Database,scope:OperatorNotesScope)=>Promise<T>):Promise<T>{
 const action=edit?'operator_notes.write':'operator_notes.read';
 try{return await actorTransaction(pool,audit,actor,{action,route,ip},async tx=>{
  const actual=(await tx.execute<{role:AuthUser['role'];organizationId:string;type:string}>(sql`
   select a.role,a.organization_id as "organizationId",o.type from user_accounts a join organizations o on o.id=a.organization_id
   where a.id=${actor.id} and a.state='active' for share of o`)).rows[0];
  if(!actual||actual.role!==actor.role||actual.organizationId!==actor.organizationId)throw new Denied();
  const policy=await policyForTransaction(tx),operator=actual.role==='operator'&&actual.type==='operator',staff=actual.type==='imbc'&&['expert','director'].includes(actual.role);
  if(operator){if(policy.can(actual.role,action,'d_operator')!=='own'||policy.can(actual.role,'catalog.search','a_register')!=='visible')throw new Denied();}
  else if(!staff||edit||policy.can(actual.role,action,'d_operator')!=='all')throw new Denied();
  if(!isUuid(p))throw operatorNoteMissing();
  const scope=(await tx.execute<{profileId:string;manufacturerOrganizationId:string}>(sql`
   select p.id as "profileId",p.organization_id as "manufacturerOrganizationId" from manufacturer_profile p
   join organizations o on o.id=p.organization_id and o.type='manufacturer' where p.id=${p} for no key update of p`)).rows[0];
  if(!scope)throw operatorNoteMissing();
  if(operator&&!(await tx.execute<{visible:boolean}>(sql`select operator_note_visible_profile(${scope.profileId},${scope.manufacturerOrganizationId}) as visible`)).rows[0]?.visible)
   throw operatorNoteMissing();
  return work(tx,{...scope,operatorOrganizationId:operator?actual.organizationId:null,
   canWrite:operator&&policy.can(actual.role,'operator_notes.write','d_operator')==='own'});
 });}catch(error){if(error instanceof Missing||error instanceof Denied)try{await audit.record({userId:actor.id,organizationId:actor.organizationId,
  action,objectType:'route',objectId:route,outcome:'denied',ip});}catch{logger.warn('Operator note denial audit unavailable');}throw error;}
}
