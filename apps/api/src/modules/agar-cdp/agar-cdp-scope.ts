import { Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { actorTransaction, isUuid } from '../../common/actor-transaction.js';
import type { AuditService } from '../../common/audit.service.js';
import { policyForTransaction } from '../../common/policy.js';
import { ProblemException } from '../../common/problem.js';
import type { Database } from '../../database/database.module.js';
import type {QueueDb} from '../../database/transaction.js';
import type { AuthUser } from '../auth/auth.types.js';

export type AgarScope = {profileId:string;organizationId:string;organizationName:string;canEdit:boolean};
class AgarDenied extends ProblemException {constructor(){super(403,'forbidden','Нет прав на записи AGAR/CDP.');}}
class AgarMissing extends ProblemException {constructor(){super(404,'not_found','Не найдено');}}
export const agarNotFound=()=>new AgarMissing();
const logger=new Logger('AgarCdp');

/** Fresh staff Class C policy for any canonical manufacturer, independent of visibility or assignment. */
export async function runAgarAction<T>(pool:pg.Pool,audit:AuditService,actor:AuthUser,
 options:{profileId:string;edit:boolean;route:string;ip:string|null},work:(tx:Database,scope:AgarScope,queueDb:QueueDb)=>Promise<T>):Promise<T>{
 const action=options.edit?'imbc_records.edit':'imbc_records.read';
 try{return await actorTransaction(pool,audit,actor,{action,route:options.route,ip:options.ip},async(tx,queueDb)=>{
  const actual=(await tx.execute<{role:AuthUser['role'];organizationId:string;type:string}>(sql`
   select a.role,a.organization_id as "organizationId",o.type from user_accounts a join organizations o on o.id=a.organization_id
   where a.id=${actor.id} and a.state='active' for share of o`)).rows[0];
  if(!actual||actual.role!==actor.role||actual.organizationId!==actor.organizationId||actual.type!=='imbc'
   ||(options.edit?actual.role!=='expert':!['expert','director'].includes(actual.role)))throw new AgarDenied();
  const policy=await policyForTransaction(tx);if(policy.can(actual.role,action,'c_imbc')!=='all')throw new AgarDenied();
  if(!isUuid(options.profileId))throw agarNotFound();
  const scope=(await tx.execute<AgarScope>(sql`select p.id as "profileId",p.organization_id as "organizationId",o.name as "organizationName"
   from manufacturer_profile p join organizations o on o.id=p.organization_id and o.type='manufacturer'
   where p.id=${options.profileId} for no key update of p`)).rows[0];
  if(!scope)throw agarNotFound();return work(tx,{...scope,canEdit:actual.role==='expert'&&policy.can(actual.role,'imbc_records.edit','c_imbc')==='all'},queueDb);
 });}catch(error){
  if(error instanceof AgarDenied||error instanceof AgarMissing)try{await audit.record({userId:actor.id,organizationId:actor.organizationId,
   action,objectType:'route',objectId:options.route,outcome:'denied',ip:options.ip});}catch{logger.warn('AGAR denial audit unavailable');}
  throw error;
 }
}

/** IMBC22 separate own Class A status allowlist; the profile is derived from the persisted manufacturer organization. */
export async function runAgarOwnStatusAction<T>(pool:pg.Pool,audit:AuditService,actor:AuthUser,ip:string|null,
 work:(tx:Database,scope:{profileId:string;organizationId:string})=>Promise<T>):Promise<T>{
 const action='tier.read_products',route='/v1/profiles/own/agar-cdp-statuses';
 try{return await actorTransaction(pool,audit,actor,{action,route,ip},async tx=>{
  const actual=(await tx.execute<{role:AuthUser['role'];organizationId:string;type:string}>(sql`
   select a.role,a.organization_id as "organizationId",o.type from user_accounts a join organizations o on o.id=a.organization_id
   where a.id=${actor.id} and a.state='active' for share of o`)).rows[0];
  if(!actual||actual.role!=='manufacturer'||actual.role!==actor.role||actual.organizationId!==actor.organizationId||actual.type!=='manufacturer'
   ||(await policyForTransaction(tx)).can(actual.role,action,'a_register')!=='own')throw new AgarDenied();
  const scope=(await tx.execute<{profileId:string;organizationId:string}>(sql`select id as "profileId",organization_id as "organizationId"
   from manufacturer_profile where organization_id=${actual.organizationId} for no key update`)).rows[0];
  if(!scope)throw agarNotFound();return work(tx,scope);
 });}catch(error){if(error instanceof AgarDenied||error instanceof AgarMissing)try{await audit.record({userId:actor.id,organizationId:actor.organizationId,
  action,objectType:'route',objectId:route,outcome:'denied',ip});}catch{logger.warn('Own AGAR status denial audit unavailable');}throw error;}
}
