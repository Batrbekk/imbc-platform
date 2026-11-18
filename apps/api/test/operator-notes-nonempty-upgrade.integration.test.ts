import { writeNativeArtifact } from './support/native-artifacts.js';
import { nativeContext } from './support/native-cohort.js';
import 'reflect-metadata';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {drizzle} from 'drizzle-orm/node-postgres';
import {afterAll,beforeAll,describe,expect,it,vi} from 'vitest';
import {AuditService} from '../src/common/audit.service.js';
import {applyAppRoleGrants} from '../src/database/app-role.js';
import {applyOperatorNotesGrants} from '../src/database/operator-notes-grants.js';
import * as schema from '../src/database/schema/index.js';
import {OperatorNotesService} from '../src/modules/operator-notes/operator-notes.service.js';
import {openTestPool,resetDatabase} from './support/database.js';
import {migrateOperatorNotesDraft} from './support/operator-notes-database.js';
import {seedSubmissionProfile} from './support/profile-submit.js';
import { createPreFreshnessFixtureWorkflow as createVerifiedFixtureWorkflow } from './support/pre-freshness-verified-fixture.js';

/** Actual shared migrator + actual prior Submit/Review/DD/Survey writers. No source import/network/SMTP. */
describe.skipIf(!process.env.TEST_DATABASE_URL)('Operator notes unnumbered nonempty expand/replay/previous-writer compatibility',()=>{
 vi.setConfig({hookTimeout:60000,testTimeout:30000});
 let operator:import('../src/modules/auth/auth.types.js').AuthUser;
 let pool:pg.Pool,appPool:pg.Pool,w:Awaited<ReturnType<typeof createVerifiedFixtureWorkflow>>,g:Awaited<ReturnType<typeof seedSubmissionProfile>>;
 const role='imbc_operator_notes_upgrade_'+randomUUID().replaceAll('-','');let roleCreated=false;
 type Counts=Record<string,{n:number;hash:string}>;let before:Counts,after:Counts;
 const hashAll=async()=>{
  const result:Counts={},tables=(await pool.query("select schemaname,tablename from pg_tables where schemaname in ('public','pgboss_auth_test') and not(schemaname='public' and tablename in ('dictionary','policy_rule')) order by schemaname,tablename")).rows;
  for(const {schemaname,tablename}of tables)result[schemaname+'.'+tablename]=(await pool.query(`select count(*)::int n,
   md5(coalesce(string_agg(to_jsonb(t)::text,',' order by to_jsonb(t)::text),'')) hash from ${pg.escapeIdentifier(schemaname)}.${pg.escapeIdentifier(tablename)} t`)).rows[0];
  return result;
 };
 beforeAll(async()=>{
  if(new URL(process.env.TEST_DATABASE_URL!).port!==String(nativeContext().port))throw new Error('Verified disposable native database required');
  pool=openTestPool();await resetDatabase(pool);await migrateOperatorNotesDraft(pool,false);
  w=await createVerifiedFixtureWorkflow(pool);g=await seedSubmissionProfile(pool);await w.verify(g);await w.green(g);await w.addSurvey(g);
  await pool.query("insert into imbc_notes(profile_id,text,legacy) values($1,'Unresolved Operator notes-source sentinel',$2::jsonb)",
   [g.profile,JSON.stringify({unmappedStatus:'fixture_only',unconfirmedExecutionScale:'7',unmatchedProduct:'unresolved'})]);
  await pool.query("insert into site_survey_records(profile_id,result_yes,visit_from,source,comment) values($1,true,null,'migration','Unknown historical date retained')",[g.profile]);
  await pool.query("insert into notification(rule_code,recipient_email,language,dedup_key,related_object_type,related_object_id) values('NOT-11','historical@operator-upgrade.local','en',$1,'site_survey_notice',$2)",
   [randomUUID(),(await pool.query('select id from site_survey_notice_outbox where profile_id=$1',[g.profile])).rows[0].id]);
  const org=(await pool.query("insert into organizations(name,type) values('Legacy operator upgrade fixture','operator') returning id")).rows[0].id,
   account=(await pool.query("insert into user_accounts(organization_id,email,role,state,full_name) values($1,'legacy@operator-upgrade.local','operator','active','Original legacy author') returning id",[org])).rows[0];
  operator={id:account.id,organizationId:org,organizationType:'operator',role:'operator',email:'legacy@operator-upgrade.local',fullName:'Original legacy author',locale:'en'};
  await pool.query("insert into operator_notes(operator_org_id,profile_id,author_id,text) values($1,$2,$3,'Raw legacy note never reclassified')",[org,g.profile,account.id]);
  await pool.query("insert into works_with_marks(operator_org_id,profile_id,works_with,state,requested_by) values($1,$2,true,'waiting',$3)",[org,g.profile,account.id]);
  await pool.query("insert into imbc_requests(sender_id,operator_org_id,subject,message,profile_id) values($1,$2,'Legacy IMBC request','Raw untouched',$3)",[account.id,org,g.profile]);
  await pool.query("insert into operator_requests(sender_id,operator_org_id,profile_id,free_text) values($1,$2,$3,'Legacy separate manufacturer ask')",[account.id,org,g.profile]);
  before=await hashAll();await migrateOperatorNotesDraft(pool);after=await hashAll();
  await pool.query(`create role ${pg.escapeIdentifier(role)} nologin`);roleCreated=true;await applyAppRoleGrants(pool,role);
  const client=await pool.connect();try{await client.query('begin');await applyOperatorNotesGrants(client,role);await client.query('commit');}finally{client.release();}
  appPool=new pg.Pool({connectionString:process.env.TEST_DATABASE_URL,options:`-c role=${role}`,max:5});
 });
 afterAll(async()=>{await appPool?.end();await w?.close();if(roleCreated){await pool.query(`drop owned by ${pg.escapeIdentifier(role)}`);await pool.query(`drop role ${pg.escapeIdentifier(role)}`);}await pool?.end();});
 it('preserves every old table and nonempty canonical decisions/history/file pins/outbox/legacy/journal',()=>{
  for(const name of Object.keys(before))expect(after[name],name).toEqual(before[name]);
  for(const name of ['review_assignment','review_decision','diligence_operation','site_survey_record','site_survey_operation','site_survey_notice_outbox','notification','file_version','imbc_notes','operator_notes','works_with_marks','imbc_requests','operator_requests'])
   expect(before['public.'+name]?.n,name).toBeGreaterThan(0);
  writeNativeArtifact('current35-nonempty.json',JSON.stringify({migration:'actual no-scan AGAR34→operator_note35 applyMigrations',
   before,after,oldTables:Object.keys(before).length,nonempty:Object.values(before).filter(v=>v.n>0).length,oldRows:Object.values(before).reduce((n,v)=>n+v.n,0)},null,2)+'\n');
 });
 it('replays the actual production migrator without rewriting retained rows',async()=>{
  const current=await hashAll();await migrateOperatorNotesDraft(pool);expect(await hashAll()).toEqual(current);
 });
 it('new restricted Operator notes writer preserves audit/operation privileges beside previous state',async()=>{
  const db=drizzle(appPool,{schema,casing:'snake_case'}),records=new OperatorNotesService(appPool,new AuditService(db)),
   row=await records.create(operator,g.profile,{body:'Canonical new note is distinct from raw legacy'},randomUUID());
  expect(row).toMatchObject({authorId:operator.id,operatorOrganizationId:operator.organizationId,deletedAt:null});
  expect((await pool.query('select count(*)::int n from operator_note')).rows[0].n).toBe(1);
  expect((await pool.query('select text from operator_notes')).rows[0].text).toBe('Raw legacy note never reclassified');
  const grants=(await appPool.query("select has_table_privilege(current_user,'operator_note','INSERT') as record_insert,has_table_privilege(current_user,'operator_note_operation','UPDATE') as operation_update,has_table_privilege(current_user,'operator_note_operation','DELETE') as operation_delete,has_table_privilege(current_user,'audit_entries','UPDATE') as audit_update")).rows[0];
  expect(grants).toEqual({record_insert:true,operation_update:false,operation_delete:false,audit_update:false});
 });
 it('previous Submit/Review/DD and Survey publication still work after the additive expand',async()=>{
  const fresh=await seedSubmissionProfile(pool);await w.verify(fresh);await w.green(fresh);const survey=await w.addSurvey(fresh);
  expect(survey.profileId).toBe(fresh.profile);expect((await pool.query('select tier from catalog_visible where profile_id=$1',[fresh.profile])).rows[0].tier).toBe('tier_2');
  expect((await pool.query('select state,generation::text as generation from site_survey_notice_outbox where profile_id=$1',[fresh.profile])).rows[0]).toEqual({state:'pending',generation:'1'});
 });
});
