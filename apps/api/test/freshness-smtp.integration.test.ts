import 'reflect-metadata';
import {randomUUID} from 'node:crypto';
import {drizzle} from 'drizzle-orm/node-postgres';
import pg from 'pg';
import type {PgBoss} from 'pg-boss';
import nodemailer from 'nodemailer';
import {afterAll,beforeAll,describe,expect,it,vi} from 'vitest';
import {AuditService} from '../src/common/audit.service.js';
import {applyAppRoleGrants} from '../src/database/app-role.js';
import type {Database} from '../src/database/database.module.js';
import type {Env} from '../src/config/env.js';
import * as s from '../src/database/schema/index.js';
import {MailService} from '../src/mail/mail.service.js';
import {FreshnessWorker} from '../src/modules/freshness/freshness.worker.js';
import {ProfileFreshnessService} from '../src/modules/freshness/profile-freshness.service.js';
import {ProfileSectionsService} from '../src/modules/profiles/profile-sections.service.js';
import type {CertificatesWrite} from '@imbc/contracts';
import {assertNativeMailpit,assertNativeTestUrl,nativeContext} from './support/native-cohort.js';
import {migrateThrough,openTestPool,resetDatabase} from './support/database.js';
import {prepareFreshnessDatabase} from './support/freshness-database.js';
import {seedSubmissionProfile,submissionHandlers} from './support/profile-submit.js';

describe.skipIf(!process.env.TEST_DATABASE_URL||!process.env.SURVEY_NOTICE_TEST_SMTP_URL)('Stage7 actual captured local Mailpit delivery',()=>{
 vi.setConfig({hookTimeout:120000,testTimeout:60000});let pool:pg.Pool,app:pg.Pool,worker:FreshnessWorker,editor:ProfileSectionsService,fresh:ProfileFreshnessService,mailer:ReturnType<typeof nodemailer.createTransport>,http:string;
 let roleCreated=false;
 const role='stage7_smtp_'+randomUUID().replaceAll('-','').slice(0,16),sentJobs:unknown[]=[];
 async function clock(at:string){await pool.query(`create or replace function quarterly_clock() returns timestamptz language sql volatile as $$ select '${at}'::timestamptz $$`);}
 beforeAll(async()=>{assertNativeTestUrl(process.env.TEST_DATABASE_URL);expect(nativeContext().mode).toBe('smtp');const smtp=assertNativeMailpit(process.env.SURVEY_NOTICE_TEST_SMTP_URL,'smtp');http=assertNativeMailpit(process.env.SURVEY_NOTICE_TEST_MAILPIT_URL,'http');pool=openTestPool();await resetDatabase(pool);await prepareFreshnessDatabase(pool,'smtp');
  // Keep the historical upgrade proof, then exercise today's profile handlers and mail worker against today's schema.
  await migrateThrough(pool);
  await pool.query(`create role "${role}" nologin`);roleCreated=true;await applyAppRoleGrants(pool,role);app=new pg.Pool({connectionString:process.env.TEST_DATABASE_URL,options:`-c role=${role}`,max:6});const db=drizzle(app,{schema:s}) as Database,audit=new AuditService(db),env={SMTP_URL:smtp,MAIL_FROM:'IMBC <noreply@stage7.local>',PUBLIC_URL:'https://stage7.local'} as Env;
  mailer=nodemailer.createTransport(smtp);await mailer.verify();worker=new FreshnessWorker(app,db,{send:vi.fn().mockImplementation(async(_q,data)=>{sentJobs.push(data);return randomUUID();})} as unknown as PgBoss,new MailService(mailer,env,db),env);editor=new ProfileSectionsService(app,audit,submissionHandlers());fresh=new ProfileFreshnessService(app,audit);
 });
 afterAll(async()=>{mailer?.close();await app?.end();if(pool){if(roleCreated)await pool.query(`drop owned by "${role}";drop role "${role}"`);await pool.end();}});
 async function inbox(){const r=await fetch(http+'/api/v1/messages');expect(r.status).toBe(200);return await r.json() as {total:number;messages:{ID:string;To:{Address:string}[];Subject:string}[]};}
 it('actual NOT12 sends one account/focal email each, records accepted journal and starts common grace after SMTP',async()=>{
  await clock('2027-04-30T08:00:00Z');const g=await seedSubmissionProfile(pool);await pool.query("select quarterly_reset($1,$2,'fixture.anchor','2027-01-31T08:00:00Z')",[g.profile,g.actor.id]);await pool.query("update manufacturer_profile set status='verified' where id=$1",[g.profile]);await app.query('select quarterly_tick($1)',[g.profile]);
  const n=(await pool.query("select *,generation::text from quarterly_notice_outbox where profile_id=$1 and state='pending'",[g.profile])).rows[0],job={rule:'NOT-12',eventKey:'freshness:'+n.id,profileId:g.profile,organizationId:g.org,related:{type:'quarterly_notice',id:n.id},params:{schema:'freshness-v1',generation:n.generation}};
  expect(await worker.runJob(job)).toMatchObject({sent:2,state:'sent'});expect((await fresh.read(g.actor)).responseDueOn).toBe('2027-05-07');const list=await inbox();expect(list.total).toBe(2);expect(new Set(list.messages.flatMap(m=>m.To.map(t=>t.Address)))).toEqual(new Set([g.actor.email,'focal@submit.local']));
  expect((await pool.query('select count(*)::int n from notification where related_object_id=$1',[n.id])).rows[0].n).toBe(2);expect(await worker.runJob(job)).toMatchObject({sent:0});expect((await inbox()).total).toBe(2);
 });
 it('actual NOT06 batches cross-profile IMBC notice once/day, exact schedule/thresholds and all-role exclusions',async()=>{
  await clock('2027-01-10T08:00:00Z');const imbc=(await pool.query("select id from organizations where type='imbc'")).rows[0].id;await pool.query("update organizations set notification_mailbox='certificate-batch@stage7.local' where id=$1",[imbc]);const profiles=[];
  for(let i=0;i<2;i++){const g=await seedSubmissionProfile(pool);profiles.push(g);await pool.query("update dictionary_entry e set custom_name_allowed=true from dictionary d where e.dictionary_id=d.id and d.code='certificate_type' and e.code='other'");const read=await editor.read(g.actor,'certificates');const data=await submissionHandlers().find(h=>h.kind==='certificates')!.editable(drizzle(app,{schema:s}) as Database,{profileId:g.profile,organizationId:g.org,sectionId:g.sections.certificates,revisionId:g.revisions.certificates!}) as CertificatesWrite;data.certificates.find(c=>c.group==='product')!.expiresOn='2027-03-11';await editor.save(g.actor,'certificates',{editVersion:read.editVersion,data});}
  const queued=await worker.refreshCertificates();expect(queued.queued).toBe(3);expect(sentJobs).toHaveLength(3);for(const j of sentJobs)expect(await worker.runJob(j)).toMatchObject({sent:1});const list=await inbox();expect(list.total).toBe(5);
  expect(list.messages.filter(m=>m.To.some(t=>t.Address==='certificate-batch@stage7.local'))).toHaveLength(1);const journal=(await pool.query("select related_object_id from notification where rule_code='NOT-06' and recipient_email='certificate-batch@stage7.local'")).rows[0];const batch=(await pool.query('select snapshots from certificate_expiry_batch where id=$1',[journal.related_object_id])).rows[0];expect(batch.snapshots).toHaveLength(2);
  expect((await pool.query('select count(*)::int n from certificate_expiry_notice')).rows[0].n).toBe(2);for(const j of sentJobs)expect(await worker.runJob(j)).toMatchObject({sent:0});expect((await inbox()).total).toBe(5);
  const operatorOrg=(await pool.query("insert into organizations(type,name) values('operator','Synthetic excluded operator') returning id")).rows[0].id;await pool.query("insert into user_accounts(organization_id,role,state,email,locale) values($1,'operator','active','certificate-batch@stage7.local','en')",[operatorOrg]);
  const b=(await app.query("select to_jsonb(quarterly_certificate_prepare('certificate-batch@stage7.local')) value")).rows[0].value;expect(b).toBeNull();expect((await inbox()).total).toBe(5);
 });
 it('actual NOT06 accepted across Almaty midnight counts the physical new day and prevents a second current-day email',async()=>{
  await clock('2027-01-10T18:59:59Z');const g=await seedSubmissionProfile(pool);
  async function expiry(on:string){const read=await editor.read(g.actor,'certificates'),data=await submissionHandlers().find(h=>h.kind==='certificates')!.editable(drizzle(app,{schema:s}) as Database,{profileId:g.profile,organizationId:g.org,sectionId:g.sections.certificates,revisionId:(await pool.query("select working_revision_id from profile_section where profile_id=$1 and kind='certificates'",[g.profile])).rows[0].working_revision_id!}) as CertificatesWrite;data.certificates.find(c=>c.group==='product')!.expiresOn=on;await editor.save(g.actor,'certificates',{editVersion:read.editVersion,data});}
  await expiry('2027-03-11');const b=(await app.query('select to_jsonb(quarterly_certificate_prepare($1)) value',[g.actor.email.toLowerCase()])).rows[0].value;expect(b).not.toBeNull();let first=true;
  const transport={sendMail:async(message:Parameters<typeof mailer.sendMail>[0])=>{const receipt=await mailer.sendMail(message);if(first){first=false;await clock('2027-01-10T19:00:01Z');}return receipt;}} as typeof mailer;
  const env={SMTP_URL:process.env.SURVEY_NOTICE_TEST_SMTP_URL,MAIL_FROM:'IMBC <noreply@stage7.local>',PUBLIC_URL:'https://stage7.local'} as Env,db=drizzle(app,{schema:s}) as Database;
  const midnightWorker=new FreshnessWorker(app,db,{send:vi.fn()} as unknown as PgBoss,new MailService(transport,env,db),env);
  const job={rule:'NOT-06',eventKey:'certificate-expiry:2027-01-10',related:{type:'certificate_expiry_batch',id:b.id},params:{schema:'certificate-expiry-v1'}};
  expect(await midnightWorker.runJob(job)).toMatchObject({sent:1});expect((await inbox()).total).toBe(6);
  expect((await pool.query("select (sent_at at time zone 'Asia/Almaty')::date::text local_day from notification where related_object_id=$1",[b.id])).rows[0].local_day).toBe('2027-01-11');
  await expiry('2027-03-12');expect((await app.query('select to_jsonb(quarterly_certificate_prepare($1)) value',[g.actor.email.toLowerCase()])).rows[0].value).toBeNull();expect(await midnightWorker.runJob(job)).toMatchObject({sent:0});expect((await inbox()).total).toBe(6);
  await clock('2027-01-11T19:00:01Z');await expiry('2027-03-13');const next=(await app.query('select to_jsonb(quarterly_certificate_prepare($1)) value',[g.actor.email.toLowerCase()])).rows[0].value;expect(next).not.toBeNull();
  expect(await midnightWorker.runJob({...job,eventKey:'certificate-expiry:2027-01-12',related:{type:'certificate_expiry_batch',id:next.id}})).toMatchObject({sent:1});expect((await inbox()).total).toBe(7);
 });

 it('actual complete NOT12→NOT15→NOT16 SMTP fanouts move active/outdated/unresponsive only after their accepted grace while Verified remains',async()=>{
  await clock('2027-04-30T08:00:00Z');const g=await seedSubmissionProfile(pool);await pool.query("select quarterly_reset($1,$2,'fixture.anchor','2027-01-31T08:00:00Z')",[g.profile,g.actor.id]);await pool.query("update manufacturer_profile set status='verified' where id=$1",[g.profile]);
  async function deliver(rule:string){const n=(await pool.query('select *,generation::text from quarterly_notice_outbox where profile_id=$1 and state=\'pending\' order by due_on,id limit 1',[g.profile])).rows[0];expect(n).toBeDefined();
   expect(await worker.runJob({rule,eventKey:'freshness:'+n.id,profileId:g.profile,organizationId:g.org,related:{type:'quarterly_notice',id:n.id},params:{schema:'freshness-v1',generation:n.generation}})).toMatchObject({sent:2,state:'sent'});
   expect((await pool.query('select count(*)::int n from notification where related_object_id=$1 and rule_code=$2',[n.id,rule])).rows[0].n).toBe(2);
  }
  await app.query('select quarterly_tick($1)',[g.profile]);await deliver('NOT-12');expect(await fresh.read(g.actor)).toMatchObject({state:'active',responseDueOn:'2027-05-07',missedQuarters:0});
  await clock('2027-05-06T18:59:59Z');await app.query('select quarterly_tick($1)',[g.profile]);expect((await fresh.read(g.actor)).state).toBe('active');
  await clock('2027-05-06T19:00:00Z');await app.query('select quarterly_tick($1)',[g.profile]);expect(await fresh.read(g.actor)).toMatchObject({state:'outdated',missedQuarters:1,currentQuarterOn:'2027-07-31'});
  await clock('2027-07-31T08:00:00Z');await app.query('select quarterly_tick($1)',[g.profile]);await deliver('NOT-15');expect((await fresh.read(g.actor)).responseDueOn).toBe('2027-08-07');
  await clock('2027-08-06T19:00:00Z');await app.query('select quarterly_tick($1)',[g.profile]);await deliver('NOT-16');expect(await fresh.read(g.actor)).toMatchObject({state:'unresponsive',missedQuarters:2});
  expect((await pool.query('select status from manufacturer_profile where id=$1',[g.profile])).rows[0].status).toBe('verified');expect((await inbox()).total).toBe(13);
 });

 it.each(['operator','observer'] as const)('actual NOT06 skips a normalized mailbox assigned to %s between native start and final SMTP guard',async excludedRole=>{
  await clock('2029-04-01T08:00:00Z');const g=await seedSubmissionProfile(pool),mailbox=`smtp-not06-${excludedRole}-${randomUUID()}@stage7.local`;
  const imbc=(await pool.query("select id from organizations where type='imbc'")).rows[0].id;
  await pool.query('update organizations set notification_mailbox=$1 where id=$2',[mailbox,imbc]);
  const read=await editor.read(g.actor,'certificates'),data=await submissionHandlers().find(h=>h.kind==='certificates')!.editable(drizzle(app,{schema:s}) as Database,{profileId:g.profile,organizationId:g.org,sectionId:g.sections.certificates,revisionId:g.revisions.certificates!}) as CertificatesWrite;
  data.certificates.find(c=>c.group==='product')!.expiresOn='2029-05-31';await editor.save(g.actor,'certificates',{editVersion:read.editVersion,data});
  const batch=(await app.query('select to_jsonb(quarterly_certificate_prepare($1)) value',[mailbox])).rows[0].value;expect(batch).not.toBeNull();
  const env={SMTP_URL:process.env.SURVEY_NOTICE_TEST_SMTP_URL,MAIL_FROM:'IMBC <noreply@stage7.local>',PUBLIC_URL:'https://stage7.local'} as Env,db=drizzle(app,{schema:s}) as Database,mail=new MailService(mailer,env,db),original=mail.sendCurrent.bind(mail);
  const barrier=vi.spyOn(mail,'sendCurrent').mockImplementation(async(...args)=>{
   expect((await pool.query('select disposition from certificate_expiry_attempt where batch_id=$1',[batch.id])).rows[0].disposition).toBe('started');
   const org=(await pool.query("insert into organizations(type,name) values('operator',$1) returning id",['Synthetic SMTP NOT06 '+excludedRole])).rows[0].id;
   await pool.query("insert into user_accounts(organization_id,role,state,email,locale) values($1,$2,'active',$3,'en')",[org,excludedRole,mailbox.toUpperCase()]);
   return original(...args);
  });
  const currentWorker=new FreshnessWorker(app,db,{send:vi.fn()} as unknown as PgBoss,mail,env),before=(await inbox()).total;
  expect(await currentWorker.runJob({rule:'NOT-06',eventKey:'certificate-expiry:2029-04-01',related:{type:'certificate_expiry_batch',id:batch.id},params:{schema:'certificate-expiry-v1'}})).toMatchObject({state:'stale',sent:0});
  expect(barrier).toHaveBeenCalledTimes(1);expect((await inbox()).total).toBe(before);
  expect((await pool.query('select disposition from certificate_expiry_attempt where batch_id=$1',[batch.id])).rows[0].disposition).toBe('cancelled');
  expect((await pool.query('select snapshots from certificate_expiry_batch where id=$1',[batch.id])).rows[0].snapshots).toEqual(batch.snapshots);
  expect((await pool.query('select count(*)::int n from notification where related_object_id=$1',[batch.id])).rows[0].n).toBe(0);
 });
 it('actual NOT06 still sends to a current IMBC staff mailbox assigned between prepare and final dispatch',async()=>{
  await clock('2029-04-01T08:00:00Z');const g=await seedSubmissionProfile(pool),mailbox=`smtp-not06-staff-${randomUUID()}@stage7.local`;
  const imbc=(await pool.query("select id from organizations where type='imbc'")).rows[0].id;
  await pool.query('update organizations set notification_mailbox=$1 where id=$2',[mailbox,imbc]);
  const read=await editor.read(g.actor,'certificates'),data=await submissionHandlers().find(h=>h.kind==='certificates')!.editable(drizzle(app,{schema:s}) as Database,{profileId:g.profile,organizationId:g.org,sectionId:g.sections.certificates,revisionId:g.revisions.certificates!}) as CertificatesWrite;
  data.certificates.find(c=>c.group==='product')!.expiresOn='2029-05-31';await editor.save(g.actor,'certificates',{editVersion:read.editVersion,data});
  const batch=(await app.query('select to_jsonb(quarterly_certificate_prepare($1)) value',[mailbox])).rows[0].value;expect(batch).not.toBeNull();
  await pool.query("insert into user_accounts(organization_id,role,state,email,locale) values($1,'expert','active',$2,'en')",[imbc,mailbox.toUpperCase()]);
  const before=(await inbox()).total;
  expect(await worker.runJob({rule:'NOT-06',eventKey:'certificate-expiry:2029-04-01',related:{type:'certificate_expiry_batch',id:batch.id},params:{schema:'certificate-expiry-v1'}})).toMatchObject({sent:1});
  const list=await inbox();expect(list.total).toBe(before+1);expect(list.messages.filter(m=>m.To.some(t=>t.Address.toLowerCase()===mailbox))).toHaveLength(1);
  expect((await pool.query('select count(*)::int n from notification where related_object_id=$1',[batch.id])).rows[0].n).toBe(1);
 });

 it.each([
  ['en', /outdated|out.of.date/i],
  ['ru', /устаревш/iu],
  ['kk', /ескір/iu],
 ] as const)('actual NOT12 %s SMTP text and HTML explain the seven-day consequence', async (locale, status) => {
  await clock('2030-04-30T08:00:00Z');
  const g = await seedSubmissionProfile(pool);
  await pool.query('update user_accounts set locale=$1 where id=$2', [locale, g.actor.id]);
  await pool.query("select quarterly_reset($1,$2,'fixture.anchor','2030-01-31T08:00:00Z')", [g.profile, g.actor.id]);
  await pool.query("update manufacturer_profile set status='verified' where id=$1", [g.profile]);
  const oldIds = new Set((await inbox()).messages.map(m => m.ID));
  await app.query('select quarterly_tick($1)', [g.profile]);
  const n = (await pool.query("select *,generation::text from quarterly_notice_outbox where profile_id=$1 and state='pending'", [g.profile])).rows[0];
  expect(n).toBeDefined();
  expect(await worker.runJob({rule:'NOT-12',eventKey:'freshness:'+n.id,profileId:g.profile,organizationId:g.org,related:{type:'quarterly_notice',id:n.id},params:{schema:'freshness-v1',generation:n.generation}})).toMatchObject({sent:2,state:'sent'});
  const newMessages = (await inbox()).messages.filter(m => !oldIds.has(m.ID));
  expect(newMessages).toHaveLength(2);
  expect(new Set(newMessages.flatMap(m => m.To.map(t => t.Address)))).toEqual(new Set([g.actor.email, 'focal@submit.local']));
  const bodies = [];
  for (const message of newMessages) {
   const response = await fetch(http+'/api/v1/message/'+message.ID);
   expect(response.status).toBe(200);
   const body = await response.json() as {Text:string;HTML:string};
   expect(body.Text).toMatch(status);
   expect(body.HTML).toMatch(status);
   bodies.push({id:message.ID,to:message.To,body});
  }
  expect(await fresh.read(g.actor)).toMatchObject({state:'active',responseDueOn:'2030-05-07',missedQuarters:0});
  expect((await pool.query('select status from manufacturer_profile where id=$1',[g.profile])).rows[0].status).toBe('verified');
  await (await import('node:fs/promises')).writeFile(nativeContext().artifactsRoot+'/not12-'+locale+'-actual-messages.json', JSON.stringify(bodies,null,2)+'\n');
 });

});
