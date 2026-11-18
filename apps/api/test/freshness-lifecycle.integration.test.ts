import 'reflect-metadata';
import {randomUUID} from 'node:crypto';
import {drizzle} from 'drizzle-orm/node-postgres';
import pg from 'pg';
import {beforeAll,afterAll,afterEach,describe,it,expect,vi} from 'vitest';
import {ROLES,SECTION_KINDS} from '@imbc/contracts';
import {AuditService} from '../src/common/audit.service.js';
import type {Database} from '../src/database/database.module.js';
import {applyAppRoleGrants} from '../src/database/app-role.js';
import type {AuthUser} from '../src/modules/auth/auth.types.js';
import {ProfileFreshnessService} from '../src/modules/freshness/profile-freshness.service.js';
import {openTestPool,resetDatabase} from './support/database.js';
import {assertNativeTestUrl,nativeContext} from './support/native-cohort.js';
import {prepareFreshnessDatabase} from './support/freshness-database.js';
import {MailService} from '../src/mail/mail.service.js';
import type {Transporter} from 'nodemailer';
import type {Env} from '../src/config/env.js';
import type {PgBoss} from 'pg-boss';
import {FreshnessWorker} from '../src/modules/freshness/freshness.worker.js';
import {ActivityAuditService} from '../src/modules/audit/activity-audit.service.js';
import {ProfileFreshnessController} from '../src/modules/freshness/profile-freshness.controller.js';
import {startHttp} from './support/http.js';
import {reconcileFreshnessMail} from '../src/modules/freshness/reconcile-mail.cli.js';
import * as schema from '../src/database/schema/index.js';
describe.skipIf(!process.env.TEST_DATABASE_URL)('Stage7 canonical lifecycle actual restricted PG',()=>{
 vi.setConfig({hookTimeout:120000,testTimeout:30000});
 let pool:pg.Pool,appPool:pg.Pool,service:ProfileFreshnessService,db:Database;
 let roleCreated=false;
 const role='freshness_'+randomUUID().replaceAll('-','').slice(0,16);
 async function clock(at:string){await pool.query(`CREATE OR REPLACE FUNCTION quarterly_clock() RETURNS timestamptz LANGUAGE sql VOLATILE AS $$ SELECT '${at}'::timestamptz $$`);}
 async function profile(created='2024-01-31T08:00:00Z'){
  const org=(await pool.query("insert into organizations(type,name) values('manufacturer','Lifecycle synthetic') returning id")).rows[0].id as string;
  const p=(await pool.query("insert into manufacturer_profile(organization_id,created_at,registered_at) values($1,$2,$2) returning id",[org,created])).rows[0].id as string;
  const a=(await pool.query("insert into user_accounts(organization_id,role,state,email,locale) values($1,'manufacturer','active',$2,'en') returning id",[org,randomUUID()+'@freshness.local'])).rows[0].id as string;
  const actor:AuthUser={id:a,organizationId:org,organizationType:'manufacturer',role:'manufacturer',email:'owner@freshness.local',fullName:null,locale:'en'};
  return {id:p,org,actor};
 }
 beforeAll(async()=>{
  assertNativeTestUrl(process.env.TEST_DATABASE_URL);expect(nativeContext().mode).toBe('current');pool=openTestPool();await resetDatabase(pool);
  const prepared=await prepareFreshnessDatabase(pool);expect(prepared).toEqual({journalEntries:39,policyRows:80});
  await pool.query(`CREATE ROLE "${role}" LOGIN PASSWORD 'local-fixture-only'`);roleCreated=true;await applyAppRoleGrants(pool,role);
  const u=new URL(process.env.TEST_DATABASE_URL!);u.username=role;u.password='local-fixture-only';appPool=new pg.Pool({connectionString:u.toString(),max:6});
  db=drizzle(appPool,{schema}) as Database; service=new ProfileFreshnessService(appPool,new AuditService(db));
 });
 afterEach(async()=>{await pool.query("update quarterly_notice_outbox set state='obsolete' where state='pending'");await pool.query("update quarterly_mail_attempt set disposition='cancelled' where disposition<>'cancelled'");});
 const env={PUBLIC_URL:'https://freshness.local',MAIL_FROM:'IMBC <noreply@freshness.local>',SMTP_URL:'smtp://127.0.0.1:1'} as Env;
 function worker(sendMail:Transporter['sendMail']) {
  const mail=new MailService({sendMail} as Transporter,env,db),original=mail.sendCurrent.bind(mail);
  vi.spyOn(mail,'sendCurrent').mockImplementation(async(...args)=>{try{return await original(...args);}catch(error){
   let cause=error as {cause?:unknown;code?:string;message?:string};while(cause.cause)cause=cause.cause as typeof cause;
   console.error('Stage7 test mail failure:',cause.code??'no-code',cause.message?.split('\n')[0]);throw error;
  }});
  return new FreshnessWorker(appPool,db,{send:vi.fn().mockResolvedValue('local-only-queue')} as unknown as PgBoss,mail,env);
 }

 async function tick(p:string){await appPool.query('select quarterly_tick($1)',[p]);}
 async function notice(p:string){return (await pool.query('select *,generation::text,quarter_on::text from quarterly_notice_outbox where profile_id=$1 and state=\'pending\' order by created_at,id desc',[p])).rows[0];}
 function job(n:Record<string,string>){return {rule:n.kind==='quarter_notice'?'NOT-12':n.kind==='second_notice'?'NOT-15':'NOT-16',eventKey:'freshness:'+n.id,profileId:n.profile_id,organizationId:n.organization_id,related:{type:'quarterly_notice',id:n.id},params:{schema:'freshness-v1',generation:n.generation}};}
 async function verified(){const p=await profile();await pool.query("update manufacturer_profile set status='verified' where id=$1",[p.id]);return p;}
 async function focal(p:{id:string;org:string},email:string){
  const section=(await pool.query("select id,working_revision_id from profile_section where profile_id=$1 and kind='contacts'",[p.id])).rows[0];
  await pool.query('insert into contact(section_revision_id,organization_id,email,is_focal_point) values($1,$2,$3,true)',[section.working_revision_id,p.org,email]);
 }
 async function accepted(m:Record<string,string>,n:Record<string,string>){await pool.query("insert into notification(rule_code,recipient_email,language,dedup_key,related_object_type,related_object_id,sent_at) values($1,$2,'en',$3,'quarterly_notice',$4,quarterly_clock()) on conflict do nothing",[job(n).rule,m.recipient_key,job(n).rule+'\n'+job(n).eventKey+'\n'+m.recipient_key,n.id]);await appPool.query('select quarterly_accept_delivery($1)',[m.id]);}
 afterAll(async()=>{await appPool?.end();if(pool){if(roleCreated)await pool.query(`DROP OWNED BY "${role}";DROP ROLE "${role}"`);await pool.end();}});
 it('starts anchor on profile creation and does not mail Draft',async()=>{
  await clock('2024-04-30T08:00:00Z');const p=await profile();const s=await service.read(p.actor);expect(s.anchorOn).toBe('2024-01-31');expect(s.currentQuarterOn).toBe('2024-04-30');
  await appPool.query('select quarterly_tick($1)',[p.id]);expect((await pool.query('select count(*)::int n from quarterly_notice_outbox where profile_id=$1',[p.id])).rows[0].n).toBe(0);
 });
 it('hidden Verified is eligible and time alone never removes Verified',async()=>{
  await clock('2024-05-09T08:00:00Z');const p=await profile();await pool.query("update manufacturer_profile set status='verified' where id=$1",[p.id]);
  await appPool.query('select quarterly_tick($1)',[p.id]);expect((await pool.query('select kind from quarterly_notice_outbox where profile_id=$1',[p.id])).rows.map(x=>x.kind)).toEqual(['quarter_notice']);
  expect((await pool.query('select status from manufacturer_profile where id=$1',[p.id])).rows[0].status).toBe('verified');
 });
 it('one current confirmation resets anchor, preserves immutable receipt and rejects changed replay',async()=>{
  await clock('2024-05-10T08:00:00Z');const p=await profile();await pool.query("update manufacturer_profile set status='verified' where id=$1",[p.id]);
  const s=await service.read(p.actor),input={operationKey:randomUUID(),expectedAccountId:s.accountId,expectedOrganizationId:s.organizationId,expectedProfileId:s.profileId,generation:s.generation,version:s.version,sectionKind:null};
  const r=await service.confirm(p.actor,input);expect(r.state.anchorOn).toBe('2024-05-10');expect(r.state.currentQuarterOn).toBe('2024-08-10');expect(await service.confirm(p.actor,input)).toEqual(r);
  await expect(service.confirm(p.actor,{...input,sectionKind:'products'})).rejects.toMatchObject({code:'quarterly_operation_conflict'});
  expect((await pool.query('select count(*)::int n from update_confirmation where profile_id=$1',[p.id])).rows[0].n).toBe(1);
 });
 it('uses exact calendar quarter and actual completed send day, no delayed catch-up',async()=>{
  const p=await verified();await clock('2024-04-29T18:59:59Z');await tick(p.id);expect(await notice(p.id)).toBeUndefined();
  await clock('2024-04-29T19:00:00Z');await tick(p.id);const n=await notice(p.id);expect(String(n.quarter_on)).toBe('2024-04-30');
  await clock('2024-05-10T08:00:00Z');const w=worker(vi.fn().mockResolvedValue({accepted:['local']}));expect(await w.runJob(job(n))).toMatchObject({state:'sent',sent:1});
  expect((await service.read(p.actor)).responseDueOn).toBe('2024-05-17');
  await clock('2024-05-16T08:00:00Z');await tick(p.id);expect((await service.read(p.actor)).state).toBe('active');
  await clock('2024-05-17T08:00:00Z');await tick(p.id);expect(await service.read(p.actor)).toMatchObject({state:'outdated',missedQuarters:1,currentQuarterOn:'2024-07-31'});
  expect((await pool.query('select status from manufacturer_profile where id=$1',[p.id])).rows[0].status).toBe('verified');
  await clock('2025-02-01T08:00:00Z');await tick(p.id);expect((await service.read(p.actor)).state).toBe('outdated');
  expect((await notice(p.id)).kind).toBe('second_notice');
 });
 it('becomes unresponsive only after second logical notice and seven separate sections restore active',async()=>{
  await clock('2024-04-30T08:00:00Z');const p=await verified();await tick(p.id);const w=worker(vi.fn().mockResolvedValue({}));await w.runJob(job(await notice(p.id)));
  await clock('2024-05-07T08:00:00Z');await tick(p.id);await clock('2024-07-31T08:00:00Z');await tick(p.id);await w.runJob(job(await notice(p.id)));
  await clock('2024-08-06T08:00:00Z');await tick(p.id);expect((await service.read(p.actor)).state).toBe('outdated');
  await clock('2024-08-07T08:00:00Z');await tick(p.id);expect((await service.read(p.actor)).state).toBe('unresponsive');expect((await notice(p.id)).kind).toBe('unresponsive_notice');
  for(const k of SECTION_KINDS) await pool.query('insert into profile_section(profile_id,organization_id,kind) values($1,$2,$3) on conflict(profile_id,kind) do nothing',[p.id,p.org,k]);
  let s=await service.read(p.actor);await expect(service.confirm(p.actor,{operationKey:randomUUID(),expectedAccountId:s.accountId,expectedOrganizationId:s.organizationId,expectedProfileId:s.profileId,generation:s.generation,version:s.version,sectionKind:null})).rejects.toMatchObject({code:'quarterly_confirmation_kind'});
  for(const [i,k] of SECTION_KINDS.entries()){s=await service.read(p.actor);const r=await service.confirm(p.actor,{operationKey:randomUUID(),expectedAccountId:s.accountId,expectedOrganizationId:s.organizationId,expectedProfileId:s.profileId,generation:s.generation,version:s.version,sectionKind:k});expect(r.state.state).toBe(i===6?'active':'unresponsive');}
  expect((await service.read(p.actor)).anchorOn).toBe('2024-08-07');expect((await service.history(p.actor,{offset:0,limit:100})).items.filter(x=>x.action==='profile.update.confirmation')).toHaveLength(7);
 });
 it('reserves a whole deduplicated fanout, completes on the last accepted day and retains immutable parts',async()=>{
  await clock('2024-04-30T08:00:00Z');const p=await verified();await focal(p,'second@freshness.local');await tick(p.id);const n=await notice(p.id);
  const m=(await appPool.query('select * from quarterly_reserve($1)',[n.id])).rows;expect(m).toHaveLength(2);
  await accepted(m[0],n);expect((await service.read(p.actor)).responseDueOn).toBeNull();
  await clock('2024-05-02T08:00:00Z');await accepted(m[1],n);expect((await service.read(p.actor)).responseDueOn).toBe('2024-05-09');
  await accepted(m[0],n);expect((await pool.query('select count(*)::int n from update_status_event where profile_id=$1',[p.id])).rows[0].n).toBe(1);
 });
 it('enforces 50 physical emails/day and reserves the complete account+focal fanout on the next available day',async()=>{
  await clock('2024-04-30T08:00:00Z');
  for(let i=0;i<49;i++){const p=await verified();await tick(p.id);const n=await notice(p.id),m=(await appPool.query('select * from quarterly_reserve($1)',[n.id])).rows;expect(m).toHaveLength(1);await accepted(m[0],n);}
  const p=await verified();await focal(p,'quota-focal@freshness.local');await tick(p.id);const n=await notice(p.id);
  // One slot remains, but the logical notice needs two addresses. It cannot send a partial fanout.
  expect((await appPool.query('select * from quarterly_reserve($1)',[n.id])).rows).toHaveLength(0);
  await clock('2024-05-01T08:00:00Z');const m=(await appPool.query('select * from quarterly_reserve($1)',[n.id])).rows;expect(m).toHaveLength(2);
  for(const x of m)await accepted(x,n);expect((await service.read(p.actor)).responseDueOn).toBe('2024-05-08');
 });
 it('unknown SMTP ACK is held across days and never retried as unsent; explicit journal reconciliation repairs once',async()=>{
  await clock('2024-04-30T08:00:00Z');const p=await verified();await tick(p.id);const n=await notice(p.id),send=vi.fn().mockRejectedValue(new Error('unknown ACK'));
  const w=worker(send);expect(await w.runJob(job(n))).toMatchObject({held:1});const m=(await pool.query('select * from quarterly_mail_attempt where outbox_id=$1',[n.id])).rows[0];
  expect(m.disposition).toBe('uncertain');expect(await reconcileFreshnessMail(appPool,'quarterly',m.id)).toBe(false);
  await clock('2024-05-02T08:00:00Z');await w.runJob(job(n));expect(send).toHaveBeenCalledTimes(1);
  await accepted(m,n);expect(await reconcileFreshnessMail(appPool,'quarterly',m.id)).toBe(true);expect((await service.read(p.actor)).responseDueOn).toBe('2024-05-09');
 });
 it('known negative SMTP response permits retry; lost journal-completion ACK recovers without SMTP resend',async()=>{
  await clock('2024-04-30T08:00:00Z');const p=await verified();await tick(p.id);const n=await notice(p.id),send=vi.fn().mockRejectedValueOnce(Object.assign(new Error('refused'),{responseCode:550})).mockResolvedValue({});
  const w=worker(send);await w.runJob(job(n));expect((await pool.query('select disposition from quarterly_mail_attempt where outbox_id=$1',[n.id])).rows[0].disposition).toBe('rejected');
  expect(await w.runJob(job(n))).toMatchObject({sent:1,state:'sent'});await w.runJob(job(n));expect(send).toHaveBeenCalledTimes(2);
 });
 it('captures accepted timestamp after SMTP crossing Almaty midnight',async()=>{
  await clock('2024-04-30T18:59:59Z');const p=await verified();await tick(p.id);const n=await notice(p.id);
  const send=vi.fn().mockImplementation(async()=>{await clock('2024-04-30T19:00:01Z');return {};});await worker(send).runJob(job(n));
  expect((await service.read(p.actor)).responseDueOn).toBe('2024-05-08');expect((await pool.query("select (sent_at at time zone 'Asia/Almaty')::date::text as local_day from notification where related_object_id=$1",[n.id])).rows[0].local_day).toBe('2024-05-01');
 });
 it('concurrent dispatch CAS owns one attempt and reset obsoletes stale jobs/current tokens',async()=>{
  await clock('2024-04-30T08:00:00Z');const p=await verified();await tick(p.id);const n=await notice(p.id),m=(await appPool.query('select * from quarterly_reserve($1)',[n.id])).rows[0],token=randomUUID();
  const outcomes=await Promise.all([appPool.query('select quarterly_start_attempt($1,$2) value',[m.id,token]),appPool.query('select quarterly_start_attempt($1,$2) value',[m.id,randomUUID()])]);
  expect(outcomes.map(x=>x.rows[0].value).sort()).toEqual([false,true]);const s=await service.read(p.actor);await service.confirm(p.actor,{operationKey:randomUUID(),expectedAccountId:s.accountId,expectedOrganizationId:s.organizationId,expectedProfileId:s.profileId,generation:s.generation,version:s.version,sectionKind:null});
  expect((await appPool.query('select quarterly_delivery_guard($1,$2) value',[m.id,token])).rows[0].value).toBe(false);
  await accepted(m,n);expect((await service.read(p.actor)).responseDueOn).toBeNull();expect(await worker(vi.fn()).runJob(job(n))).toMatchObject({sent:0});
 });
 it('same-version confirmation race produces one immutable receipt and CAS refusal',async()=>{
  await clock('2024-04-30T08:00:00Z');const p=await verified(),s=await service.read(p.actor);const input={expectedAccountId:s.accountId,expectedOrganizationId:s.organizationId,expectedProfileId:s.profileId,generation:s.generation,version:s.version,sectionKind:null};
  const result=await Promise.allSettled([service.confirm(p.actor,{...input,operationKey:randomUUID()}),service.confirm(p.actor,{...input,operationKey:randomUUID()})]);
  expect(result.filter(x=>x.status==='fulfilled')).toHaveLength(1);expect((await pool.query('select count(*)::int n from update_confirmation where profile_id=$1',[p.id])).rows[0].n).toBe(1);
 });
 it('HTTP uses current six-role policy, rejects invalid fields and deactivated manufacturer without private history leakage',async()=>{
  await clock('2024-04-30T08:00:00Z');const p=await verified();const h=await startHttp({controllers:[ProfileFreshnessController],providers:[{provide:ProfileFreshnessService,useValue:service}],actors:{manufacturer:p.actor}});
  try{expect((await h.get('/api/v1/profiles/own/freshness','manufacturer')).status).toBe(200);
   for(const r of ROLES.filter(x=>x!=='manufacturer'))expect((await h.get('/api/v1/profiles/own/freshness',r)).status).toBeGreaterThanOrEqual(403);
   expect((await h.send('POST','/api/v1/profiles/own/freshness/confirm','manufacturer',{operationKey:randomUUID(),generation:'1',version:1,sectionKind:null,authorId:p.actor.id})).status).toBe(400);
   await pool.query("update user_accounts set state='inactive' where id=$1",[p.actor.id]);expect((await h.get('/api/v1/profiles/own/freshness/history','manufacturer')).status).toBe(403);
  }finally{await h.close();}
 });
 it('native application role cannot rewrite snapshots, receipts or normalized status',async()=>{
  await clock('2024-04-30T08:00:00Z');const p=await verified(),s=await service.read(p.actor);await service.confirm(p.actor,{operationKey:randomUUID(),expectedAccountId:s.accountId,expectedOrganizationId:s.organizationId,expectedProfileId:s.profileId,generation:s.generation,version:s.version,sectionKind:null});
  await expect(appPool.query("update profile_update_status set state='unresponsive' where profile_id=$1",[p.id])).rejects.toMatchObject({code:'42501'});
  await expect(pool.query("update update_confirmation set confirmed_at=clock_timestamp() where profile_id=$1",[p.id])).rejects.toMatchObject({code:'23514'});
  await expect(appPool.query('select quarterly_accepted_review($1,$2)',[randomUUID(),randomUUID()])).rejects.toBeDefined();
 });
 it('snapshot is normalized/idempotent and scoped audit excludes manufacturer evidence for administrator/SME',async()=>{
  await clock('2024-05-06T08:00:00Z');const p=await verified();const imbc=(await pool.query("select id from organizations where type='imbc'")).rows[0].id;
  const make=async(role:string)=>{const a=(await pool.query("insert into user_accounts(organization_id,role,state,email,locale) values($1,$2,'active',$3,'en') returning id",[imbc,role,randomUUID()+'@audit.local'])).rows[0];return {...p.actor,id:a.id,organizationId:imbc,organizationType:'imbc',role} as AuthUser;};
  const director=await make('director'),admin=await make('administrator'),expert=await make('expert'),audit=new ActivityAuditService(appPool,new AuditService(db));
  const a=await appPool.query("select quarterly_activity_snapshot('week') id"),b=await appPool.query("select quarterly_activity_snapshot('week') id");expect(a.rows[0].id).toBe(b.rows[0].id);
  const q={offset:0,limit:100};expect((await audit.snapshots(director,q)).items).toHaveLength(1);await expect(audit.snapshots(admin,q)).rejects.toMatchObject({code:'forbidden'});
  await pool.query("insert into audit_entries(action,object_type,object_id,organization_id,diff) values('fixture.private','manufacturer_profile',$1,$2,'{}')",[p.id,p.org]);
  expect((await audit.list(director,{...q,action:'fixture.private'})).items).toHaveLength(1);expect((await audit.list(admin,{...q,action:'fixture.private'})).items).toHaveLength(0);await expect(audit.list(expert,q)).rejects.toMatchObject({code:'forbidden'});
  await pool.query("insert into audit_entries(action,object_type,object_id,diff) values('lps.read','route','/api/v1/lps/companies','{}')");expect((await audit.list(expert,{...q,action:'lps.read'},true)).items).toHaveLength(1);
  await expect(appPool.query('delete from activity_snapshot')).rejects.toMatchObject({code:'42501'});
 });

 it('an older unknown SMTP result remains charged and held but never blocks a later profile from its available next-day budget',async()=>{
  await clock('2024-04-30T08:00:00Z');const first=await verified();await tick(first.id);const old=await notice(first.id);
  await clock('2024-04-30T08:00:01Z');const later=await verified();await tick(later.id);const next=await notice(later.id);
  const unknown=vi.fn().mockRejectedValue(new Error('unknown earlier ACK'));expect(await worker(unknown).runJob(job(old))).toMatchObject({sent:0,held:1,state:'pending'});
  await clock('2024-05-01T08:00:00Z');const send=vi.fn().mockResolvedValue({});expect(await worker(send).runJob(job(next))).toMatchObject({sent:1,state:'sent'});
  expect(send).toHaveBeenCalledTimes(1);expect(unknown).toHaveBeenCalledTimes(1);expect((await pool.query('select disposition from quarterly_mail_attempt where outbox_id=$1',[old.id])).rows[0].disposition).toBe('uncertain');
  expect((await service.read(first.actor)).responseDueOn).toBeNull();expect((await service.read(later.actor)).responseDueOn).toBe('2024-05-08');
 });

 it('a profile-lock wait crossing Almaty midnight cannot reserve under the previous day mutex; a fresh retry owns the actual day',async()=>{
  await pool.query("create table stage7_fixture_clock(at timestamptz not null);insert into stage7_fixture_clock values('2024-04-30T18:59:59Z');create or replace function quarterly_clock() returns timestamptz language sql volatile security definer set search_path=pg_catalog,public as $$ select at from stage7_fixture_clock $$");const p=await verified();await tick(p.id);const n=await notice(p.id),blocker=await pool.connect();await blocker.query('BEGIN');await blocker.query('select id from manufacturer_profile where id=$1 for no key update',[p.id]);
  const pending=appPool.query('select * from quarterly_reserve($1)',[n.id]);
  try{await vi.waitFor(async()=>{expect((await pool.query("select count(*)::int n from pg_stat_activity where datname=current_database() and query like 'select * from quarterly_reserve%' and wait_event_type='Lock'")).rows[0].n).toBeGreaterThan(0);},{timeout:5000});await pool.query("update stage7_fixture_clock set at='2024-04-30T19:00:01Z'");}
  finally{await blocker.query('ROLLBACK');blocker.release();}
  expect((await pending).rows).toHaveLength(0);expect((await pool.query('select count(*)::int n from quarterly_mail_attempt where outbox_id=$1',[n.id])).rows[0].n).toBe(0);
  const fresh=(await appPool.query('select id,local_day::text from quarterly_reserve($1)',[n.id])).rows;expect(fresh).toHaveLength(1);expect(fresh[0].local_day).toBe('2024-05-01');
 });

});
