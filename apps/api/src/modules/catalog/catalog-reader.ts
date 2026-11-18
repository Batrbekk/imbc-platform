import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from '../../database/schema/index.js';
import { type AuthUser } from '../auth/auth.types.js';
import { type PolicyAction, type Scope } from '@imbc/contracts';
import { sql } from 'drizzle-orm';
import type { Database } from '../../database/database.module.js';
import { policyForTransaction, type PolicyEngine } from '../../common/policy.js';
import { ProblemException } from '../../common/problem.js';
import { sqlState,lockWaitExceeded } from '../../database/lock-waits.js';
import { boundLockWaits } from '../../database/lock-waits.js';
import type { AuditService } from '../../common/audit.service.js';
const confirmedCatalogRollbacks=new WeakSet<object>();
export const catalogSnapshotWasRolledBack=(error:unknown)=>typeof error==='object'&&error!==null&&confirmedCatalogRollbacks.has(error);
const denied=()=>new ProblemException(403,'forbidden','Нет прав на это действие');
/** Persisted identity plus policy are read under locks in one snapshot, including response totals. */
export async function authorizeCatalogReader(tx:Database,actor:AuthUser,action:PolicyAction):Promise<{policy:PolicyEngine;scope:Scope}>{
  await boundLockWaits(tx);
  const current=(await tx.execute<{role:string;organizationId:string;type:string}>(sql`
    select a.role,a.organization_id as "organizationId",o.type from user_accounts a join organizations o on o.id=a.organization_id
    where a.id=${actor.id} and a.state='active' for share of a,o`)).rows[0];
  if(!current||current.role!==actor.role||current.organizationId!==actor.organizationId||current.type!==actor.organizationType||
    current.type!==(actor.role==='operator'||actor.role==='observer'?actor.role:'imbc'))throw denied();

  const policy=await policyForTransaction(tx),scope=policy.can(actor.role,action);
  if(!scope)throw denied();
  return {policy,scope};
}
/** A session lock precedes BEGIN, so a waited release cannot leave an old repeatable-read policy snapshot. */
export async function catalogPolicySnapshot<T>(db:Database,run:(tx:Database)=>Promise<T>):Promise<T>{
  const pool=(db as Database&{$client?:pg.Pool}).$client;
  if(!pool?.connect)return db.transaction(raw=>run(raw as unknown as Database),{isolationLevel:'repeatable read'});
  const client=await pool.connect();let broken:Error|undefined,locked=false,helper=false,callbackFailed=false;
  try{
    await client.query("SET statement_timeout='5s'");
    helper=(await client.query("select to_regprocedure('catalog_acquire_policy_snapshot_lock()') is not null as present")).rows[0]?.present===true;
    await client.query(helper?'select catalog_acquire_policy_snapshot_lock()':'select pg_advisory_lock_shared(19761118,40)');locked=true;
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    let value:T;try{value=await run(drizzle(client,{schema,casing:'snake_case'}) as Database);}catch(error){callbackFailed=true;throw error;}
    await client.query('COMMIT');return value;
  }catch(error){let rollbackSucceeded=false;await client.query('ROLLBACK').then(()=>{rollbackSucceeded=true;}).catch(e=>{broken=e instanceof Error?e:new Error('Rollback failed');});if(callbackFailed&&rollbackSucceeded&&typeof error==='object'&&error!==null)confirmedCatalogRollbacks.add(error);throw error;}
  finally{
    if(locked)await client.query(helper?'select catalog_release_policy_snapshot_lock()':'select pg_advisory_unlock_shared(19761118,40)').catch(e=>{broken=e instanceof Error?e:new Error('Policy lock release failed');});
    await client.query('RESET statement_timeout').catch(e=>{broken=e instanceof Error?e:new Error('Timeout reset failed');});
    client.release(broken);
  }
}
export async function catalogSnapshot<T>(db:Database,audit:AuditService,actor:AuthUser|undefined,action:PolicyAction,route:string,
  run:(tx:Database,auth:{policy:PolicyEngine;scope:Scope}|null)=>Promise<T>):Promise<T>{
  try{return await catalogPolicySnapshot(db,async tx=>{
    return run(tx,actor?await authorizeCatalogReader(tx,actor,action):null);
  });}catch(error){
    if(lockWaitExceeded(error)||sqlState(error)==='40001'||sqlState(error)==='40P01')throw new ProblemException(503,'busy','Данные изменились во время чтения. Повторите запрос.');
    if(actor&&error instanceof ProblemException&&error.getStatus()===403)await audit.record({userId:actor.id,organizationId:actor.organizationId,
      action,objectType:'route',objectId:route,outcome:'denied'}).catch(()=>undefined);
    throw error;
  }
}
