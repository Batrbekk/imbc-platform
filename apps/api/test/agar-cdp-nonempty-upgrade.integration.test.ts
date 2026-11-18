import { writeNativeArtifact } from './support/native-artifacts.js';
import { nativeContext } from './support/native-cohort.js';
import 'reflect-metadata';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {drizzle} from 'drizzle-orm/node-postgres';
import {afterAll,beforeAll,describe,expect,it,vi} from 'vitest';
import {AuditService} from '../src/common/audit.service.js';
import {applyAppRoleGrants} from '../src/database/app-role.js';
import {applyAgarCdpGrants} from '../src/database/agar-cdp-grants.js';
import * as schema from '../src/database/schema/index.js';
import {AgarCdpPublicationService} from '../src/modules/agar-cdp/agar-cdp-publication.service.js';
import {AgarCdpService} from '../src/modules/agar-cdp/agar-cdp.service.js';
import {openTestPool,resetDatabase} from './support/database.js';
import {migrateAgarDraft} from './support/agar-database.js';
import {seedSubmissionProfile} from './support/profile-submit.js';
import { createPreFreshnessFixtureWorkflow as createVerifiedFixtureWorkflow } from './support/pre-freshness-verified-fixture.js';

/** Actual shared migrator + actual prior Submit/Review/DD/Survey writers. No source import/network/SMTP. */
describe.skipIf(!process.env.TEST_DATABASE_URL)('AGAR unnumbered nonempty expand/replay/previous-writer compatibility',()=>{
 vi.setConfig({hookTimeout:60000,testTimeout:30000});
 let pool:pg.Pool,appPool:pg.Pool,w:Awaited<ReturnType<typeof createVerifiedFixtureWorkflow>>,g:Awaited<ReturnType<typeof seedSubmissionProfile>>;
 const role='imbc_agar_upgrade_'+randomUUID().replaceAll('-','');let roleCreated=false;
 type Counts=Record<string,{n:number;hash:string}>;let before:Counts,after:Counts;
 const hashAll=async()=>{
  const result:Counts={},tables=(await pool.query("select schemaname,tablename from pg_tables where schemaname in ('public','pgboss_auth_test') and not(schemaname='public' and tablename in ('dictionary','policy_rule')) order by schemaname,tablename")).rows;
  for(const {schemaname,tablename}of tables)result[schemaname+'.'+tablename]=(await pool.query(`select count(*)::int n,
   md5(coalesce(string_agg(to_jsonb(t)::text,',' order by to_jsonb(t)::text),'')) hash from ${pg.escapeIdentifier(schemaname)}.${pg.escapeIdentifier(tablename)} t`)).rows[0];
  return result;
 };
 beforeAll(async()=>{
  if(new URL(process.env.TEST_DATABASE_URL!).port!==String(nativeContext().port))throw new Error('Verified disposable native database required');
  pool=openTestPool();await resetDatabase(pool);await migrateAgarDraft(pool,false);
  w=await createVerifiedFixtureWorkflow(pool);g=await seedSubmissionProfile(pool);await w.verify(g);await w.green(g);await w.addSurvey(g);
  await pool.query("insert into imbc_notes(profile_id,text,legacy) values($1,'Unresolved AGAR-source sentinel',$2::jsonb)",
   [g.profile,JSON.stringify({unmappedStatus:'fixture_only',unconfirmedExecutionScale:'7',unmatchedProduct:'unresolved'})]);
  await pool.query("insert into site_survey_records(profile_id,result_yes,visit_from,source,comment) values($1,true,null,'migration','Unknown historical date retained')",[g.profile]);
  await pool.query("insert into notification(rule_code,recipient_email,language,dedup_key,related_object_type,related_object_id) values('NOT-11','historical@agar-upgrade.local','en',$1,'site_survey_notice',$2)",
   [randomUUID(),(await pool.query('select id from site_survey_notice_outbox where profile_id=$1',[g.profile])).rows[0].id]);
  before=await hashAll();await migrateAgarDraft(pool);after=await hashAll();
  await pool.query(`create role ${pg.escapeIdentifier(role)} nologin`);roleCreated=true;await applyAppRoleGrants(pool,role);
  const client=await pool.connect();try{await client.query('begin');await applyAgarCdpGrants(client,role);await client.query('commit');}finally{client.release();}
  appPool=new pg.Pool({connectionString:process.env.TEST_DATABASE_URL,options:`-c role=${role}`,max:5});
 });
 afterAll(async()=>{await appPool?.end();await w?.close();if(roleCreated){await pool.query(`drop owned by ${pg.escapeIdentifier(role)}`);await pool.query(`drop role ${pg.escapeIdentifier(role)}`);}await pool?.end();});
 it('preserves every old table and nonempty canonical decisions/history/file pins/outbox/legacy/journal',()=>{
  for(const name of Object.keys(before))expect(after[name],name).toEqual(before[name]);
  for(const name of ['review_assignment','review_decision','diligence_operation','site_survey_record','site_survey_operation','site_survey_notice_outbox','notification','file_version','imbc_notes'])
   expect(before['public.'+name]?.n,name).toBeGreaterThan(0);
  writeNativeArtifact('current34-nonempty.json',JSON.stringify({migration:'actual file33→AGAR34 applyMigrations',
   before,after,oldTables:Object.keys(before).length,nonempty:Object.values(before).filter(v=>v.n>0).length,oldRows:Object.values(before).reduce((n,v)=>n+v.n,0)},null,2)+'\n');
 });
 it('replays the actual production migrator without rewriting retained rows',async()=>{
  const current=await hashAll();await migrateAgarDraft(pool);expect(await hashAll()).toEqual(current);
 });
 it('new restricted AGAR writer preserves audit/operation privileges beside previous state',async()=>{
  const db=drizzle(appPool,{schema,casing:'snake_case'}),records=new AgarCdpService(appPool,new AuditService(db),new AgarCdpPublicationService()),
   product=(await pool.query('select id from product_line_identity where profile_id=$1 limit 1',[g.profile])).rows[0].id;
  const row=await records.create(w.expert,g.profile,{productLineIdentityId:product,status:'shortlisted',executionPercent:null,reportFileId:null,comment:'Local upgrade fixture'},randomUUID());
  expect(row).toMatchObject({kind:'agar',status:'shortlisted',reportFileId:null});
  const grants=(await appPool.query("select has_table_privilege(current_user,'agar_cdp_record','INSERT') as record_insert,has_table_privilege(current_user,'agar_cdp_operation','UPDATE') as operation_update,has_table_privilege(current_user,'agar_cdp_operation','DELETE') as operation_delete,has_table_privilege(current_user,'audit_entries','UPDATE') as audit_update")).rows[0];
  expect(grants).toEqual({record_insert:true,operation_update:false,operation_delete:false,audit_update:false});
 });
 it('previous Submit/Review/DD and Survey publication still work after the additive expand',async()=>{
  const fresh=await seedSubmissionProfile(pool);await w.verify(fresh);await w.green(fresh);const survey=await w.addSurvey(fresh);
  expect(survey.profileId).toBe(fresh.profile);expect((await pool.query('select tier from catalog_visible where profile_id=$1',[fresh.profile])).rows[0].tier).toBe('tier_2');
  expect((await pool.query('select state,generation::text as generation from site_survey_notice_outbox where profile_id=$1',[fresh.profile])).rows[0]).toEqual({state:'pending',generation:'1'});
 });
});
