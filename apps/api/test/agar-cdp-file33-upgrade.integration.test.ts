import { readHistoricalFile } from './support/historical-file-fixtures.js';
import { nativeContainerId } from './support/native-cohort.js';
import { writeNativeArtifact } from './support/native-artifacts.js';
import { nativeContext } from './support/native-cohort.js';
import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import type pg from 'pg';
import { beforeAll,afterAll,describe,expect,it,vi } from 'vitest';
import { openTestPool,resetDatabase } from './support/database.js';
import { migrateAgarDraft } from './support/agar-database.js';
import { PRE_REQUESTS_POLICY_RULES } from '@imbc/contracts';

const DUMP_HASH='beabaa194f41e95fe4ba77246a17ae2fc6a4a887dd0cdd8ce66ca5e723582171';
/** Exact c517 post33 synthetic dump; preserve original archives/audit/receipts and schema dependencies byte-for-byte. */
describe.skipIf(!process.env.TEST_DATABASE_URL)('AGAR actual34 additive upgrade on complete immutable file33 cohort',()=>{
 vi.setConfig({hookTimeout:60000,testTimeout:30000});let pool:pg.Pool;
 type Fact={count:number;sha256:string};let before:Record<string,Fact>,after:Record<string,Fact>,journal:{hash:string;created_at:string}[];
 type Policy={role:string;dataClass:string;action:string;condition:string;effect:string};let oldPolicy:Policy[],currentPolicy:Policy[];
 const policyRows=async()=>(await pool.query('select role,data_class as "dataClass",action,condition,effect from policy_rule')).rows as Policy[];
 const policyKey=(row:Policy)=>[row.role,row.dataClass,row.action,row.condition,row.effect].join(':');
 const ordered=(rows:readonly Policy[])=>[...rows].sort((a,b)=>policyKey(a)<policyKey(b)?-1:policyKey(a)>policyKey(b)?1:0);
 const lpsAdditions:Policy[]=[
  {role:'administrator',dataClass:'g_lps',action:'lps.read',condition:'none',effect:'allow'},
  {role:'administrator',dataClass:'g_lps',action:'lps.edit',condition:'none',effect:'allow'},
  {role:'administrator',dataClass:'g_lps',action:'lps.dashboard',condition:'none',effect:'allow'},
  {role:'director',dataClass:'g_lps',action:'lps.edit',condition:'none',effect:'allow'},
 ];
 const facts=async()=>{
  const result:Record<string,Fact>={};const tables=(await pool.query("select schemaname,tablename from pg_tables where schemaname in ('public','pgboss_auth_test') order by 1,2")).rows;
  for(const {schemaname,tablename}of tables){const name=schemaname+'.'+tablename;result[name]=(await pool.query(`select count(*)::int count,encode(sha256(convert_to(coalesce(string_agg(to_jsonb(t)::text,E'\\n' order by to_jsonb(t)::text),''),'UTF8')),'hex') sha256 from "${schemaname}"."${tablename}" t`)).rows[0];}
  return result;
 };
 beforeAll(async()=>{
  if(new URL(process.env.TEST_DATABASE_URL!).port!==String(nativeContext().port))throw new Error('Verified disposable native database required');
  const dump=readHistoricalFile('file33.dump');expect(createHash('sha256').update(dump).digest('hex')).toBe(DUMP_HASH);
  const info=JSON.parse(execFileSync('docker',['inspect',nativeContainerId()],{encoding:'utf8'})) as {Config:{Env:string[]}}[];
  const privateVars=Object.fromEntries(info[0]!.Config.Env.map(s=>{const i=s.indexOf('=');return[s.slice(0,i),s.slice(i+1)];}));
  pool=openTestPool();await resetDatabase(pool);
  const restored=spawnSync('docker',['exec','-i',nativeContainerId(),'pg_restore','-U',privateVars.POSTGRES_USER??'postgres','-d','imbc_auth_test','--no-owner','--no-acl','--exit-on-error'],{input:dump,stdio:['pipe','ignore','pipe']});
  if(restored.status!==0)throw new Error('Exact disposable synthetic post33 restore failed');
  before=await facts();oldPolicy=await policyRows();journal=(await pool.query('select hash,created_at::text from drizzle.__drizzle_migrations order by id')).rows;
  expect(journal).toHaveLength(34);await migrateAgarDraft(pool);after=await facts();currentPolicy=await policyRows();
 });
 afterAll(async()=>{await pool?.end();});
 it('post33 cohort141tables/322rows retains exact business/archive facts while GEN10 adds only four approved LPS policy rules',()=>{
  expect(Object.keys(before)).toHaveLength(141);expect(Object.values(before).reduce((n,t)=>n+t.count,0)).toBe(322);
  for(const [name,fact]of Object.entries(before))if(name!=='public.policy_rule')expect(after[name],name).toEqual(fact);
  expect(oldPolicy).toHaveLength(76);expect(currentPolicy).toHaveLength(80);
  expect(ordered(currentPolicy)).toEqual(ordered([...oldPolicy,...lpsAdditions]));
  // Migration 0039 adds the remaining three request-read rules after this historical boundary.
  expect(ordered(currentPolicy)).toEqual(ordered(PRE_REQUESTS_POLICY_RULES));
  for(const name of ['file_scan_migration_archive','file_scan_queue_archive','file_storage_reconciliation','file_cutover_state','site_survey_operation','diligence_operation','audit_entries','file_version','review_decision','notification','site_survey_notice_outbox'])expect(before['public.'+name]!.count,name).toBeGreaterThan(0);
  for(const name of ['agar_cdp_record','agar_cdp_operation','catalog_tier3_product'])expect(after['public.'+name]!.count).toBe(0);
  writeNativeArtifact('agar33-to34.json',JSON.stringify({dumpSHA256:DUMP_HASH,before,after,oldTables:Object.keys(before).length,oldRows:322,policyMigration:{before:oldPolicy,after:currentPolicy,approvedAdditions:lpsAdditions},behavior:'Actual applyMigrations33→34; non-policy cohort facts exact; GEN10 applies only four approved LPS additions; no raw-source backfill or publication bootstrap claim'},null,2)+'\n');
 });
 it('actual shared journal appends only34 and replay does not rewrite any cohort fact or migration hash',async()=>{
  const applied=(await pool.query('select hash,created_at::text from drizzle.__drizzle_migrations order by id')).rows;expect(applied).toHaveLength(35);expect(applied.slice(0,34)).toEqual(journal);
  const sql=readFileSync(new URL('../drizzle/0034_agar_cdp_records.sql',import.meta.url));expect(applied.at(-1)!.hash).toBe(createHash('sha256').update(sql).digest('hex'));
  const current=await facts();await migrateAgarDraft(pool);expect(await facts()).toEqual(current);expect((await pool.query('select hash,created_at::text from drizzle.__drizzle_migrations order by id')).rows).toEqual(applied);
 });
 it('actual native shape matches fresh metadata with immutable file pins and deferred complete operation FK',async()=>{
  const cols=(await pool.query("select column_name from information_schema.columns where table_name='file_version' and table_schema='public'")).rows.map(r=>r.column_name);
  expect(cols).toContain('storage_verified_at');for(const name of ['scan_state','scanned_at','rejection_reason'])expect(cols).not.toContain(name);
  const fk=(await pool.query("select condeferrable,condeferred from pg_constraint where conname='agar_cdp_operation_record_scope_fk'")).rows[0];expect(fk).toEqual({condeferrable:true,condeferred:true});
  expect((await pool.query("select enum_range(null::agar_cdp_status)::text as statuses")).rows[0].statuses).toBe('{requested,shortlisted,visit_done,technical_assessment_done,report_issued,recommendations_in_progress,recommendation_issued,paused,discontinued}');
  expect((await pool.query("select to_regprocedure('agar_cdp_utf16_length(text)') as obsolete")).rows[0].obsolete).toBeNull();
 });
});
