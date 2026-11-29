import { nativeContext } from './support/native-cohort.js';
import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { beforeAll,afterAll,beforeEach,describe,expect,it } from 'vitest';
import { AuditService } from '../src/common/audit.service.js';
import type { Database } from '../src/database/database.module.js';
import { applyMigrations } from '../src/database/migrator.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import { withQueueTransaction } from '../src/database/transaction.js';
import * as schema from '../src/database/schema/index.js';
import type { AuthContext,AuthUser } from '../src/modules/auth/auth.types.js';
import type { Env } from '../src/config/env.js';
import { FilesService } from '../src/modules/files/files.service.js';
import { ObjectStorageError,type ObjectStorage } from '../src/modules/files/object-storage.js';
import { reconcileLegacyFileStorage } from '../src/modules/files/file-storage-reconciliation.js';
import { retireLegacyFileQueues } from '../src/modules/files/legacy-file-queues.js';
import { SiteSurveyService,surveyCreateFingerprint } from '../src/modules/site-survey/site-survey.service.js';
import { normalizeSurveyRecord,type SurveyStoredRecord } from '../src/modules/site-survey/survey-store.js';
import { replaceSurveyRecord as replaceLegacyRecord } from './legacy-scan-runtime/survey-operation.js';
import { DiligenceService } from '../src/modules/due-diligence/diligence.service.js';
import { DiligenceUploadService } from '../src/modules/due-diligence/diligence-upload.service.js';
import { SiteSurveyUploadService } from '../src/modules/site-survey/site-survey-upload.service.js';
import type { SurveyPublication } from '../src/modules/site-survey/survey-operation.js';
import { openTestPool,resetDatabase } from './support/database.js';
const folder=fileURLToPath(new URL('../drizzle',import.meta.url)),body=Buffer.from('%PDF-1.7\n1 0 obj<<>>endobj\n%%EOF\n'),checksum=createHash('sha256').update(body).digest('hex');
class Storage implements ObjectStorage {
 data=new Map<string,Buffer>();async put(b:string,k:string,v:Buffer){this.data.set(b+'/'+k,Buffer.from(v))}async get(b:string,k:string){const v=this.data.get(b+'/'+k);if(!v)throw new ObjectStorageError('get','NoSuchKey');return Readable.from(v)}
 async copy(b:string,k:string,t:string){const v=this.data.get(b+'/'+k);if(!v)throw new ObjectStorageError('copy','NoSuchKey');await this.put(t,k,v)}async remove(b:string,k:string){this.data.delete(b+'/'+k)}
}
const upload={bytes:body,checksum,originalName:'signed.pdf',declaredMediaType:'application/pdf',mediaType:'application/pdf'} as const;
const boundary:SurveyPublication={observeBeforeMutation:async(_tx,scope)=>({...scope,asOfAlmatyDate:'2026-11-16',effectiveBefore:{summary:{siteSurveyed:false,siteSurveyedOn:null,currentSurveyId:null},effectiveUntil:null},persistedBefore:{siteSurveyed:false,generation:0n,effectiveUntil:null}}),refreshAfterMutation:async()=>undefined};
// Publication port is explicit: these probes prove file/receipt/service native behavior, not NOT11 delivery.
describe.skipIf(!process.env.TEST_DATABASE_URL)('073fe16 Survey/DD current + immutable receipt compatibility actual restricted PG', { timeout: 30_000 }, ()=>{
 let pool:pg.Pool,app:pg.Pool,db:Database,audit:AuditService,files:FilesService,storage:Storage,expert:AuthUser,director:AuthUser,org:string,profile:string,role:string;
 beforeAll(()=>{if(new URL(process.env.TEST_DATABASE_URL!).port!==String(nativeContext().port))throw new Error('Verified disposable native database required');pool=openTestPool()});
 beforeEach(async()=>{await resetDatabase(pool);storage=new Storage()});afterAll(()=>pool?.end());
 const setup=async(legacy=false)=>{
  await applyMigrations(pool,folder,undefined,legacy?{untilTag:'0031_canonical_imbc_records'}:undefined);
  org=(await pool.query("insert into organizations(type,name,bin)values('manufacturer','Receipt fixture','271000007777')returning id")).rows[0].id;
  profile=(await pool.query('insert into manufacturer_profile(organization_id)values($1)returning id',[org])).rows[0].id;
  const imbc=(await pool.query("select id from organizations where type='imbc'")).rows[0].id;
  for(const value of ['expert','director']as const){const account=(await pool.query('insert into user_accounts(organization_id,role,state,email,full_name)values($1,$2,\'active\',$3,$4)returning id',[imbc,value,value+'@receipt.invalid',value==='expert'?'Original expert':'Director'])).rows[0];const actor:AuthUser={id:account.id,organizationId:imbc,organizationType:'imbc',role:value,email:value+'@receipt.invalid',fullName:value==='expert'?'Original expert':'Director',locale:'en'};if(value==='expert')expert=actor;else director=actor;}
  role='cutover_receipt_'+randomUUID().replaceAll('-','');const password=randomUUID();await pool.query(`create role ${pg.escapeIdentifier(role)} login password ${pg.escapeLiteral(password)}`);await applyAppRoleGrants(pool,role);
  const dsn=new URL(process.env.TEST_DATABASE_URL!);dsn.username=role;dsn.password=password;app=new pg.Pool({connectionString:dsn.href,max:5});db=drizzle(app,{schema,casing:'snake_case'})as Database;audit=new AuditService(db);files=new FilesService(db,{}as never,storage,{S3_BUCKET_FILES:'files'}as Env,audit);
 };
 const cleanup=async()=>{await app?.end();if(role){await pool.query(`drop owned by ${pg.escapeIdentifier(role)}`);await pool.query(`drop role ${pg.escapeIdentifier(role)}`)}};
 const asAuth=(actor:AuthUser):AuthContext=>({user:actor,sessionId:randomUUID(),mfaPassed:true,responsibilityAccepted:true});
 const recordBody=(id:string)=>({visitStartedOn:'2020-05-10',visitEndedOn:null,result:'yes' as const,expiresOn:null,comment:'Signed visit',reportFileId:id});
 it('new Survey upload is available but ClassC bytes are closed until exact sealed record capture; version2 replay retains original metadata',async()=>{try{
  await setup();const uploads=new SiteSurveyUploadService(app,files,audit),service=new SiteSurveyService(app,audit,boundary),candidate=await uploads.upload(expert,profile,upload,null);
  expect(candidate.upload).toMatchObject({contentAvailable:true,canDownload:false});await expect(files.open(asAuth(expert),candidate.upload.fileId,null,null)).rejects.toMatchObject({code:'forbidden'});
  const input=recordBody(candidate.upload.fileId),key=randomUUID(),created=await service.create(expert,profile,input,key);
  expect(created.report).toMatchObject({versionId:candidate.upload.versionId,contentAvailable:true,canDownload:true});const opened=await files.open(asAuth(director),candidate.upload.fileId,1,null);for await(const chunk of opened.stream)expect(Buffer.from(chunk)).toEqual(body);
  await pool.query('update user_accounts set full_name=\'Renamed later\' where id=$1',[expert.id]);const replay=await service.create(expert,profile,input,key);expect(replay.recordedByName).toBe('Original expert');expect(replay.report).toEqual(created.report);
  expect((await pool.query('select view_contract_version from site_survey_operation')).rows[0].view_contract_version).toBe(2);
  const history=await service.history(director,profile,created.id,{});expect(history.items[0]?.after).toEqual(replay);
 }finally{await cleanup()}});
 for(const variant of ['version1','version3','extraScan']as const)it('fully correlated new native Survey transaction rejects '+variant+' with audit/operation/record rollback',async()=>{try{
  await setup();const uploads=new SiteSurveyUploadService(app,files,audit),candidate=await uploads.upload(expert,profile,upload,null);const baseline=(await pool.query('select count(*)::int n from audit_entries')).rows[0].n;
  const run=()=>withQueueTransaction(app,async(tx)=>{
    const at=(await tx.execute<{at:string}>(sql`select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')as at`)).rows[0]!.at,id=randomUUID(),operation=randomUUID();
    const raw=await normalizeSurveyRecord(tx,{id,profile_id:profile,organization_id:org,visit_started_on:'2020-05-10',visit_ended_on:null,result:'yes',file_object_id:candidate.upload.fileId,file_version_id:candidate.upload.versionId,expires_on:null,comment:'Native complete shape',source:'expert',recorded_by:expert.id,recorded_at:at,updated_at:at});
    const view=(await tx.execute<{view:Record<string,unknown>}>(sql`select site_survey_record_view(${JSON.stringify(raw)}::jsonb)as view`)).rows[0]!.view;
    if(variant==='extraScan')view.report={...(view.report as Record<string,unknown>),scanState:'passed',rejectionReason:null};
    const fingerprint=surveyCreateFingerprint(recordBody(candidate.upload.fileId)),diff={operationId:operation,actor:{type:'user',id:expert.id},before:null,after:raw,beforeView:null,afterView:view,requestFingerprint:fingerprint};
    const auditId=(await tx.execute<{id:string}>(sql`insert into audit_entries(at,user_id,organization_id,action,object_type,object_id,outcome,diff)values(${at}::timestamptz,${expert.id},${org},'site_survey.created','site_survey_record',${id},'ok',${JSON.stringify(diff)}::jsonb)returning id`)).rows[0]!.id;
    await tx.execute(sql`insert into site_survey_operation(id,survey_record_id,profile_id,organization_id,actor_id,action,idempotency_key,request_fingerprint,audit_entry_id,after_record_hash,view_contract_version)values(${operation},${id},${profile},${org},${expert.id},'site_survey.created',${randomUUID()},${fingerprint},${auditId},encode(sha256(convert_to((${JSON.stringify(raw)}::jsonb)::text,'UTF8')),'hex'),${variant==='version1'?1:variant==='version3'?3:2})`);
    await tx.execute(sql`select set_config('imbc.site_survey_operation_id',${operation},true)`);
    await tx.execute(sql`insert into site_survey_record select * from jsonb_populate_record(null::site_survey_record,${JSON.stringify(raw)}::jsonb)`);
  });
  await expect(run()).rejects.toMatchObject({cause:{code:'23514'}});
  expect((await pool.query('select count(*)::int n from audit_entries')).rows[0].n).toBe(baseline);expect((await pool.query('select count(*)::int n from site_survey_operation')).rows[0].n).toBe(0);expect((await pool.query('select count(*)::int n from site_survey_record')).rows[0].n).toBe(0);
 }finally{await cleanup()}});
 for(const available of [true,false])it('original v1 '+(available?'available':'missing')+' legacy receipt validates full immutable audit/record/pins before capability projection',async()=>{try{
  await setup(true);const object=(await pool.query("insert into file_object(organization_id,purpose,data_class)values($1,'site_survey_report','c_imbc')returning id",[org])).rows[0].id,key=randomUUID();
  const version=(await pool.query("insert into file_version(file_object_id,version_number,original_name,byte_size,declared_media_type,detected_media_type,checksum,storage_key,scan_state,uploaded_by)values($1,1,'original-signed.pdf',$2,'application/pdf','application/pdf',$3,$4,'passed',$5)returning id",[object,body.length,checksum,key,expert.id])).rows[0].id;
  const input=recordBody(object),idem=randomUUID(),id=randomUUID();let original:unknown;
  await withQueueTransaction(app,async(tx)=>{
    const at=(await tx.execute<{at:string}>(sql`select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')as at`)).rows[0]!.at;
    const raw=await normalizeSurveyRecord(tx,{id,profile_id:profile,organization_id:org,visit_started_on:input.visitStartedOn,visit_ended_on:null,result:'yes',file_object_id:object,file_version_id:version,expires_on:null,comment:input.comment,source:'expert',recorded_by:expert.id,recorded_at:at,updated_at:at});
    original=(await tx.execute<{view:unknown}>(sql`select site_survey_record_view(${JSON.stringify(raw)}::jsonb) as view`)).rows[0]!.view;
    await replaceLegacyRecord(tx,{actorId:expert.id,ip:null,before:null,after:raw,beforeView:null,afterView:original as never,idempotencyKey:idem,requestFingerprint:surveyCreateFingerprint(input)});
  });
  const originalRows=(await pool.query('select a.id,to_jsonb(a)as row from audit_entries a where action=\'site_survey.created\'')).rows;
  if(available)await storage.put('files',key,body);
  await applyMigrations(pool,folder,undefined,{untilTag:'0032_file_cutover_prepare'});
  const proof={assertDrained:async()=>{expect((await pool.query("select count(*)::int n from pg_stat_activity where application_name='legacy-scan-test-process'")).rows[0].n).toBe(0)}};
  await retireLegacyFileQueues(pool,'pgboss_auth_test',proof);await reconcileLegacyFileStorage(pool,storage,{filesBucket:'files',legacyBucket:'old-private',drain:proof});await applyMigrations(pool,folder);await applyAppRoleGrants(pool,role);
  const service=new SiteSurveyService(app,audit,boundary),replay=await service.create(expert,profile,input,idem);
  expect(replay.report).toMatchObject({fileId:object,versionId:version,versionNumber:1,originalName:'original-signed.pdf',contentAvailable:available,canDownload:available});
  expect(replay.report).not.toHaveProperty('scanState');expect(replay.report).not.toHaveProperty('rejectionReason');expect((original as {report:{scanState:string}}).report.scanState).toBe('passed');
  const history=await service.history(director,profile,id,{});expect(history.items[0]?.after).toEqual(replay);
  expect((await pool.query('select a.id,to_jsonb(a)as row from audit_entries a where action=\'site_survey.created\'')).rows).toEqual(originalRows);
  expect((await pool.query('select view_contract_version from site_survey_operation')).rows[0].view_contract_version).toBe(1);
  expect((await service.list(director,profile,{})).summary.siteSurveyed).toBe(available);
 }finally{await cleanup()}});
 it('DD current/history returns every exact report/version/purpose/fullmetadata before and after replacement without modifying raw audits',async()=>{try{
  await setup();const uploads=new DiligenceUploadService(app,files,audit),service=new DiligenceService(app,audit);
  const first=await uploads.upload(expert,profile,'due_diligence_report',upload,null);expect(first.upload.canDownload).toBe(false);
  const saved=await service.override({actor:expert},profile,{result:'green',comment:'Approved override',reportFileId:first.upload.fileId,expectedUpdatedAt:null});
  expect(saved.record?.report).toMatchObject({fileId:first.upload.fileId,versionId:first.upload.versionId,versionNumber:1,contentAvailable:true,canDownload:true});
  const second=await uploads.upload(expert,profile,'due_diligence_report',{...upload,originalName:'replacement.pdf'},null);
  const next=await service.override({actor:expert},profile,{result:'amber',comment:'Replacement',reportFileId:second.upload.fileId,expectedUpdatedAt:saved.record!.updatedAt});
  const beforeHashes=(await pool.query("select id,encode(sha256(convert_to(to_jsonb(a)::text,'UTF8')),'hex')hash from audit_entries a where object_type='due_diligence' order by id")).rows;
  const history=await service.history({actor:director},profile);expect(history[0]?.reports).toHaveLength(2);
  for(const entry of history[0]!.reports){expect(entry.purpose).toBe('due_diligence_report');expect(entry.file).toMatchObject({fileId:entry.fileId,versionId:entry.versionId,versionNumber:entry.versionNumber,contentAvailable:true,canDownload:true})}
  expect(history[0]!.reports.map(r=>r.fileId).sort()).toEqual([first.upload.fileId,second.upload.fileId].sort());expect(next.record?.report?.originalName).toBe('replacement.pdf');
  expect((await pool.query("select id,encode(sha256(convert_to(to_jsonb(a)::text,'UTF8')),'hex')hash from audit_entries a where object_type='due_diligence' order by id")).rows).toEqual(beforeHashes);
 }finally{await cleanup()}});
});
