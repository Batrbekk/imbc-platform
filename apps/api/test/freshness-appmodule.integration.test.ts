import 'reflect-metadata';
import {randomUUID,createHash} from 'node:crypto';
import http from 'node:http';
import {fileURLToPath} from 'node:url';
import {NestFactory} from '@nestjs/core';
import type {NestExpressApplication} from '@nestjs/platform-express';
import pg from 'pg';
import {PgBoss} from 'pg-boss';
import {Redis} from 'ioredis';
import nodemailer from 'nodemailer';
import {afterAll,beforeAll,describe,expect,it,vi} from 'vitest';
import {ROLES,profileFreshnessSchema,profileFreshnessReceiptSchema,profileFreshnessHistorySchema,auditPageSchema,activitySnapshotPageSchema,type Role} from '@imbc/contracts';
import {AppModule} from '../src/app.module.js';
import {configureHttp} from '../src/common/http.js';
import {applyAppRoleGrants} from '../src/database/app-role.js';
import {applyMigrations} from '../src/database/migrator.js';
import {SessionService} from '../src/modules/auth/session.service.js';
import type {AuthContext,AuthUser} from '../src/modules/auth/auth.types.js';
import {ProfileFreshnessController} from '../src/modules/freshness/profile-freshness.controller.js';
import {ProfileFreshnessService} from '../src/modules/freshness/profile-freshness.service.js';
import {ActivityAuditService} from '../src/modules/audit/activity-audit.service.js';
import {WorkerModule} from '../src/worker/worker.module.js';
import {FreshnessWorker} from '../src/modules/freshness/freshness.worker.js';
import {QUEUE} from '../src/infra/infra.module.js';
import {QUEUES} from '../src/jobs/queues.js';
import {FilePublicationReconciliationService} from '../src/modules/site-survey/file-publication-reconciliation.service.js';
import {openTestPool,resetDatabase} from './support/database.js';
import {prepareFreshnessDatabase} from './support/freshness-database.js';
import {assertNativeTestUrl,nativeContext} from './support/native-cohort.js';
import {writeNativeArtifact} from './support/native-artifacts.js';
import {seedSubmissionProfile} from './support/profile-submit.js';
import {createVerifiedFixtureWorkflow} from './support/verified-fixture.js';

describe.skipIf(!process.env.TEST_DATABASE_URL)('Stage7 on whole current AppModule after the exact journal38 upgrade',()=>{
 vi.setConfig({hookTimeout:120000,testTimeout:60000});
 let pool:pg.Pool,app:NestExpressApplication|undefined,s3:http.Server|undefined,boss:PgBoss|undefined,url:string,g:Awaited<ReturnType<typeof seedSubmissionProfile>>,workflow:Awaited<ReturnType<typeof createVerifiedFixtureWorkflow>>|undefined;
 const role='stage7_http_'+randomUUID().replaceAll('-',''),password=randomUUID(),actors={} as Record<Role,AuthUser>,spies:ReturnType<typeof vi.spyOn>[]=[],traces:unknown[]=[],storageCalls:string[]=[],prior:Record<string,string|undefined>={};let created=false;
 const sendMail=vi.fn(async()=>{throw new Error('External SMTP forbidden in Stage7 mounted API proof');});
 async function call(path:string,who:Role|'none'='manufacturer',body?:unknown){
  const r=await fetch(url+'/api'+path,{method:body===undefined?'GET':'POST',headers:{origin:'http://127.0.0.1:3000',...(who==='none'?{}:{cookie:'imbc-session='+who}),...(body===undefined?{}:{'content-type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)});
  const bytes=Buffer.from(await r.arrayBuffer());let data:unknown;try{data=JSON.parse(bytes.toString());}catch{data=bytes.toString();}
  traces.push({path,role:who,status:r.status,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});expect(r.headers.get('cache-control')).toBe('no-store');return {status:r.status,data};
 }
 beforeAll(async()=>{
  assertNativeTestUrl(process.env.TEST_DATABASE_URL);expect(nativeContext().mode).toBe('current');pool=openTestPool();await resetDatabase(pool);const proof=await prepareFreshnessDatabase(pool);expect(proof).toEqual({journalEntries:39,policyRows:80});
  await applyMigrations(pool,fileURLToPath(new URL('../drizzle',import.meta.url)));
  boss=new PgBoss({connectionString:process.env.TEST_DATABASE_URL,schema:'pgboss_auth_test',supervise:false,schedule:false});await boss.start();await boss.createQueue('notify');await boss.stop();boss=undefined;
  await pool.query(`create role ${pg.escapeIdentifier(role)} login password ${pg.escapeLiteral(password)}`);created=true;await applyAppRoleGrants(pool,role);await pool.query(`grant usage on schema pgboss_auth_test to ${pg.escapeIdentifier(role)};grant all on all tables in schema pgboss_auth_test to ${pg.escapeIdentifier(role)};grant all on all sequences in schema pgboss_auth_test to ${pg.escapeIdentifier(role)};grant execute on all functions in schema pgboss_auth_test to ${pg.escapeIdentifier(role)}`);
  g=await seedSubmissionProfile(pool);actors.manufacturer=g.actor;
  const imbc=(await pool.query("select id from organizations where type='imbc'")).rows[0].id;
  for(const r of ROLES.filter(r=>r!=='manufacturer')){
   const org=['expert','director','administrator'].includes(r)?imbc:(await pool.query("insert into organizations(type,name) values('operator',$1) returning id",['Synthetic Stage7 '+r])).rows[0].id;
   const a=(await pool.query("insert into user_accounts(organization_id,role,state,email,locale) values($1,$2,'active',$3,'en') returning id",[org,r,randomUUID()+'@stage7.local'])).rows[0];actors[r]={id:a.id,organizationId:org,organizationType:org===imbc?'imbc':'operator',role:r,email:r+'@stage7.local',fullName:null,locale:'en'};
  }
  s3=http.createServer((req,res)=>{storageCalls.push(req.method+' '+new URL(req.url!,'http://localhost').pathname);if(req.method==='HEAD'){res.writeHead(200,{'x-amz-bucket-region':'us-east-1'});res.end();}else{res.writeHead(404);res.end();}});await new Promise<void>(ok=>s3!.listen(0,'127.0.0.1',ok));
  const restricted=new URL(process.env.TEST_DATABASE_URL!);restricted.username=role;restricted.password=password;
  const vars={NODE_ENV:'test',DEPLOYMENT_ENV:'development',PROCESS_ROLE:'api',LOG_LEVEL:'fatal',DATABASE_URL:restricted.href,PGBOSS_SCHEMA:'pgboss_auth_test',PUBLIC_URL:'http://127.0.0.1:3000',VALKEY_URL:'redis://127.0.0.1:1',S3_ENDPOINT:'http://127.0.0.1:'+(s3.address() as {port:number}).port,S3_REGION:'us-east-1',S3_ACCESS_KEY:'synthetic-local',S3_SECRET_KEY:'synthetic-local',OIDC_ISSUER:'http://127.0.0.1:1/realms/local',OIDC_CLIENT_SECRET:'synthetic-local',KEYCLOAK_ADMIN_CLIENT_SECRET:'synthetic-local',SESSION_SECRET:'synthetic-only-local-secret-32-characters',SMTP_URL:'smtp://127.0.0.1:1',COOKIE_SECURE:'false',DEV_FIXED_OTP_ENABLED:'false',DEV_FIXED_OTP_USER_ID:'',DEV_FIXED_OTP_ACCOUNTS:'[]'};
  for(const [k,v] of Object.entries(vars)){prior[k]=process.env[k];process.env[k]=v;}
  spies.push(vi.spyOn(Redis.prototype,'connect').mockResolvedValue(undefined),vi.spyOn(Redis.prototype,'ping').mockResolvedValue('PONG'),vi.spyOn(Redis.prototype,'get').mockResolvedValue(null),vi.spyOn(Redis.prototype,'set').mockResolvedValue('OK'),vi.spyOn(Redis.prototype,'del').mockResolvedValue(0),vi.spyOn(nodemailer,'createTransport').mockReturnValue({verify:async()=>true,sendMail,close:()=>undefined} as never));
  app=await NestFactory.create<NestExpressApplication>(AppModule,{logger:false,abortOnError:false});spies.push(vi.spyOn(app.get(SessionService),'resolve').mockImplementation(async(token:string|undefined):Promise<AuthContext|null>=>!token||!(ROLES as readonly string[]).includes(token)?null:{sessionId:randomUUID(),mfaPassed:true,responsibilityAccepted:true,user:actors[token as Role]}));configureHttp(app);await app.init();await app.listen(0,'127.0.0.1');url=await app.getUrl();
 });
 afterAll(async()=>{
  await app?.close();await workflow?.close();await boss?.stop();if(pool){if(created)await pool.query(`drop owned by ${pg.escapeIdentifier(role)};drop role ${pg.escapeIdentifier(role)}`);await pool.end();}if(s3)await new Promise<void>(ok=>s3!.close(()=>ok()));for(const spy of spies)spy.mockRestore();for(const [k,v] of Object.entries(prior)){if(v===undefined)delete process.env[k];else process.env[k]=v;}
  expect(sendMail).not.toHaveBeenCalled();writeNativeArtifact('stage7-mounted-http.json',JSON.stringify({boundary:'Actual full AppModule/init/readiness/controller/PG grants/current-policy/native services; synthetic local SessionService+Redis/startupSMTP; signed local S3 HEAD only; no mail provider sends',traces,storageCalls,smtpCalls:sendMail.mock.calls.length},null,2)+'\n');
 });
 it('resolves actual controllers/providers, preserves cutover readiness and manufacturer scoped read under the joined grant policy',async()=>{
  expect(app!.get(ProfileFreshnessController)).toBeInstanceOf(ProfileFreshnessController);expect(app!.get(ProfileFreshnessService)).toBeInstanceOf(ProfileFreshnessService);expect(app!.get(ActivityAuditService)).toBeInstanceOf(ActivityAuditService);expect(app!.get(FilePublicationReconciliationService).isReady()).toBe(true);
  expect((await pool.query('select count(*)::int n from drizzle.__drizzle_migrations')).rows[0].n).toBe(44);expect((await pool.query('select count(*)::int n from policy_rule')).rows[0].n).toBe(83);
  const r=await call('/v1/profiles/own/freshness');expect(r.status).toBe(200);expect(profileFreshnessSchema.parse(r.data)).toMatchObject({profileId:g.profile,organizationId:g.org,state:'active'});
  expect((await call('/v1/profiles/own/freshness','none')).status).toBe(401);for(const r of ROLES.filter(r=>r!=='manufacturer'))expect((await call('/v1/profiles/own/freshness',r)).status).toBe(403);
 });
 it('whole mounted confirmation enforces Verified/current CAS/immutable receipt and fresh role/policy across HTTP; history never leaks after revocation',async()=>{
  let current=profileFreshnessSchema.parse((await call('/v1/profiles/own/freshness')).data);
  const body={operationKey:randomUUID(),generation:current.generation,version:current.version,sectionKind:null};for(const generation of ['x','1.2','9223372036854775808'])expect((await call('/v1/profiles/own/freshness/confirm','manufacturer',{...body,generation})).status).toBe(400);expect((await call('/v1/profiles/own/freshness/confirm','manufacturer',body)).status).toBe(409);
  workflow=await createVerifiedFixtureWorkflow(pool);await workflow.verify(g);await workflow.green(g);
  current=profileFreshnessSchema.parse((await call('/v1/profiles/own/freshness')).data);const valid={...body,generation:current.generation,version:current.version};const r=await call('/v1/profiles/own/freshness/confirm','manufacturer',valid);expect(r.status).toBe(201);const receipt=profileFreshnessReceiptSchema.parse(r.data);expect(receipt.profileId).toBe(g.profile);expect((await call('/v1/profiles/own/freshness/confirm','manufacturer',valid)).data).toEqual(r.data);
  expect((await call('/v1/profiles/own/freshness/confirm','manufacturer',{...valid,operationKey:randomUUID()})).status).toBe(409);
  const h=await call('/v1/profiles/own/freshness/history');expect(h.status).toBe(200);expect(profileFreshnessHistorySchema.parse(h.data).items.some(x=>x.action==='profile.update.confirmation')).toBe(true);
  await pool.query("update user_accounts set state='inactive' where id=$1",[g.actor.id]);expect((await call('/v1/profiles/own/freshness/history')).status).toBe(403);expect((await call('/v1/profiles/own/freshness/confirm','manufacturer',valid)).status).toBe(403);await pool.query("update user_accounts set state='active' where id=$1",[g.actor.id]);
 });
 it('director/admin/expert audit scopes work through real policy; only successful operator company read records company_page_opened after readonly snapshot',async()=>{
  await pool.query("select quarterly_activity_snapshot('week')");const whole=await call('/v1/audit','director');expect(whole.status).toBe(200);expect(auditPageSchema.parse(whole.data).total).toBeGreaterThan(0);
  for(const r of ['manufacturer','observer','operator','expert'] as const)expect((await call('/v1/audit',r)).status).toBe(403);
  expect((await call('/v1/lps/audit','expert')).status).toBe(200);const admin=await call('/v1/audit','administrator');expect(admin.status).toBe(200);expect(auditPageSchema.parse(admin.data).items.every(x=>x.isAccountEvent||x.objectType.startsWith('lps'))).toBe(true);
  const snap=await call('/v1/audit/snapshots','director');expect(snap.status).toBe(200);expect(activitySnapshotPageSchema.parse(snap.data).total).toBeGreaterThan(0);expect((await call('/v1/audit/snapshots','administrator')).status).toBe(403);
  const count=async()=>Number((await pool.query("select count(*) n from audit_entries where action='company_page_opened' and user_id=$1",[actors.operator.id])).rows[0].n),before=await count();
  expect((await call('/v1/catalog/companies/'+g.profile,'operator')).status).toBe(200);expect(await count()).toBe(before+1);expect((await call('/v1/catalog/companies/'+randomUUID(),'operator')).status).toBe(404);expect((await call('/v1/catalog/companies/'+g.profile,'manufacturer')).status).toBe(403);expect(await count()).toBe(before+1);
  const audit=(await pool.query("select * from audit_entries where action='company_page_opened' and user_id=$1 order by at desc limit 1",[actors.operator.id])).rows[0];expect(audit).toMatchObject({object_id:g.profile,user_id:actors.operator.id,outcome:'ok'});
 });
 it('actual WorkerModule bootstrap resolves FreshnessWorker, registers real PG queues and Almaty schedules; captured processing prevents provider side effects',async()=>{
  await app!.close();app=undefined;process.env.PROCESS_ROLE='worker';const captured=new Map<string,(jobs:{data:unknown}[])=>Promise<unknown>>();
  const work=vi.spyOn(PgBoss.prototype,'work').mockImplementation(async(name:string,optionsOrHandler:unknown,handler?:unknown)=>{captured.set(name,(handler??optionsOrHandler) as (jobs:{data:unknown}[])=>Promise<unknown>);return 'captured-handler-'+name;});spies.push(work);
  const ctx=await NestFactory.createApplicationContext(WorkerModule,{logger:false,abortOnError:false});
  try {expect(ctx.get(FreshnessWorker)).toBeInstanceOf(FreshnessWorker);expect(ctx.get(FilePublicationReconciliationService).isReady()).toBe(true);expect(ctx.get(QUEUE)).toBeInstanceOf(PgBoss);
   for(const name of [QUEUES.notify,QUEUES.updateStatus,QUEUES.certificateExpiry,QUEUES.activitySnapshotWeekly,QUEUES.activitySnapshotMonthly])expect(captured.has(name),name).toBe(true);
   const schedules=(await pool.query('select name,cron,timezone from pgboss_auth_test.schedule where name=any($1)',[[QUEUES.certificateExpiry,QUEUES.activitySnapshotWeekly,QUEUES.activitySnapshotMonthly]])).rows;expect(schedules).toHaveLength(3);expect(schedules.every(x=>x.timezone==='Asia/Almaty')).toBe(true);expect(schedules.find(x=>x.name===QUEUES.certificateExpiry).cron).toBe('* * * * *');
   expect(await captured.get(QUEUES.notify)!([{data:{rule:'NOT-12'}}])).toMatchObject({state:'refused',sent:0});
   traces.push({boundary:'Actual WorkerModule DI/bootstrap, PG queues/schedules and freshness notify routing; work processing deliberately captured, no external provider jobs executed',registeredQueues:[...captured.keys()].sort(),schedules});
  }finally {await ctx.close();}
 });

});
