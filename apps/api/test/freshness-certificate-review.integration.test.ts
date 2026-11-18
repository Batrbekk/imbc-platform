import 'reflect-metadata';
import {randomUUID} from 'node:crypto';
import {eq} from 'drizzle-orm';
import {drizzle} from 'drizzle-orm/node-postgres';
import pg from 'pg';
import {PgBoss} from 'pg-boss';
import {afterAll,beforeAll,describe,expect,it,vi} from 'vitest';
import type {CertificatesWrite,ContactsWrite,MainInformationWrite,ProductsWrite,ProfileSubmitResult,SectionKind} from '@imbc/contracts';
import {AuditService} from '../src/common/audit.service.js';
import {applyAppRoleGrants} from '../src/database/app-role.js';
import type {Database} from '../src/database/database.module.js';
import * as s from '../src/database/schema/index.js';
import {QUEUES} from '../src/jobs/queues.js';
import type {AuthUser} from '../src/modules/auth/auth.types.js';
import {profileCandidateRevisions,profileSubmissionRevisions} from '../src/modules/profiles/profile-candidate.js';
import {ProfileReviewService,profileReviewEvidence} from '../src/modules/profiles/profile-review.service.js';
import {ProfileSubmitService} from '../src/modules/profiles/profile-submit.service.js';
import {ProfileSectionsService} from '../src/modules/profiles/profile-sections.service.js';
import {ProfileUnlockService} from '../src/modules/profiles/profile-unlock.service.js';
import {ProfileFreshnessService} from '../src/modules/freshness/profile-freshness.service.js';
import {openTestPool,resetDatabase} from './support/database.js';
import {assertNativeTestUrl,nativeContext} from './support/native-cohort.js';
import {prepareFreshnessDatabase} from './support/freshness-database.js';
import {seedSubmissionProfile,submissionHandlers} from './support/profile-submit.js';
import {SECTION_KINDS} from '@imbc/contracts';
import {setFreshnessFixtureState} from './support/freshness-fixture-state.js';

describe.skipIf(!process.env.TEST_DATABASE_URL)('Stage7 canonical review and saved certificate actual restricted PG',()=>{
 vi.setConfig({hookTimeout:120000,testTimeout:60000});
 let pool:pg.Pool,app:pg.Pool,db:Database,boss:PgBoss,expert:AuthUser,review:ProfileReviewService,submit:ProfileSubmitService,editor:ProfileSectionsService,unlock:ProfileUnlockService,fresh:ProfileFreshnessService;
 const role='stage7_review_'+randomUUID().replaceAll('-','').slice(0,16);
 async function clock(at:string){await pool.query(`CREATE OR REPLACE FUNCTION quarterly_clock() RETURNS timestamptz LANGUAGE sql VOLATILE AS $$ SELECT '${at}'::timestamptz $$`);}
 beforeAll(async()=>{assertNativeTestUrl(process.env.TEST_DATABASE_URL);expect(nativeContext().mode).toBe('current');pool=openTestPool();await resetDatabase(pool);await prepareFreshnessDatabase(pool);
  db=drizzle(pool,{schema:s,casing:'snake_case'}) as Database;const imbc=(await pool.query("select id from organizations where type='imbc'")).rows[0].id;
  const a=(await pool.query("insert into user_accounts(organization_id,role,state,email,locale) values($1,'expert','active',$2,'en') returning id",[imbc,randomUUID()+'@quarter.local'])).rows[0];expert={id:a.id,organizationId:imbc,organizationType:'imbc',role:'expert',email:'expert@quarter.local',fullName:null,locale:'en'};
  boss=new PgBoss({connectionString:process.env.TEST_DATABASE_URL,schema:'pgboss_auth_test',supervise:false,schedule:false});await boss.start();await boss.createQueue(QUEUES.notify);
  await pool.query(`create role "${role}" nologin`);await applyAppRoleGrants(pool,role);await pool.query(`grant usage on schema pgboss_auth_test to "${role}";grant select,insert,update,delete on all tables in schema pgboss_auth_test to "${role}"`);
  app=new pg.Pool({connectionString:process.env.TEST_DATABASE_URL,options:`-c role=${role}`,max:6});const audit=new AuditService(drizzle(app,{schema:s}) as Database);
  review=new ProfileReviewService(app,audit,boss);submit=new ProfileSubmitService(app,audit,boss,submissionHandlers());editor=new ProfileSectionsService(app,audit,submissionHandlers());unlock=new ProfileUnlockService(app,audit,boss);fresh=new ProfileFreshnessService(app,audit);
  await clock(new Date().toISOString());
 });
 afterAll(async()=>{await boss?.stop();await app?.end();if(pool){await pool.query(`drop owned by "${role}";drop role "${role}"`);await pool.end();}});
 type Fixture=Awaited<ReturnType<typeof seedSubmissionProfile>>;
 async function send(g:Fixture){const candidate=await profileCandidateRevisions(db,{profileId:g.profile,organizationId:g.org}),revisions=await db.select().from(s.sectionRevision).where(eq(s.sectionRevision.organizationId,g.org));return submit.submit(g.actor,{operationKey:randomUUID(),accuracyConfirmed:true,expectedSections:candidate.map(c=>({kind:c.kind,revisionId:c.revisionId!,editVersion:revisions.find(r=>r.id===c.revisionId)!.editVersion}))});}
 async function decide(g:Fixture,sent:ProfileSubmitResult,rejected:SectionKind[]=[]){
  const profile=(await db.select().from(s.manufacturerProfile).where(eq(s.manufacturerProfile.id,g.profile)))[0]!,map=await profileSubmissionRevisions(db,{profileId:g.profile,organizationId:g.org,assignmentId:sent.assignmentId});
  const evidence=await profileReviewEvidence(db,{profile,map});for(const fact of evidence.filter(f=>f.subject.kind!=='section'&&f.subject.kind!=='file'))if(sent.sections.find(x=>x.revisionId===fact.revisionId)!.reviewRequired)await review.decide(expert,sent.assignmentId,{subject:fact.subject,outcome:'verified',comment:null});
  for(const section of sent.sections.filter(x=>x.reviewRequired))await review.decide(expert,sent.assignmentId,{subject:{kind:'section',sectionRevisionId:section.revisionId},outcome:rejected.includes(section.kind)?'rejected':'verified',comment:rejected.includes(section.kind)?'Correction needed':null});
 }
 async function verify(g:Fixture){const sent=await send(g);await review.take(expert,sent.assignmentId);await decide(g,sent);await review.submitResult(expert,sent.assignmentId);}
 async function edit<T>(g:Fixture,kind:SectionKind,mutate:(data:T)=>void){
  const read=await editor.read(g.actor,kind),current=(await profileCandidateRevisions(db,{profileId:g.profile,organizationId:g.org})).find(c=>c.kind===kind)!;
  const handler=submissionHandlers().find(h=>h.kind===kind)!,data=await handler.editable(db,{profileId:g.profile,organizationId:g.org,sectionId:current.sectionId,revisionId:current.revisionId!}) as T;
  mutate(data);return editor.save(g.actor,kind,{editVersion:read.editVersion,data});
 }
 async function fixture(){const g=await seedSubmissionProfile(pool);
  // Local canonical 'other' type metadata explicitly permits its source-provided custom label.
  await pool.query("update dictionary_entry e set custom_name_allowed=true from dictionary d where e.dictionary_id=d.id and d.code='certificate_type' and e.code='other'");return g;
 }

 async function anchor(g:Fixture){await pool.query("select quarterly_reset($1,$2,'fixture.anchor','2025-02-01T08:00:00Z')",[g.profile,g.actor.id]);}
 for(const state of ['outdated','unresponsive'] as const) it(`SME accepted change moves the anchor while ${state} still requires producer confirmation`,async()=>{
  await clock(new Date().toISOString());
  const g=await fixture();await verify(g);await anchor(g);
  await setFreshnessFixtureState(pool,g.profile,{state});
  const before=await fresh.read(g.actor);
  await edit<ContactsWrite>(g,'contacts',d=>{d.contacts[0]!.email=`sme-clock-${state}@quarter.local`;});
  expect((await fresh.read(g.actor)).generation).toBe(before.generation);
  const sent=await send(g);await decide(g,sent);
  const result=await review.submitResult(expert,sent.assignmentId),after=await fresh.read(g.actor);
  const expected=(await pool.query("select to_char($1::timestamptz at time zone 'Asia/Almaty','YYYY-MM-DD') as local_day",[result.closedAt])).rows[0].local_day;
  expect(after.state).toBe(state);expect(after.anchorOn).toBe(expected);
  expect(BigInt(after.generation)).toBe(BigInt(before.generation)+1n);
  expect(after.confirmedSections).toEqual([]);
  await expect(review.submitResult(expert,sent.assignmentId)).rejects.toMatchObject({status:409});
  const finalAudit=(await pool.query("select id from audit_entries where action='review.submit_result' and object_id=$1",[sent.assignmentId])).rows[0];
  await app.query('select quarterly_accepted_review($1,$2)',[sent.assignmentId,finalAudit.id]);
  expect(await fresh.read(g.actor)).toEqual(after);
  if(state==='unresponsive') {
   for(const [index,kind]of SECTION_KINDS.entries()) {
    const current=await fresh.read(g.actor);
    const confirmed=await fresh.confirm(g.actor,{operationKey:randomUUID(),expectedAccountId:current.accountId,expectedOrganizationId:current.organizationId,expectedProfileId:current.profileId,generation:current.generation,version:current.version,sectionKind:kind});
    expect(confirmed.state.state).toBe(index===6?'active':'unresponsive');
   }
  } else {
   const confirmed=await fresh.confirm(g.actor,{operationKey:randomUUID(),expectedAccountId:after.accountId,expectedOrganizationId:after.organizationId,expectedProfileId:after.profileId,generation:after.generation,version:after.version,sectionKind:null});
   expect(confirmed.state.state).toBe('active');
  }
 });
 it('a certificate-expired profile gets NOT15 at its own first due quarter and seven-day grace then unresponsive',async()=>{
  try {
   await clock('2031-01-01T08:00:00Z');
   const g=await seedSubmissionProfile(pool,undefined,{createdAt:new Date('2031-01-01T08:00:00Z')});
   await pool.query("update dictionary_entry e set custom_name_allowed=true from dictionary d where e.dictionary_id=d.id and d.code='certificate_type' and e.code='other'");
   await edit<CertificatesWrite>(g,'certificates',d=>{for(const c of d.certificates)if(!c.notHeld)c.expiresOn='2031-03-31';});
   await verify(g);expect((await fresh.read(g.actor)).state).toBe('active');
   await clock('2031-04-01T08:00:00Z');await app.query('select quarterly_tick($1)',[g.profile]);
   const value=await fresh.read(g.actor);
   expect(value.state).toBe('outdated');expect(value.outdatedByCertificate).toBe(true);
   const notices=(await pool.query('select * from quarterly_notice_outbox where profile_id=$1 and state=$2',[g.profile,'pending'])).rows;
   expect(notices.map(n=>n.kind)).toEqual(['second_notice']);
   const notice=notices[0];expect((await app.query('select quarterly_notice_current($1) as is_current',[notice.id])).rows[0].is_current).toBe(true);
   const attempts=(await app.query('select * from quarterly_reserve($1)',[notice.id])).rows;
   expect(attempts.length).toBeGreaterThan(0);
   // Exact durable journal fixtures exercise the DB fanout/grace seam; live SMTP has its separate suite.
   for(const attempt of attempts){
    await pool.query("insert into notification(rule_code,recipient_email,language,dedup_key,related_object_type,related_object_id,sent_at) values('NOT-15',$1,'en',$2,'quarterly_notice',$3,quarterly_clock())",[attempt.recipient_key,'NOT-15\n'+'freshness:'+notice.id+'\n'+attempt.recipient_key,notice.id]);
    await app.query('select quarterly_accept_delivery($1)',[attempt.id]);
   }
   expect((await fresh.read(g.actor)).responseDueOn).toBe('2031-04-08');
   await clock('2031-04-08T08:00:00Z');await app.query('select quarterly_tick($1)',[g.profile]);
   expect((await fresh.read(g.actor)).state).toBe('unresponsive');
   expect((await pool.query("select kind from quarterly_notice_outbox where profile_id=$1 and state='pending'",[g.profile])).rows).toEqual([{kind:'unresponsive_notice'}]);
  } finally { await clock(new Date().toISOString()); }
 });
 it('Unlock before final result retains original changed acceptance and applies it exactly once',async()=>{
  const g=await fixture();await verify(g);await anchor(g);
  await edit<ContactsWrite>(g,'contacts',d=>{d.contacts[0]!.email='unlock-first@quarter.local';});const first=await send(g);await decide(g,first);await unlock.unlock(g.actor,{operationKey:randomUUID(),expectedAssignmentId:first.assignmentId});
  expect((await fresh.read(g.actor)).anchorOn).toBe('2025-02-01');const repeated=await send(g);expect(repeated.sections.every(x=>!x.reviewRequired)).toBe(true);await review.submitResult(expert,repeated.assignmentId);
  const value=await fresh.read(g.actor);expect(value.state).toBe('active');expect(value.anchorOn).not.toBe('2025-02-01');expect((await pool.query('select count(*)::int n from quarterly_review_decision_applied where profile_id=$1 and assignment_id=$2',[g.profile,repeated.assignmentId])).rows[0].n).toBe(1);
  const audit=(await pool.query("select id,diff from audit_entries where action='review.submit_result' and object_id=$1",[repeated.assignmentId])).rows[0];expect(audit.diff).toMatchObject({quarterAnchorBefore:'2025-02-01',quarterAnchorAfter:value.anchorOn});
  await app.query('select quarterly_accepted_review($1,$2)',[repeated.assignmentId,audit.id]);expect((await fresh.read(g.actor)).generation).toBe(value.generation);
 });
 it('accepted-retained coherent graph resets once, unchanged already-finalized resend does not reset again',async()=>{
  const g=await fixture();await edit<MainInformationWrite>(g,'main_information',d=>{d.sites.push({...d.sites[0]!,identityId:null,address:'Second site'});});await verify(g);await anchor(g);
  const current=await editor.read(g.actor,'main_information'),sites=(current.data as {editable:MainInformationWrite}).editable.sites;const second=sites[1]!.identityId!;
  await edit<ProductsWrite>(g,'products',d=>{d.products[0]!.productionSiteIdentityId=second;});await edit<MainInformationWrite>(g,'main_information',d=>{d.sites=d.sites.slice(1);});
  const first=await send(g);await decide(g,first,['products']);const result=await review.submitResult(expert,first.assignmentId);expect(result.retainKinds).toContain('main_information');expect(result.publishKinds).not.toContain('main_information');
  const a=await fresh.read(g.actor);expect(a.anchorOn).not.toBe('2025-02-01');const main=first.sections.find(x=>x.kind==='main_information')!.revisionId;
  expect((await pool.query("select verified_revision_id from profile_section where profile_id=$1 and kind='main_information'",[g.profile])).rows[0].verified_revision_id).not.toBe(main);
  const repeated=await send(g);expect(repeated.sections.find(x=>x.kind==='main_information')!.reviewRequired).toBe(false);await decide(g,repeated,['products']);await review.submitResult(expert,repeated.assignmentId);const b=await fresh.read(g.actor);expect(b.generation).toBe(a.generation);expect(b.anchorOn).toBe(a.anchorOn);
 });
 it('all rejected changes preserve generation; callback without this transaction exact final audit cannot consume a decision',async()=>{
  const g=await fixture();await verify(g);await anchor(g);await edit<ContactsWrite>(g,'contacts',d=>{d.contacts[0]!.email='rejected@quarter.local';});const sent=await send(g);await decide(g,sent,['contacts']);const before=await fresh.read(g.actor);await review.submitResult(expert,sent.assignmentId);expect((await fresh.read(g.actor)).generation).toBe(before.generation);
  await expect(app.query('select quarterly_accepted_review($1,$2)',[sent.assignmentId,randomUUID()])).rejects.toMatchObject({code:'23514'});expect((await pool.query('select count(*)::int n from quarterly_review_applied where assignment_id=$1',[sent.assignmentId])).rows[0].n).toBe(1);
 });
 it('certificate expiry alone makes outdated and saved replacement restores active without SME',async()=>{
  const g=await fixture();await verify(g);await clock('2027-01-10T08:00:00Z');
  await edit<CertificatesWrite>(g,'certificates',d=>{d.certificates.find(c=>c.group==='product')!.expiresOn='2027-01-09';});expect(await fresh.read(g.actor)).toMatchObject({state:'outdated',outdatedByCertificate:true,missedQuarters:0});
  const generation=(await fresh.read(g.actor)).generation;await edit<CertificatesWrite>(g,'certificates',d=>{d.certificates.find(c=>c.group==='product')!.expiresOn='2027-03-11';});expect(await fresh.read(g.actor)).toMatchObject({state:'active',outdatedByCertificate:false,generation});
  expect((await pool.query('select status from manufacturer_profile where id=$1',[g.profile])).rows[0].status).toBe('verified');
 });
 it('certificate generations bind exact frozen versions, old latest upload never changes a captured schedule',async()=>{
  const g=await fixture();await clock(new Date().toISOString());await edit<CertificatesWrite>(g,'certificates',d=>{d.certificates.find(c=>c.group==='product')!.expiresOn='2027-03-11';});
  const cert=(await pool.query("select c.*,i.current_expiry_schedule_id from certificate c join certificate_identity i on i.id=c.identity_id where c.section_revision_id=$1 and c.\"group\"='product'",[g.revisions.certificates])).rows[0];
  const old=(await pool.query('select * from certificate_expiry_schedule where id=$1',[cert.current_expiry_schedule_id])).rows[0];expect(old.file_version_id).toBeTruthy();
  await verify(g);const frozen=(await pool.query('select * from certificate_expiry_schedule where certificate_identity_id=$1 order by generation desc limit 1',[cert.identity_id])).rows[0];
  const at=(await pool.query('select now() at')).rows[0].at;await pool.query('insert into file_version(file_object_id,version_number,original_name,byte_size,declared_media_type,checksum,storage_key,uploaded_at,storage_verified_at) values($1,2,\'new.pdf\',2,\'application/pdf\',\'synthetic\',$2,$3,$3)',[cert.file_object_id,randomUUID(),at]);
  const after=(await pool.query('select * from certificate_expiry_schedule where certificate_identity_id=$1 order by generation desc limit 1',[cert.identity_id])).rows[0];expect(after.id).toBe(frozen.id);expect(after.file_version_id).toBe(frozen.file_version_id);
  await expect(app.query('update certificate_expiry_schedule set expires_on=\'2028-01-01\' where id=$1',[after.id])).rejects.toMatchObject({code:'42501'});
 });
 it('NOT06 is exact-day/current-generation and global recipient/day batch crosses profiles; no backfill after late save',async()=>{
  const imbc=(await pool.query("select id from organizations where type='imbc'")).rows[0].id;await pool.query("update organizations set notification_mailbox='batch@quarter.local' where id=$1",[imbc]);
  await clock('2027-01-10T08:00:00Z');const first=await fixture(),second=await fixture();
  for(const g of [first,second])await edit<CertificatesWrite>(g,'certificates',d=>{d.certificates.find(c=>c.group==='product')!.expiresOn='2027-03-11';});
  const batch=(await app.query("select to_jsonb(quarterly_certificate_prepare('batch@quarter.local')) value")).rows[0].value;expect(batch.snapshots.filter((x:{profileId:string})=>[first.profile,second.profile].includes(x.profileId))).toHaveLength(2);
  const token=randomUUID();expect((await app.query('select quarterly_certificate_start($1,$2) value',[batch.id,token])).rows[0].value).toBe(true);expect((await app.query('select quarterly_certificate_dispatch_guard($1,$2) value',[batch.id,token])).rows[0].value).toBe(true);
  await edit<CertificatesWrite>(first,'certificates',d=>{d.certificates.find(c=>c.group==='product')!.expiresOn='2027-03-12';});expect((await app.query('select quarterly_certificate_dispatch_guard($1,$2) value',[batch.id,token])).rows[0].value).toBe(false);
  await clock('2027-01-11T08:00:00Z');const due=(await app.query('select * from quarterly_certificate_due()')).rows;expect(due.some(x=>x.profile_id===second.profile)).toBe(false);
  await edit<CertificatesWrite>(second,'certificates',d=>{d.certificates.find(c=>c.group==='product')!.expiresOn='2027-01-10';});expect((await app.query('select * from quarterly_certificate_due()')).rows.some(x=>x.profile_id===second.profile)).toBe(false);
 });
 it('deferred finalization failure rolls back acceptance ledger, audit, status, publication and queue; retry applies once',async()=>{
  await clock('2027-02-05T08:00:00Z');const g=await fixture();await verify(g);await anchor(g);
  await edit<ContactsWrite>(g,'contacts',d=>{d.contacts[0]!.email='rollback@quarter.local';});const sent=await send(g);await decide(g,sent);
  const before=await fresh.read(g.actor),prior=(await pool.query('select verified_revision_id from profile_section where profile_id=$1 and kind=\'contacts\'',[g.profile])).rows[0].verified_revision_id;
  const queued=(await pool.query("select count(*)::int n from pgboss_auth_test.job where data->>'eventKey'=$1",['profile-review-result:'+sent.assignmentId])).rows[0].n;
  const audits=(await pool.query("select count(*)::int n from audit_entries where action='review.submit_result' and object_id=$1",[sent.assignmentId])).rows[0].n;
  await pool.query(`create function stage7_final_commit_refusal() returns trigger language plpgsql as $$ begin if new.assignment_id='${sent.assignmentId}'::uuid then raise exception using errcode='23514',message='stage7_final_commit_refusal'; end if; return null; end $$; create constraint trigger stage7_final_commit_refusal after insert on quarterly_review_applied deferrable initially deferred for each row execute function stage7_final_commit_refusal()`);
  try {await expect(review.submitResult(expert,sent.assignmentId)).rejects.toThrow();
   expect(await fresh.read(g.actor)).toEqual(before);
   expect((await pool.query('select verified_revision_id from profile_section where profile_id=$1 and kind=\'contacts\'',[g.profile])).rows[0].verified_revision_id).toBe(prior);
   expect((await pool.query('select count(*)::int n from quarterly_review_applied where assignment_id=$1',[sent.assignmentId])).rows[0].n).toBe(0);
   expect((await pool.query("select count(*)::int n from pgboss_auth_test.job where data->>'eventKey'=$1",['profile-review-result:'+sent.assignmentId])).rows[0].n).toBe(queued);
   expect((await pool.query('select count(*)::int n from quarterly_review_decision_applied where assignment_id=$1',[sent.assignmentId])).rows[0].n).toBe(0);
   expect((await pool.query("select count(*)::int n from audit_entries where action='review.submit_result' and object_id=$1",[sent.assignmentId])).rows[0].n).toBe(audits);
  }finally {await pool.query('drop trigger stage7_final_commit_refusal on quarterly_review_applied;drop function stage7_final_commit_refusal()');}
  await review.submitResult(expert,sent.assignmentId);expect(BigInt((await fresh.read(g.actor)).generation)).toBe(BigInt(before.generation)+1n);
 });
 it('all 60/30/7/0 certificate thresholds are exact Almaty calendar dates, current pin only and never later backfill',async()=>{
  await clock('2027-01-10T18:59:59Z');const g=await fixture();await edit<CertificatesWrite>(g,'certificates',d=>{d.certificates.find(c=>c.group==='product')!.expiresOn='2027-03-11';});
  for(const [at,days] of [['2027-01-10T18:59:59Z',60],['2027-02-08T19:00:00Z',30],['2027-03-03T19:00:00Z',7],['2027-03-10T19:00:00Z',0]] as const){
   await clock(at);const due=(await app.query('select * from quarterly_certificate_due() where profile_id=$1',[g.profile])).rows;
   expect(due,at).toHaveLength(1);expect(due[0].threshold_days).toBe(days);
  }
  await clock('2027-03-11T19:00:00Z');expect((await app.query('select * from quarterly_certificate_due() where profile_id=$1',[g.profile])).rows).toHaveLength(0);
  await edit<CertificatesWrite>(g,'certificates',d=>{d.certificates.find(c=>c.group==='product')!.expiresOn='2027-03-11';});expect((await app.query('select * from quarterly_certificate_due() where profile_id=$1',[g.profile])).rows).toHaveLength(0);
 });
 it('unknown certificate SMTP attempt from yesterday fences a new current-day batch without releasing the held attempt',async()=>{
  await clock('2027-01-10T18:59:59Z');const g=await fixture();await edit<CertificatesWrite>(g,'certificates',d=>{d.certificates.find(c=>c.group==='product')!.expiresOn='2027-03-11';});
  const old=(await app.query('select to_jsonb(quarterly_certificate_prepare($1)) value',[g.actor.email.toLowerCase()])).rows[0].value,token=randomUUID();expect(old).not.toBeNull();
  expect((await app.query('select quarterly_certificate_start($1,$2) value',[old.id,token])).rows[0].value).toBe(true);await app.query("select quarterly_certificate_finish($1,$2,'uncertain')",[old.id,token]);
  await clock('2027-01-10T19:00:00Z');await edit<CertificatesWrite>(g,'certificates',d=>{d.certificates.find(c=>c.group==='product')!.expiresOn='2027-03-12';});
  const next=(await app.query('select to_jsonb(quarterly_certificate_prepare($1)) value',[g.actor.email.toLowerCase()])).rows[0].value;expect(next).not.toBeNull();expect(next.id).not.toBe(old.id);
  expect((await app.query('select quarterly_certificate_start($1,$2) value',[next.id,randomUUID()])).rows[0].value).toBe(false);
  expect((await pool.query('select disposition from certificate_expiry_attempt where batch_id=$1',[old.id])).rows[0].disposition).toBe('uncertain');
  await expect(app.query('select quarterly_certificate_accept($1)',[old.id])).rejects.toMatchObject({code:'23514'});
 });

 it.each(['operator','observer'] as const)('NOT06 final dispatch excludes a normalized IMBC mailbox newly assigned to %s after prepare/start',async excludedRole=>{
  await clock('2029-04-01T08:00:00Z');const g=await fixture(),mailbox=`native-not06-${excludedRole}-${randomUUID()}@quarter.local`;
  const imbc=(await pool.query("select id from organizations where type='imbc'")).rows[0].id;
  await pool.query('update organizations set notification_mailbox=$1 where id=$2',[mailbox,imbc]);
  await edit<CertificatesWrite>(g,'certificates',d=>{d.certificates.find(c=>c.group==='product')!.expiresOn='2029-05-31';});
  const batch=(await app.query('select to_jsonb(quarterly_certificate_prepare($1)) value',[mailbox])).rows[0].value,token=randomUUID();expect(batch).not.toBeNull();
  expect((await app.query('select quarterly_certificate_start($1,$2) value',[batch.id,token])).rows[0].value).toBe(true);
  expect((await app.query('select quarterly_certificate_dispatch_guard($1,$2) value',[batch.id,token])).rows[0].value).toBe(true);
  const org=(await pool.query("insert into organizations(type,name) values('operator',$1) returning id",['Synthetic NOT06 '+excludedRole])).rows[0].id;
  await pool.query("insert into user_accounts(organization_id,role,state,email,locale) values($1,$2,'active',$3,'en')",[org,excludedRole,mailbox.toUpperCase()]);
  expect((await app.query('select quarterly_certificate_dispatch_guard($1,$2) value',[batch.id,token])).rows[0].value).toBe(false);
  expect((await app.query('select to_jsonb(quarterly_certificate_prepare($1)) value',[mailbox])).rows[0].value).toBeNull();
  expect((await pool.query('select snapshots from certificate_expiry_batch where id=$1',[batch.id])).rows[0].snapshots).toEqual(batch.snapshots);
  expect((await pool.query('select count(*)::int n from notification where related_object_id=$1',[batch.id])).rows[0].n).toBe(0);
  await app.query("select quarterly_certificate_finish($1,$2,'cancelled')",[batch.id,token]);
 });
 it('NOT06 final dispatch retains a current IMBC staff mailbox assigned after prepare/start',async()=>{
  await clock('2029-04-01T08:00:00Z');const g=await fixture(),mailbox=`native-not06-staff-${randomUUID()}@quarter.local`;
  const imbc=(await pool.query("select id from organizations where type='imbc'")).rows[0].id;
  await pool.query('update organizations set notification_mailbox=$1 where id=$2',[mailbox,imbc]);
  await edit<CertificatesWrite>(g,'certificates',d=>{d.certificates.find(c=>c.group==='product')!.expiresOn='2029-05-31';});
  const batch=(await app.query('select to_jsonb(quarterly_certificate_prepare($1)) value',[mailbox])).rows[0].value,token=randomUUID();expect(batch).not.toBeNull();
  expect((await app.query('select quarterly_certificate_start($1,$2) value',[batch.id,token])).rows[0].value).toBe(true);
  await pool.query("insert into user_accounts(organization_id,role,state,email,locale) values($1,'expert','active',$2,'en')",[imbc,mailbox.toUpperCase()]);
  expect((await app.query('select quarterly_certificate_dispatch_guard($1,$2) value',[batch.id,token])).rows[0].value).toBe(true);
  await app.query("select quarterly_certificate_finish($1,$2,'cancelled')",[batch.id,token]);
 });
});
