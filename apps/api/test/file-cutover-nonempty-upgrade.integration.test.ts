import { PRE_REQUESTS_POLICY_RULES } from '@imbc/contracts';
import { readNativeSeedProof } from './support/native-artifacts.js';
import { legacySeedProofSchema } from './support/historical-file-fixtures.js';
import { writeNativeArtifact } from './support/native-artifacts.js';
import { nativeContext } from './support/native-cohort.js';
import {fileURLToPath} from 'node:url';
import pg from 'pg';
import type {Readable} from 'node:stream';
import {describe,it,expect} from 'vitest';
import {applyMigrations} from '../src/database/migrator.js';
import {reconcileLegacyFileStorage} from '../src/modules/files/file-storage-reconciliation.js';
import {retireLegacyFileQueues} from '../src/modules/files/legacy-file-queues.js';
import {ObjectStorageError,type ObjectStorage} from '../src/modules/files/object-storage.js';
import {openTestPool} from './support/database.js';
type Proof={jobPartitions:{id:string;partition:string}[];before:Record<string,{n:number;hash:string}>;card:{profile_id:string;organization_id:string;tier:string};notice:{profile_id:string;organization_id:string;generation:string;site_surveyed:boolean};pins:{id:string;file_object_id:string;file_version_id:string};nonempty:number;rows:number};
class ActualMissing implements ObjectStorage {reads=0;async get():Promise<Readable>{this.reads++;throw new ObjectStorageError('get','NoSuchKey')}async put(){throw new Error('Missing source is never fabricated')}async copy(){throw new Error('Missing source is never fabricated')}async remove(){throw new Error('Historical source is never deleted')}};
// Purposefully separate no-reset harness, run immediately after isolated legacy-seed source. Never shared55433/35.
describe.skipIf(!process.env.TEST_DATABASE_URL)('073 actual nonempty old-runtime31→prepare32→storage→final33 current writer',()=>{
it('preserves exact old table/receipt/journal/queue hashes, retaining missing Survey old card as mandatory readiness reconciliation input',async()=>{
 if(new URL(process.env.TEST_DATABASE_URL!).port!==String(nativeContext().port))throw new Error('Verified disposable native database required');
 const pool=openTestPool(),before=legacySeedProofSchema.parse(readNativeSeedProof()) as Proof,folder=fileURLToPath(new URL('../drizzle',import.meta.url));
 type Policy={role:string;dataClass:string;action:string;condition:string;effect:string};
 const policyRows=async()=>(await pool.query('select role,data_class as "dataClass",action,condition,effect from policy_rule')).rows as Policy[];
 const key=(p:Policy)=>[p.role,p.dataClass,p.action,p.condition,p.effect].join(':');
 const ordered=(v:readonly Policy[])=>[...v].sort((a,b)=>key(a)<key(b)?-1:key(a)>key(b)?1:0);
 const additions:Policy[]=[
  {role:'administrator',dataClass:'g_lps',action:'lps.read',condition:'none',effect:'allow'},
  {role:'administrator',dataClass:'g_lps',action:'lps.edit',condition:'none',effect:'allow'},
  {role:'administrator',dataClass:'g_lps',action:'lps.dashboard',condition:'none',effect:'allow'},
  {role:'director',dataClass:'g_lps',action:'lps.edit',condition:'none',effect:'allow'},
 ];
 let oldPolicy:Policy[],currentPolicy:Policy[];
 const assertCurrentPolicy=async()=>{
  currentPolicy=await policyRows();expect(oldPolicy).toHaveLength(76);expect(currentPolicy).toHaveLength(80);
  expect(ordered(currentPolicy)).toEqual(ordered([...oldPolicy,...additions]));
  // Migration 0039 adds the remaining three request-read rules after this historical boundary.
  expect(ordered(currentPolicy)).toEqual(ordered(PRE_REQUESTS_POLICY_RULES));
 };

 const hash=async(name:string,mode:'raw'|'prepare'|'final'='raw')=>{
  const [scope,table]=name.split('.') as [string,string];const escaped=pg.escapeIdentifier(scope)+'.'+pg.escapeIdentifier(table);
  let rows=`select to_jsonb(t)as row from ${escaped}t`;
  if(scope==='drizzle')rows=`select to_jsonb(t)as row from ${escaped}t where id<=32`;
  if(name==='public.file_version'&&mode!=='raw')rows=mode==='prepare'?`select to_jsonb(t)-'storage_verified_at' as row from ${escaped}t`:`select (to_jsonb(t)-'storage_verified_at')||jsonb_build_object('scan_state',a.original_scan_state,'scanned_at',a.original_scanned_at,'rejection_reason',a.original_rejection_reason)as row from ${escaped}t join file_scan_migration_archive a on a.version_id=t.id`;
  if(name==='public.site_survey_operation'&&mode!=='raw')rows=`select to_jsonb(t)-'view_contract_version' as row from ${escaped}t`;
  if(scope==='pgboss_auth_test'&&['queue','schedule','job'].includes(table)&&mode==='final')rows+=` union all select original_row as row from file_scan_queue_archive where schema_name='pgboss_auth_test' and object_kind=${pg.escapeLiteral(table)}`;
  if(scope==='pgboss_auth_test'&&table.startsWith('job_')&&mode==='final'){const ids=before.jobPartitions.filter(p=>p.partition===name).map(p=>p.id);if(ids.length)rows+=` union all select original_row as row from file_scan_queue_archive where schema_name='pgboss_auth_test' and object_kind='job' and object_id in (${ids.map(pg.escapeLiteral).join(',')})`;}
  return(await pool.query(`select count(*)::int n,md5(coalesce(string_agg(row::text,','order by row::text),''))hash from (${rows})q`)).rows[0];
 };
 try {
  // Actual seed source has exited, no queue handlers or byte operations exist. Check its lease/process boundary.
  const proof={assertDrained:async()=>{expect((await pool.query("select count(*)::int n from pg_stat_activity where application_name='legacy-scan-test-process'")).rows[0].n).toBe(0)}};
  for(const [name,value]of Object.entries(before.before))expect(await hash(name),name).toEqual(value);
  oldPolicy=await policyRows();expect(oldPolicy).toHaveLength(76);
  await applyMigrations(pool,folder,undefined,{untilTag:'0032_file_cutover_prepare'});
  for(const [name,value]of Object.entries(before.before))if(name!=='public.policy_rule')expect(await hash(name,'prepare'),name).toEqual(value);
  await assertCurrentPolicy();
  expect((await pool.query('select count(*)::int n from file_scan_migration_archive')).rows[0].n).toBe(before.before['public.file_version']!.n);
  await expect(applyMigrations(pool,folder,undefined,{untilTag:'0033_file_cutover_final'})).rejects.toMatchObject({cause:{code:'23514'}});
  const retirement=await retireLegacyFileQueues(pool,'pgboss_auth_test',proof);expect(retirement.retired).toBe(2);expect(retirement.archived).toBeGreaterThan(2);
  const storage=new ActualMissing(),result=await reconcileLegacyFileStorage(pool,storage,{filesBucket:'files',legacyBucket:'old-private',drain:proof});
  expect(result.checked).toBe(before.before['public.file_version']!.n);expect(result.results.storage_unavailable).toBe(0);expect(result.results.verified).toBe(0);expect(storage.reads).toBeGreaterThan(0);
  expect((await pool.query('select result from file_storage_reconciliation where version_id=$1 order by checked_at desc limit 1',[before.pins.file_version_id])).rows[0].result).toBe('missing');
  await applyMigrations(pool,folder,undefined,{untilTag:'0033_file_cutover_final'});const after:typeof before.before={};for(const [name,value]of Object.entries(before.before)){after[name]=await hash(name,'final');if(name!=='public.policy_rule')expect(after[name],name).toEqual(value)}
  await assertCurrentPolicy();
  await applyMigrations(pool,folder,undefined,{untilTag:'0033_file_cutover_final'});await assertCurrentPolicy();for(const [name,value]of Object.entries(after))expect(await hash(name,'final'),name).toEqual(value);
  expect((await pool.query('select file_content_available($1)available',[before.pins.file_version_id])).rows[0].available).toBe(false);
  // File migration owns evidence/history only. Root MUST resolve this exact mismatch before readiness.
  const card=(await pool.query('select organization_id,profile_id,tier from catalog_visible where profile_id=$1',[before.card.profile_id])).rows[0];expect(card).toEqual(before.card);
  const notice=(await pool.query('select profile_id,organization_id,generation::text generation,site_surveyed from site_survey_publication_state where profile_id=$1',[before.card.profile_id])).rows[0];expect(notice).toEqual(before.notice);
  const actual=(await pool.query("select exists(select 1 from site_survey_record r join file_version v on v.id=r.file_version_id and v.file_object_id=r.file_object_id join file_object f on f.id=v.file_object_id where r.profile_id=$1 and r.result='yes' and file_content_available(v.id))as qualifies",[before.card.profile_id])).rows[0].qualifies;expect(actual).toBe(false);
  const output={bounded:'actual31 source→32 prepare→mandatorydrain→checkedexplicitoutcomes→33/replay, not current application readiness',before:before.before,after,policyMigration:{before:oldPolicy,after:currentPolicy!,approvedAdditions:additions},nonempty:before.nonempty,rows:before.rows,retirement,results:result.results,requiredRootReconciliation:{scope:before.card,expectedPersisted:before.notice,pins:before.pins,effectiveSiteSurveyed:false,expectedStoredTier:'tier_1',mustRefreshBeforeServing:true}};
  writeNativeArtifact('paired-current33-nonempty.json',JSON.stringify(output,null,2)+'\n');
 }finally{await pool.end()}
});});
