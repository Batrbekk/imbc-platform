import { nativeContext } from './support/native-cohort.js';
import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { Readable, PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { Module, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { beforeAll, afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuditService } from '../src/common/audit.service.js';
import { ProblemDetailsFilter } from '../src/common/problem.js';
import { applyMigrations } from '../src/database/migrator.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import type { Database } from '../src/database/database.module.js';
import * as schema from '../src/database/schema/index.js';
import type { AuthContext, AuthUser } from '../src/modules/auth/auth.types.js';
import type { Env } from '../src/config/env.js';
import { FilesService } from '../src/modules/files/files.service.js';
import { FilesController } from '../src/modules/files/files.controller.js';
import { OrgChartSampleController } from '../src/modules/files/org-chart-sample.controller.js';
import { OrgChartSampleService } from '../src/modules/files/org-chart-sample.service.js';
import { FileReadBudget, FileReadCapacity, StoredContentCorrupt, verifyStoredContent } from '../src/modules/files/file-content.js';
import { ObjectStorageError, type ObjectStorage } from '../src/modules/files/object-storage.js';
import { ProfileUploadController, ProfileUploadGuard } from '../src/modules/profiles/profile-upload.controller.js';
import { ProfileUploadService } from '../src/modules/profiles/profile-upload.service.js';
import { ProfileSectionsController } from '../src/modules/profiles/profile-sections.controller.js';
import { ProfileSectionsService } from '../src/modules/profiles/profile-sections.service.js';
import { PersonnelHandler } from '../src/modules/profiles/personnel.handler.js';
import { defineSectionHandler } from '../src/modules/profiles/section-handler.js';
import { captureRevisionFileVersions } from '../src/modules/files/revision-file-snapshot.js';
import { UPLOAD_SLOTS, UploadSlots } from '../src/modules/files/upload-slots.js';
import { withQueueTransaction } from '../src/database/transaction.js';
import { openTestPool, resetDatabase } from './support/database.js';

const folder = fileURLToPath(new URL('../drizzle', import.meta.url));
const bytes = Buffer.from('%PDF-1.7\n1 0 obj<<>>endobj\n%%EOF\n');
const checksum = createHash('sha256').update(bytes).digest('hex');
const expected = { byteSize: bytes.length, checksum };
class Storage implements ObjectStorage {
  data = new Map<string, Buffer>(); onStall?:()=>void; reads = 0; removes = 0; mode = 'normal'; active = new Set<Readable>();
  async put(bucket: string, key: string, body: Buffer) { this.data.set(bucket+'/'+key, Buffer.from(body)); }
  async get(bucket: string, key: string) {
    this.reads++;
    if(this.mode==='missing') throw new ObjectStorageError('get','NoSuchKey');
    if(this.mode==='unavailable') throw new ObjectStorageError('get','TimeoutError');
    const original = this.data.get(bucket+'/'+key); if(!original) throw new ObjectStorageError('get','NoSuchKey');
    if(this.mode==='body-error') {
      return Readable.from((async function*(){ yield original.subarray(0,5); throw new ObjectStorageError('get','SocketError'); })());
    }
    if(this.mode==='stall') { const stream=new PassThrough(); this.active.add(stream);stream.once('close',()=>this.active.delete(stream));this.onStall?.();return stream; }
    const body=this.mode==='trailing'?Buffer.concat([original,Buffer.from('x')]):this.mode==='truncate'?original.subarray(0,-1):this.mode==='corrupt'?Buffer.alloc(original.length,120):original;
    return Readable.from([body]);
  }
  async copy(from: string,key: string,to: string) { const body=this.data.get(from+'/'+key);if(!body)throw new ObjectStorageError('copy','NoSuchKey');await this.put(to,key,body); }
  async remove(bucket: string,key: string) { this.removes++;this.data.delete(bucket+'/'+key); }
}

// Actual controller + real business services + restricted PG. Synthetic session boundary only.
describe.skipIf(!process.env.TEST_DATABASE_URL)('073fe16 verified private content/registration actual PG + HTTP',()=>{
 let pool:pg.Pool, restricted:pg.Pool, db:Database, audit:AuditService, files:FilesService, sample:OrgChartSampleService;
 let app:INestApplication, base:string, actor:AuthUser, auth:AuthContext, storage:Storage, role:string;
 beforeAll(()=>{ if(new URL(process.env.TEST_DATABASE_URL!).port!==String(nativeContext().port))throw new Error('Verified disposable native database required');pool=openTestPool(); });
 beforeEach(async()=>{
  await resetDatabase(pool);await applyMigrations(pool,folder);
  const org=(await pool.query("select id from organizations where type='imbc'")).rows[0].id;
  const id=(await pool.query("insert into user_accounts(organization_id,email,role,state,full_name)values($1,'cutover-admin@example.invalid','administrator','active','Cutover Admin')returning id",[org])).rows[0].id;
  actor={id,email:'cutover-admin@example.invalid',fullName:'Cutover Admin',role:'administrator',organizationId:org,organizationType:'imbc',locale:'en'};
  auth={sessionId:randomUUID(),user:actor,mfaPassed:true,responsibilityAccepted:true};
  role='imbc_cutover_'+randomUUID().replaceAll('-','');const password=randomUUID();await pool.query(`create role ${pg.escapeIdentifier(role)} login password ${pg.escapeLiteral(password)}`);await applyAppRoleGrants(pool,role);
  const dsn=new URL(process.env.TEST_DATABASE_URL!);dsn.username=role;dsn.password=password;restricted=new pg.Pool({connectionString:dsn.href,max:8});
  db=drizzle(restricted,{schema,casing:'snake_case'}) as Database;audit=new AuditService(db);storage=new Storage();
  files=new FilesService(db,{send:()=>{throw new Error('Removed file queue must never be used')}} as never,storage,{S3_BUCKET_FILES:'files'} as Env,audit);
  sample=new OrgChartSampleService(db,restricted,files,audit);
  @Module({controllers:[FilesController,ProfileUploadController,ProfileSectionsController,OrgChartSampleController],providers:[
    {provide:FilesService,useValue:files},{provide:OrgChartSampleService,useValue:sample},{provide:ProfileUploadService,useValue:new ProfileUploadService(restricted,files,audit)},
    ProfileUploadGuard,{provide:UPLOAD_SLOTS,useValue:new UploadSlots({process:4,account:2})},
    {provide:ProfileSectionsService,useValue:new ProfileSectionsService(restricted,audit,[defineSectionHandler(new PersonnelHandler())])},
  ]})class TestModule{}
  app=await NestFactory.create(TestModule,{logger:false});app.setGlobalPrefix('api');app.useGlobalFilters(new ProblemDetailsFilter());
  app.use((req:{auth?:AuthContext},_res:unknown,next:()=>void)=>{req.auth=auth;next()});await app.listen(0,'127.0.0.1');base=await app.getUrl();
 });
 afterAll(async()=>{await pool?.end()});
 // After each closes the actual server/pool before the next schema reset.
 const cleanup=async()=>{await app?.close();await restricted?.end();if(role){await pool.query(`drop owned by ${pg.escapeIdentifier(role)}`);await pool.query(`drop role ${pg.escapeIdentifier(role)}`)}};
 const upload=()=>sample.upload(actor,{bytes,checksum,originalName:'Құрылым.pdf',declaredMediaType:'application/pdf',mediaType:'application/pdf'},null);
 const response=async(id:string,method='GET')=>fetch(base+'/api/v1/files/'+id+'/content',{method});
 for(const method of ['GET','HEAD'])it(method+' verifies complete matching bytes before headers/body',async()=>{try{
   const result=await upload();expect(result.upload).toMatchObject({contentAvailable:true});const read=await response(result.upload.fileId,method);expect(read.status).toBe(200);expect(read.headers.get('content-length')).toBe(String(bytes.length));expect(Buffer.from(await read.arrayBuffer())).toEqual(method==='GET'?bytes:Buffer.alloc(0));
   expect(storage.reads).toBe(1);expect((await pool.query("select count(*)::int n from audit_entries where action='file.downloaded'")).rows[0].n).toBe(method==='GET'?1:0);
 }finally{await cleanup()}});
 for(const mode of ['trailing','truncate','corrupt','body-error','missing','unavailable'])for(const method of ['GET','HEAD'])it(method+' '+mode+' emits a controlled failure with no partial successful body',async()=>{try{
   const result=await upload();storage.mode=mode;const read=await response(result.upload.fileId,method);expect(read.status).toBe(['trailing','truncate','corrupt','missing'].includes(mode)?409:503);
   if(method==='GET'){const failure=await read.json() as {code:string};expect(failure.code).toBe(mode==='missing'?'file_content_unavailable':['trailing','truncate','corrupt'].includes(mode)?'file_content_corrupt':'storage_unavailable');expect(JSON.stringify(failure)).not.toContain('Құрылым');}
   expect((await pool.query("select count(*)::int n from audit_entries where action='file.downloaded'")).rows[0].n).toBe(0);
 }finally{await cleanup()}});
 it('fresh persisted denied actor is rejected and audited before any storage IO',async()=>{try{
   const result=await upload();await pool.query("update user_accounts set state='blocked' where id=$1",[actor.id]);const read=await response(result.upload.fileId);expect(read.status).toBe(403);expect(storage.reads).toBe(0);expect((await pool.query("select count(*)::int n from audit_entries where action='file.read' and outcome='denied'")).rows[0].n).toBe(1);
 }finally{await cleanup()}});
 it('A-30 preview: PDF is 415 before storage IO; current PNG bytes inline without file.downloaded; denial audited',async()=>{try{
   const pdf=await upload();const before=storage.reads;const refused=await fetch(base+'/api/v1/files/'+pdf.upload.fileId+'/preview');
   expect(refused.status).toBe(415);expect((await refused.json() as {code:string}).code).toBe('file_preview_unsupported');expect(storage.reads).toBe(before);
   const png=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),Buffer.from('synthetic-preview')]);
   const image=await sample.upload(actor,{bytes:png,checksum:createHash('sha256').update(png).digest('hex'),originalName:'Цех.png',declaredMediaType:'image/png',mediaType:'image/png'},null);
   const read=await fetch(base+'/api/v1/files/'+image.upload.fileId+'/preview?version=1');
   expect(read.status).toBe(200);expect(read.headers.get('content-type')).toBe('image/png');expect(read.headers.get('content-length')).toBe(String(png.length));
   expect(read.headers.get('content-disposition')).toMatch(/^inline; /u);expect(read.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
   expect(Buffer.from(await read.arrayBuffer())).toEqual(png);
   expect((await pool.query("select count(*)::int n from audit_entries where action='file.downloaded'")).rows[0].n).toBe(0);
   await pool.query("update user_accounts set state='blocked' where id=$1",[actor.id]);const reads=storage.reads;
   expect((await fetch(base+'/api/v1/files/'+image.upload.fileId+'/preview')).status).toBe(403);expect(storage.reads).toBe(reads);
   expect((await pool.query("select count(*)::int n from audit_entries where action='file.read' and outcome='denied'")).rows[0].n).toBe(1);
 }finally{await cleanup()}});
 it('first-ever concurrent samples both commit with one newest current and both histories/audits',async()=>{try{
   const [one,two]=await Promise.all([upload(),upload()]);expect(one.upload.fileId).not.toBe(two.upload.fileId);
   const rows=(await pool.query('select file_object_id,is_current from org_chart_sample order by uploaded_at desc,id desc')).rows;expect(rows).toHaveLength(2);expect(rows.map(r=>r.is_current)).toEqual([true,false]);expect((await sample.state()).current?.fileId).toBe(rows[0].file_object_id);
   expect((await pool.query("select count(*)::int n from audit_entries where action='org_chart_sample.current_changed'")).rows[0].n).toBe(2);expect(storage.data.size).toBe(2);
 }finally{await cleanup()}});
 it('MAN36 actual upload201/metadata/GET own unbound and earlier versions; frozen section retains exactv1',async()=>{try{
   const org=(await pool.query("insert into organizations(name,type,bin)values('Owner fixture','manufacturer','271000009999')returning id")).rows[0].id;
   const id=(await pool.query("insert into user_accounts(organization_id,email,role,state)values($1,'owner@example.invalid','manufacturer','active')returning id",[org])).rows[0].id;
   const profile=(await pool.query('insert into manufacturer_profile(organization_id)values($1)returning id',[org])).rows[0].id;
   auth.user={id,email:'owner@example.invalid',fullName:null,organizationId:org,organizationType:'manufacturer',role:'manufacturer',locale:'en'};
   const actualBytes=readFileSync(new URL('./fixtures/files/sample.pdf',import.meta.url));
   const form=new FormData();form.append('file',new Blob([actualBytes],{type:'application/pdf'}),'owner.pdf');
   const path=base+'/api/v1/profiles/own/sections/personnel';
   const uploaded=await fetch(path+'/files/organisation_chart',{method:'POST',body:form});expect(uploaded.status).toBe(201);
   const result=await uploaded.json() as {upload:{fileId:string;versionId:string}};
   const meta=await fetch(path+'/files/organisation_chart/'+result.upload.fileId);expect(meta.status).toBe(200);expect(await meta.json()).toMatchObject({upload:{contentAvailable:true,canDownload:true}});
   expect((await response(result.upload.fileId)).status).toBe(200);expect(storage.reads).toBe(1);
   const first=await(await fetch(path)).json() as {editVersion:number};
   const saved=await fetch(path,{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({editVersion:first.editVersion,data:{managersCount:1,engineersCount:2,productionWorkersCount:3,nonresidentCount:0,organisationChartIds:[result.upload.fileId],cvFileIds:[]}})});expect(saved.status).toBe(200);
   const receipt=await saved.json() as {revisionId:string};expect((await response(result.upload.fileId)).status).toBe(200);
   expect(await(await fetch(path+'/files/organisation_chart/'+result.upload.fileId)).json()).toMatchObject({upload:{contentAvailable:true,canDownload:true}});
   await withQueueTransaction(restricted,async(tx)=>{
     await captureRevisionFileVersions(tx,{sectionRevisionId:receipt.revisionId,organizationId:org});
     await tx.execute((await import('drizzle-orm')).sql`update section_revision set state='submitted',submitted_at=clock_timestamp() where id=${receipt.revisionId}`);
     await tx.execute((await import('drizzle-orm')).sql`update profile_section set working_revision_id=null,pending_revision_id=${receipt.revisionId} where profile_id=${profile} and kind='personnel'`);
   });
   const later=Buffer.from(actualBytes);later[10]=later[10]!^1;const laterChecksum=createHash('sha256').update(later).digest('hex');
   const savedVersion=await files.withStagedObject({bytes:later,checksum:laterChecksum,originalName:'later.pdf',declaredMediaType:'application/pdf',mediaType:'application/pdf'},key=>withQueueTransaction(restricted,(tx,q)=>files.recordVersion(tx,q,result.upload.fileId,{uploadedBy:id,upload:{bytes:later,checksum:laterChecksum,originalName:'later.pdf',declaredMediaType:'application/pdf',mediaType:'application/pdf'},storageKey:key})));
   expect(savedVersion.versionNumber).toBe(2);const current=await response(result.upload.fileId);expect(current.status).toBe(200);expect(Buffer.from(await current.arrayBuffer())).toEqual(later);
   const previous=await fetch(base+'/api/v1/files/'+result.upload.fileId+'/content?version=1');expect(previous.status).toBe(200);expect(Buffer.from(await previous.arrayBuffer())).toEqual(actualBytes);
   expect(await(await fetch(path)).json()).toMatchObject({data:{organisationCharts:[{versionId:result.upload.versionId,versionNumber:1}]}});
   expect(await(await fetch(path+'/files/organisation_chart/'+result.upload.fileId)).json()).toMatchObject({upload:{versionNumber:2,contentAvailable:true,canDownload:true}});
 }finally{await cleanup()}});
 for(const endpoint of ['file','current'])for(const method of ['GET','HEAD'])it('actual '+endpoint+' '+method+' disconnected client cancels stalled storage and restores read capacity',async()=>{try{
   const result=await upload();storage.mode='stall';let enter!:()=>void;const entered=new Promise<void>(resolve=>{enter=resolve});storage.onStall=enter;
   const abort=new AbortController();const path=endpoint==='file'?base+'/api/v1/files/'+result.upload.fileId+'/content':base+'/api/v1/org-chart-sample/current/content';const pending=fetch(path,{method,signal:abort.signal});await entered;abort.abort();await expect(pending).rejects.toMatchObject({name:'AbortError'});
   for(let i=0;i<30&&storage.active.size;i++)await new Promise(resolve=>setTimeout(resolve,5));expect(storage.active.size).toBe(0);
   storage.mode='normal';const again=await response(result.upload.fileId,method);expect(again.status).toBe(200);await again.arrayBuffer();
 }finally{await cleanup()}});
 it('actual GET byte reservations remain occupied through response consumption and release on destroyed stream',async()=>{try{
   const result=await upload();const first=await files.open(auth,result.upload.fileId,null,null),second=await files.open(auth,result.upload.fileId,null,null);
   await expect(files.open(auth,result.upload.fileId,null,null)).rejects.toMatchObject({code:'storage_unavailable'});
   first.stream.destroy();second.stream.destroy();await new Promise(resolve=>setImmediate(resolve));const retry=await files.open(auth,result.upload.fileId,null,null);retry.stream.destroy();await new Promise(resolve=>setImmediate(resolve));
 }finally{await cleanup()}});
 it('actual DATA06 format upload201 accepts PDFs with attachments and embedded/nested OOXML without a scan workflow',async()=>{try{
   for(const name of ['sample.pdf','sample.jpg','sample.png','sample.docx','sample.xlsx','attachment.pdf','attachment-annotation.pdf','attachment-escaped.pdf','attachment-objstm.pdf','owner-password.pdf','owner-password-aes256.pdf','ole-native.docx','ole-package-zip64.docx','ole-zip-stream.docx','ole-encrypted.docx','nested-deep.docx','nested-zip64.docx','zip64-local.docx','zip64-directory.docx']){
     const original=readFileSync(new URL('./fixtures/files/'+name,import.meta.url));const form=new FormData();form.append('file',new Blob([original]),name);
     const response=await fetch(base+'/api/v1/org-chart-sample',{method:'POST',body:form});expect(response.status,name).toBe(201);
     const result=await response.json() as {upload:{fileId:string;contentAvailable:boolean}};expect(result.upload.contentAvailable).toBe(true);
     const bytesReply=await fetch(base+'/api/v1/files/'+result.upload.fileId+'/content');expect(bytesReply.status,name).toBe(200);expect(Buffer.from(await bytesReply.arrayBuffer())).toEqual(original);
   }
   expect((await pool.query("select count(*)::int n from file_version where storage_verified_at is null")).rows[0].n).toBe(0);
 }finally{await cleanup()}});
 it('actual necessary format/content mismatch refuses CFB/genericZIP/EXE/truncated content415 and oversize413 before registration',async()=>{try{
   for(const [name,label] of [['encrypted.docx','encrypted.docx'],['legacy.doc','renamed.docx'],['plain.zip','renamed.docx'],['program.exe','renamed.pdf'],['truncated.docx','truncated.docx'],['synthetic-macro.docm','renamed.docx'],['synthetic-macro.xlsm','renamed.xlsx']] as const){
     const original=readFileSync(new URL('./fixtures/files/'+name,import.meta.url));const form=new FormData();form.append('file',new Blob([original]),label);
     const response=await fetch(base+'/api/v1/org-chart-sample',{method:'POST',body:form});expect(response.status,name).toBe(415);const failure=await response.json() as {code:string};expect(['file_type_not_allowed','file_structure_unsupported']).toContain(failure.code);
   }
   const protectedPdf=new FormData();
   protectedPdf.append('file',new Blob([readFileSync(new URL('./fixtures/files/open-password.pdf',import.meta.url))]),'protected.pdf');
   const rejected=await fetch(base+'/api/v1/org-chart-sample',{method:'POST',body:protectedPdf});
   expect(rejected.status).toBe(415);
   expect(await rejected.json()).toMatchObject({code:'file_encrypted'});
   const oversized=new FormData();oversized.append('file',new Blob([Buffer.alloc(25*1024*1024+1)]),'oversize.pdf');expect((await fetch(base+'/api/v1/org-chart-sample',{method:'POST',body:oversized})).status).toBe(413);
   expect(storage.data.size).toBe(0);expect((await pool.query('select count(*)::int n from file_version')).rows[0].n).toBe(0);
 }finally{await cleanup()}});
 for(const lost of ['COMMIT','ROLLBACK'])it('actual lost '+lost+' acknowledgment retains private bytes for controlled reconciliation',async()=>{try{
   const wrapped={connect:async()=>{const client=await restricted.connect();return new Proxy(client,{get(target,prop){
     if(prop==='query')return async(query:unknown,...args:unknown[])=>{
       const result=await (target.query as (...args:unknown[])=>Promise<unknown>).apply(target,[query,...args]);
       const text=typeof query==='string'?query:(query as {text?:string})?.text;
       if(text?.trim().toUpperCase()===lost)throw new Error('Actual acknowledgment unavailable');return result;
     };const value=Reflect.get(target,prop,target);return typeof value==='function'?value.bind(target):value;
   }})}} as pg.Pool;
   await expect(files.withStagedObject({bytes,checksum,originalName:'original.pdf',declaredMediaType:'application/pdf',mediaType:'application/pdf'},key=>withQueueTransaction(wrapped,async(tx,q)=>{
     await files.recordNew(tx,q,{organizationId:actor.organizationId,purpose:'organisation_chart_sample',dataClass:'e_administration',uploadedBy:actor.id,upload:{bytes,checksum,originalName:'original.pdf',declaredMediaType:'application/pdf',mediaType:'application/pdf'},storageKey:key});
     if(lost==='ROLLBACK')throw new Error('Callback failure before actual rollback');return true;
   }))).rejects.toBeDefined();
   expect(storage.data.size).toBe(1);expect((await pool.query('select count(*)::int n from file_version')).rows[0].n).toBe(lost==='COMMIT'?1:0);expect(storage.removes).toBe(0);
 }finally{await cleanup()}});
 it('narrow row-lock grant does not permit any native registered metadata/id mutation',async()=>{try{
   const result=await upload(),id=(await pool.query('select id from file_version where file_object_id=$1',[result.upload.fileId])).rows[0].id;
   await expect(restricted.query('update file_version set id=$1 where id=$2',[randomUUID(),id])).rejects.toMatchObject({code:'23514'});
   await expect(restricted.query('update file_version set storage_verified_at=null where id=$1',[id])).rejects.toMatchObject({code:'42501'});
   await restricted.query('begin');try{await restricted.query('select id from file_version where id=$1 for share',[id]);}finally{await restricted.query('rollback')}
 }finally{await cleanup()}});
 it('confirmed rollback deletes private unregistered bytes, unknown business outcome preserves them',async()=>{try{
   await expect(files.withStagedObject({bytes,checksum,originalName:'original.pdf',declaredMediaType:'application/pdf',mediaType:'application/pdf'},key=>withQueueTransaction(restricted,async(tx,q)=>{await files.recordNew(tx,q,{organizationId:actor.organizationId,purpose:'organisation_chart_sample',dataClass:'e_administration',uploadedBy:actor.id,upload:{bytes,checksum,originalName:'original.pdf',declaredMediaType:'application/pdf',mediaType:'application/pdf'},storageKey:key});throw new Error('Confirmed failure')}))).rejects.toThrow('Confirmed failure');expect(storage.data.size).toBe(0);
   await expect(files.withStagedObject({bytes,checksum,originalName:'original.pdf',declaredMediaType:'application/pdf',mediaType:'application/pdf'},async()=>{throw new Error('Unknown transaction ACK')})).rejects.toThrow('Unknown transaction ACK');expect(storage.data.size).toBe(1);
 }finally{await cleanup()}});
});

describe('bounded actual byte verification failure/abort cleanup',()=>{
 it('stall timeout and caller abort destroy streams and release reusable budget slots',async()=>{
  const storage=new Storage();await storage.put('files','fixture',bytes);storage.mode='stall';const budget=new FileReadBudget(bytes.length,1,1);
  const release=budget.acquire('one',bytes.length);await expect(verifyStoredContent(storage,'files','fixture',expected,true,{timeoutMs:15})).rejects.toMatchObject({reason:'TimeoutError'});release();await new Promise(resolve=>setImmediate(resolve));expect(storage.active.size).toBe(0);
  const second=budget.acquire('one',bytes.length);const abort=new AbortController();const pending=verifyStoredContent(storage,'files','fixture',expected,false,{signal:abort.signal});abort.abort();await expect(pending).rejects.toMatchObject({reason:'ClientAborted'});second();await new Promise(resolve=>setImmediate(resolve));expect(storage.active.size).toBe(0);const again=budget.acquire('one',bytes.length);again();
 });
 it('capacity is byte/global/per-actor bounded and release is idempotent',()=>{const budget=new FileReadBudget(10,2,1);const one=budget.acquire('one',5);expect(()=>budget.acquire('one',1)).toThrow(FileReadCapacity);const two=budget.acquire('two',5);expect(()=>budget.acquire('three',1)).toThrow(FileReadCapacity);one();one();two();const again=budget.acquire('one',10);again();expect(()=>budget.acquire('bad',NaN)).toThrow(StoredContentCorrupt)});
});
