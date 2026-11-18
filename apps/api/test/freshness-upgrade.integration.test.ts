import 'reflect-metadata';
import {randomUUID,createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {eq} from 'drizzle-orm';
import {drizzle} from 'drizzle-orm/node-postgres';
import pg from 'pg';
import {PgBoss} from 'pg-boss';
import {afterAll,beforeAll,describe,expect,it,vi} from 'vitest';
import type {AuthUser} from '../src/modules/auth/auth.types.js';
import {AuditService} from '../src/common/audit.service.js';
import {applyAppRoleGrants} from '../src/database/app-role.js';
import type {Database} from '../src/database/database.module.js';
import * as s from '../src/database/schema/index.js';
import {ProfileReviewService} from '../src/modules/profiles/profile-review.service.js';
import {ProfileSubmitService} from '../src/modules/profiles/profile-submit.service.js';
import {ProfileFreshnessService} from '../src/modules/freshness/profile-freshness.service.js';
import {openTestPool,resetDatabase} from './support/database.js';
import {prepareFreshnessDatabase} from './support/freshness-database.js';
import {assertNativeTestUrl,nativeContext} from './support/native-cohort.js';
import {seedSubmissionProfile,submissionHandlers} from './support/profile-submit.js';
import {ProfileReviewService as OldReview,profileReviewEvidence as oldEvidence} from './historical-inputs/pre-stage7/apps/api/src/modules/profiles/profile-review.service.js';
import {ProfileSubmitService as OldSubmit} from './historical-inputs/pre-stage7/apps/api/src/modules/profiles/profile-submit.service.js';
import {ProfileSectionsService as OldEditor} from './historical-inputs/pre-stage7/apps/api/src/modules/profiles/profile-sections.service.js';
import {AuditService as OldAudit} from './historical-inputs/pre-stage7/apps/api/src/common/audit.service.js';
import {profileCandidateRevisions as oldCandidates,profileSubmissionRevisions as oldMaps} from './historical-inputs/pre-stage7/apps/api/src/modules/profiles/profile-candidate.js';
import {MainInformationHandler as OldMain} from './historical-inputs/pre-stage7/apps/api/src/modules/profiles/main-information.handler.js';
import {ContactsHandler as OldContacts} from './historical-inputs/pre-stage7/apps/api/src/modules/profiles/contacts.handler.js';
import {PersonnelHandler as OldPersonnel} from './historical-inputs/pre-stage7/apps/api/src/modules/profiles/personnel.handler.js';
import {DocumentsHandler as OldDocuments} from './historical-inputs/pre-stage7/apps/api/src/modules/profiles/documents.handler.js';
import {CertificatesHandler as OldCertificates} from './historical-inputs/pre-stage7/apps/api/src/modules/profiles/certificates.handler.js';
import {ProductsHandler as OldProducts} from './historical-inputs/pre-stage7/apps/api/src/modules/profiles/products.handler.js';
import {ProductionHandler as OldProduction} from './historical-inputs/pre-stage7/apps/api/src/modules/profiles/production.handler.js';
import {defineSectionHandler} from './historical-inputs/pre-stage7/apps/api/src/modules/profiles/section-handler.js';
import * as oldSchema from './historical-inputs/pre-stage7/apps/api/src/database/schema/index.js';
import type {Database as OldDatabase} from './historical-inputs/pre-stage7/apps/api/src/database/database.module.js';
import type {MainInformationWrite,ProductsWrite,SectionKind,ProfileSubmitResult} from '@imbc/contracts';

describe.skipIf(!process.env.TEST_DATABASE_URL)('Stage7 actual nonempty37→38 immutable prior finalization',()=>{
 vi.setConfig({hookTimeout:120000,testTimeout:60000});let pool:pg.Pool,app:pg.Pool,boss:PgBoss,g:Awaited<ReturnType<typeof seedSubmissionProfile>>,expert:AuthUser,before:Record<string,string>,priorGeneration:string;
 const role='stage7_upgrade_'+randomUUID().replaceAll('-','').slice(0,16);let roleCreated=false,appClosed=false;
 async function hashes(){const result:Record<string,string>={};const tables=(await pool.query("select tablename from pg_tables where schemaname='public' order by tablename")).rows;
  for(const {tablename} of tables){const rows=(await pool.query(`select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]'::jsonb)::text body from ${pg.escapeIdentifier(tablename)} t`)).rows[0].body;result[tablename]=createHash('sha256').update(rows).digest('hex');}return result;}
 beforeAll(async()=>{
  assertNativeTestUrl(process.env.TEST_DATABASE_URL);expect(nativeContext().mode).toBe('current');const provenance=JSON.parse(readFileSync(fileURLToPath(new URL('./historical-inputs/pre-stage7/SOURCE.json',import.meta.url)),'utf8'));
  for(const f of provenance.files){expect(createHash('sha256').update(readFileSync(fileURLToPath(new URL('../'+f.path.replace('apps/api/',''),import.meta.url)))).digest('hex')).toBe(f.sha256);}
  pool=openTestPool();await resetDatabase(pool);await prepareFreshnessDatabase(pool,'current',async()=>{
   expect((await pool.query("select to_regclass('profile_update_status') present")).rows[0].present).toBeNull();expect((await pool.query('select count(*)::int n from policy_rule')).rows[0].n).toBe(80);
   await pool.query(`create role "${role}" nologin`);roleCreated=true;await applyAppRoleGrants(pool,role);boss=new PgBoss({connectionString:process.env.TEST_DATABASE_URL,schema:'pgboss_auth_test',supervise:false,schedule:false});await boss.start();await boss.createQueue('notify');await pool.query(`grant usage on schema pgboss_auth_test to "${role}";grant select,insert,update,delete on all tables in schema pgboss_auth_test to "${role}"`);
   app=new pg.Pool({connectionString:process.env.TEST_DATABASE_URL,options:`-c role=${role}`,max:6});const db=drizzle(app,{schema:oldSchema,casing:'snake_case'}) as OldDatabase,audit=new OldAudit(db),handlers=[defineSectionHandler(new OldMain()),defineSectionHandler(new OldContacts()),defineSectionHandler(new OldPersonnel()),defineSectionHandler(new OldDocuments()),defineSectionHandler(new OldCertificates()),defineSectionHandler(new OldProducts()),defineSectionHandler(new OldProduction())];
   const review=new OldReview(app,audit,boss),submit=new OldSubmit(app,audit,boss,handlers),editor=new OldEditor(app,audit,handlers);const imbc=(await pool.query("select id from organizations where type='imbc'")).rows[0].id,actor=(await pool.query("insert into user_accounts(organization_id,role,state,email,locale) values($1,'expert','active',$2,'en') returning id",[imbc,randomUUID()+'@upgrade.local'])).rows[0];expert={id:actor.id,organizationId:imbc,organizationType:'imbc',role:'expert',email:'expert@upgrade.local',locale:'en',fullName:null};g=await seedSubmissionProfile(pool);
   async function edit<T>(kind:SectionKind,mutate:(d:T)=>void){const r=await editor.read(g.actor,kind),c=(await oldCandidates(db,{profileId:g.profile,organizationId:g.org})).find(c=>c.kind===kind)!,d=await handlers.find(h=>h.kind===kind)!.editable(db,{profileId:g.profile,organizationId:g.org,sectionId:c.sectionId,revisionId:c.revisionId!}) as T;mutate(d);return editor.save(g.actor,kind,{editVersion:r.editVersion,data:d});}
   async function send(){const c=await oldCandidates(db,{profileId:g.profile,organizationId:g.org}),r=await db.select().from(oldSchema.sectionRevision).where(eq(oldSchema.sectionRevision.organizationId,g.org));return submit.submit(g.actor,{operationKey:randomUUID(),accuracyConfirmed:true,expectedSections:c.map(c=>({kind:c.kind,revisionId:c.revisionId!,editVersion:r.find(r=>r.id===c.revisionId)!.editVersion}))});}
   async function decide(sent:ProfileSubmitResult,rejected:SectionKind[]=[]){const profile=(await db.select().from(oldSchema.manufacturerProfile).where(eq(oldSchema.manufacturerProfile.id,g.profile)))[0]!,map=await oldMaps(db,{profileId:g.profile,organizationId:g.org,assignmentId:sent.assignmentId}),e=await oldEvidence(db,{profile,map});for(const f of e.filter(f=>f.subject.kind!=='file'&&f.subject.kind!=='section'))if(sent.sections.find(s=>s.revisionId===f.revisionId)!.reviewRequired)await review.decide(expert,sent.assignmentId,{subject:f.subject,outcome:'verified',comment:null});for(const x of sent.sections.filter(s=>s.reviewRequired))await review.decide(expert,sent.assignmentId,{subject:{kind:'section',sectionRevisionId:x.revisionId},outcome:rejected.includes(x.kind)?'rejected':'verified',comment:rejected.includes(x.kind)?'Correction':null});}
   await edit<MainInformationWrite>('main_information',d=>{d.sites.push({...d.sites[0]!,identityId:null,address:'Second site'});});const initial=await send();await review.take(expert,initial.assignmentId);await decide(initial);await review.submitResult(expert,initial.assignmentId);
   const c=(await editor.read(g.actor,'main_information')).data as {editable:MainInformationWrite};await edit<ProductsWrite>('products',d=>{d.products[0]!.productionSiteIdentityId=c.editable.sites[1]!.identityId!;});await edit<MainInformationWrite>('main_information',d=>{d.sites=d.sites.slice(1);});const changed=await send();await decide(changed,['products']);expect((await review.submitResult(expert,changed.assignmentId)).retainKinds).toContain('main_information');before=await hashes();
  });await applyAppRoleGrants(pool,role);priorGeneration=(await new ProfileFreshnessService(app,new AuditService(drizzle(app,{schema:s}) as Database)).read(g.actor)).generation;
 });
 afterAll(async()=>{await boss?.stop();if(!appClosed)await app?.end();if(pool){if(roleCreated)await pool.query(`drop owned by "${role}";drop role "${role}"`);await pool.end();}});
 it('preserves all old public-table hashes, immutable audit and exact80 policy; restores original decision applications',async()=>{
  const after=await hashes();for(const [table,hash] of Object.entries(before))expect(after[table],table).toBe(hash);writeFileSync(join(nativeContext().artifactsRoot,'stage7-pre38-hashes.json'),JSON.stringify({before,after:Object.fromEntries(Object.keys(before).map(k=>[k,after[k]])),oldTableCount:Object.keys(before).length,policyRows:80},null,2),{flag:'wx',mode:0o600});expect((await pool.query('select count(*)::int n from policy_rule')).rows[0].n).toBe(80);
  expect((await pool.query('select count(*)::int n from quarterly_review_applied where assignment_id in(select id from review_assignment where profile_id=$1)',[g.profile])).rows[0].n).toBe(2);expect((await pool.query('select count(*)::int n from quarterly_review_decision_applied where profile_id=$1',[g.profile])).rows[0].n).toBe(8);
 });
 it('unchanged already-finalized retained acceptance after upgrade never becomes a new freshness reset',async()=>{
  const db=drizzle(app,{schema:s}) as Database,audit=new AuditService(db),submit=new ProfileSubmitService(app,audit,boss,submissionHandlers()),review=new ProfileReviewService(app,audit,boss),c=await oldCandidates(drizzle(app,{schema:oldSchema}) as OldDatabase,{profileId:g.profile,organizationId:g.org}),r=(await pool.query('select id,edit_version from section_revision where organization_id=$1',[g.org])).rows;
  const sent=await submit.submit(g.actor,{operationKey:randomUUID(),accuracyConfirmed:true,expectedSections:c.map(c=>({kind:c.kind,revisionId:c.revisionId!,editVersion:r.find(r=>r.id===c.revisionId)!.edit_version}))});expect(sent.sections.find(x=>x.kind==='main_information')!.reviewRequired).toBe(false);
  for(const x of sent.sections.filter(x=>x.reviewRequired))await review.decide(expert,sent.assignmentId,{subject:{kind:'section',sectionRevisionId:x.revisionId},outcome:'rejected',comment:'Still needs correction'});await review.submitResult(expert,sent.assignmentId);expect((await new ProfileFreshnessService(app,audit).read(g.actor)).generation).toBe(priorGeneration);
 });
 it('nonnull legacy deadline without immutable sent evidence stops actual38 and preserves every old row/hash/journal without inference',async()=>{
  await boss.stop();await app.end();appClosed=true;await resetDatabase(pool);let old:Record<string,string>={},legacyProfile='',originalDate='';
  const migration=prepareFreshnessDatabase(pool,'current',async()=>{
   const fixture=await seedSubmissionProfile(pool);legacyProfile=fixture.profile;await pool.query("update manufacturer_profile set final_notice_due_at='2027-01-07' where id=$1",[legacyProfile]);originalDate=(await pool.query('select final_notice_due_at::text value from manufacturer_profile where id=$1',[legacyProfile])).rows[0].value;old=await hashes();
  });
  let failure:unknown;try{await migration;}catch(error){failure=error;}
  while((failure as {cause?:unknown})?.cause)failure=(failure as {cause:unknown}).cause;expect(failure).toMatchObject({code:'23514',message:'quarterly_deadline_reconciliation_required'});
  const after=await hashes();expect(after).toEqual(old);expect((await pool.query("select to_regclass('profile_update_status') value")).rows[0].value).toBeNull();expect((await pool.query('select count(*)::int n from drizzle.__drizzle_migrations')).rows[0].n).toBe(38);
  expect((await pool.query('select final_notice_due_at::text value from manufacturer_profile where id=$1',[legacyProfile])).rows[0].value).toBe(originalDate);
  writeFileSync(join(nativeContext().artifactsRoot,'stage7-ambiguous-deadline-rollback.json'),JSON.stringify({before:old,after,journalEntries:38,deadlinePreserved:true,failedMigration:'0038_quarterly_lifecycle',errorCode:'23514'},null,2),{flag:'wx',mode:0o600});
 });

});
