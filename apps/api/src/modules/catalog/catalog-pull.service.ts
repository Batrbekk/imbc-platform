import { assertOverviewFiltersAllowed } from './catalog-overview.js';
import {Inject,Injectable} from '@nestjs/common';
import {createHash,randomBytes} from 'node:crypto';
import {sql,and,type SQL} from 'drizzle-orm';
import type {DataClass,FilePurpose} from '@imbc/contracts';
import {catalogManufacturerFileDecision} from '../files/file-access.js';
import {catalogPublicSurveyReportDecision} from '../site-survey/site-survey-files.js';
import {openCatalogObject} from './catalog-object-read.js';
import {OBJECT_STORAGE,type ObjectStorage} from '../files/object-storage.js';
import {ENV,type Env} from '../../config/env.js';
import {DB,type Database} from '../../database/database.module.js';
import {AuditService} from '../../common/audit.service.js';
import {ProblemException} from '../../common/problem.js';
import {policyForTransaction} from '../../common/policy.js';
import {liveOrganization} from '../../common/organization-deletion.js';
import {authorizeCatalogReader,catalogSnapshot,catalogPolicySnapshot} from './catalog-reader.js';
import {readCatalogCompanyBatch} from './catalog-company-batch.js';
import type {PolicyEngine} from '../../common/policy.js';
import {CatalogService,catalogOrder} from './catalog.service.js';
import type {AuthUser} from '../auth/auth.types.js';
import type {CatalogFilter} from '@imbc/contracts';
type PullRequest = { route: string; ip: string | null };
const pullRequest = (route: string, ip: string | null): PullRequest => ({route, ip});
const utc=(column:SQL)=>sql`to_char(${column} at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
@Injectable()
export class CatalogPullService{
 constructor(@Inject(DB)private readonly db:Database,private readonly audit:AuditService,private readonly catalog:CatalogService,@Inject(OBJECT_STORAGE)private readonly storage:ObjectStorage,@Inject(ENV)private readonly env:Env){}
 private async manage<T>(actor:AuthUser,route:string,tx:Database|undefined,run:(tx:Database)=>Promise<T>,write=false):Promise<T>{
  if(!tx&&write){
   try{return await this.db.transaction(raw=>this.manage(actor,route,raw as unknown as Database,run),{isolationLevel:'read committed'});}
   catch(error){if(error instanceof ProblemException&&error.getStatus()===403)await this.audit.record({userId:actor.id,organizationId:actor.organizationId,action:'pull_api.manage',objectType:'route',objectId:route,outcome:'denied'}).catch(()=>undefined);throw error;}
  }
  if(!tx)return catalogSnapshot(this.db,this.audit,actor,'pull_api.manage',route,run);
  // The HTTP path already holds the original session in this transaction.
  await tx.execute(sql`select pg_advisory_xact_lock_shared(19761118,40)`);
  await authorizeCatalogReader(tx,actor,'pull_api.manage');
  return run(tx);
 }
 private async operator(tx:Database,organizationId:string,exclusive=false){
  const lock=exclusive?sql`for update`:sql`for share`;
  // ADM-03: в удалённую организацию ключ не выдаётся; её прежние ключи остаются в истории (`list`).
  const org=(await tx.execute<{id:string}>(sql`select id from organizations where id=${organizationId} and type='operator' ${lock}`)).rows[0];
  if(!org||(exclusive&&!(await tx.execute(sql`select ${await liveOrganization(tx,sql`${organizationId}::uuid`)} as live`)).rows[0]?.live))
   throw new ProblemException(404,'not_found','Организация не найдена');
 }
 async list(actor:AuthUser,organizationId:string,tx?:Database,details=false){
  return this.manage(actor,'/v1/admin/pull-api/:organizationId',tx,async db=>{
   await this.operator(db,organizationId);
   return (await db.execute(sql`select id,key_prefix as "keyPrefix",${details?sql`purpose,`:sql``}
     ${utc(sql`issued_at`)} as "issuedAt",${utc(sql`expires_at`)} as "expiresAt",
     ${utc(sql`revoked_at`)} as "revokedAt",${utc(sql`last_used_at`)} as "lastUsedAt"
     from api_access where organization_id=${organizationId} order by issued_at desc,id`)).rows;
  });
 }
 async issue(actor:AuthUser,organizationId:string,expiresAt:string|null,tx?:Database,purpose?:string,ip?:string|null){
  return this.manage(actor,'/v1/admin/pull-api/:organizationId',tx,async db=>{
   await this.operator(db,organizationId,true);
   if(expiresAt&&new Date(expiresAt)<=new Date())throw new ProblemException(400,'invalid_input','Срок должен быть в будущем');
   // The organization lock serializes allocation under READ COMMITTED; closing an expired slot never impersonates an explicit revocation.
   await db.execute(sql`update api_access set slot_released_at=clock_timestamp() where organization_id=${organizationId}
     and revoked_at is null and slot_released_at is null and expires_at<=clock_timestamp()`);
   const slot=(await db.execute<{id:number}>(sql`select candidate.id from (values (1),(2)) candidate(id)
     where not exists(select 1 from api_access k where k.organization_id=${organizationId} and k.slot=candidate.id and k.slot_released_at is null and k.revoked_at is null)
     order by candidate.id limit 1`)).rows[0]?.id;
   if(!slot)throw new ProblemException(409,'pull_api_two_key_limit','У организации уже два действующих ключа.');
   const prefix=randomBytes(6).toString('hex'),key=`${prefix}.${randomBytes(32).toString('hex')}`;
   const receipt=(await db.execute<{id:string;keyPrefix:string;issuedAt:string;expiresAt:string|null}>(sql`
     insert into api_access(organization_id,key_prefix,key_hash,issued_by,expires_at,slot,purpose)
       values(${organizationId},${prefix},${createHash('sha256').update(key).digest('hex')},${actor.id},${expiresAt}::timestamptz,${slot},${purpose?.trim()||null})
     returning id,key_prefix as "keyPrefix",${utc(sql`issued_at`)} as "issuedAt",${utc(sql`expires_at`)} as "expiresAt"`)).rows[0]!;
   await this.audit.record({
    userId:actor.id,organizationId,action:'pull_api.issued',objectType:'api_access',objectId:receipt.id,
    diff:{slot},ip,
   },db);
   return {...receipt,key};
  },true);
 }
 async revoke(actor:AuthUser,organizationId:string,id:string,tx?:Database,ip?:string|null){
  return this.manage(actor,'/v1/admin/pull-api/:organizationId/:id',tx,async db=>{
   await this.operator(db,organizationId,true);
   const row=(await db.execute(sql`update api_access set revoked_at=current_timestamp,revoked_by=${actor.id}
     where id=${id} and organization_id=${organizationId} and revoked_at is null
     returning id,${utc(sql`revoked_at`)} as "revokedAt"`)).rows[0];
   if(row){
    await this.audit.record({userId:actor.id,organizationId,action:'pull_api.revoked',objectType:'api_access',objectId:id,ip},db);
    return row;
   }
   const already=(await db.execute(sql`select id,${utc(sql`revoked_at`)} as "revokedAt"
     from api_access where id=${id} and organization_id=${organizationId} and revoked_at is not null`)).rows[0];
   if(!already)throw new ProblemException(404,'not_found','Ключ не найден');
   return already;
  },true);
 }
 async confirmIssued(actor:AuthUser,organizationId:string,receipt:{id:string;keyPrefix:string},tx:Database){
  return this.manage(actor,'/v1/admin/pull-api/:organizationId',tx,async db=>{
   await this.operator(db,organizationId);
   const current=(await db.execute(sql`select id from api_access
     where id=${receipt.id} and organization_id=${organizationId} and issued_by=${actor.id}
       and key_prefix=${receipt.keyPrefix} and revoked_at is null and (expires_at is null or expires_at>clock_timestamp())
     for share`)).rows[0];
   if(!current)throw new ProblemException(409,'pull_api_issuance_unconfirmed','Новый ключ недоступен. Проверьте список ключей.');
  });
 }
 private async read<T>(authorization:string|undefined,request:PullRequest,run:(tx:Database,organizationId:string,policy:PolicyEngine)=>Promise<T>):Promise<T>{
  const key=authorization?.match(/^Bearer ([a-f0-9]{12}\.[a-f0-9]{64})$/)?.[1];
  let identity:{id:string;organizationId:string}|undefined;
  const event=()=>({
    userId:null,organizationId:identity?.organizationId,action:'pull_api.use',
    objectType:identity?'api_access':'route',objectId:identity?.id??request.route,ip:request.ip,
    diff:{route:request.route},
  });
  try{
   if(!key)throw new ProblemException(401,'unauthenticated','Требуется API ключ');
   return await catalogPolicySnapshot(this.db,async tx=>{
    const credential=(await tx.execute<{id:string;organizationId:string;active:boolean}>(sql`
      select k.id,k.organization_id as "organizationId",
        (k.revoked_at is null and k.slot_released_at is null and (k.expires_at is null or k.expires_at>clock_timestamp())) as active
      from api_access k join organizations o on o.id=k.organization_id and o.type='operator'
      where k.key_prefix=${key.slice(0,12)} and k.key_hash=${createHash('sha256').update(key).digest('hex')} for share of k,o`)).rows[0];
    identity=credential;
    if(!credential?.active)throw new ProblemException(401,'unauthenticated','Недействительный API ключ');

    const policy=await policyForTransaction(tx);
    if(policy.can('operator','pull_api.use','d_operator')!=='own'||policy.can('operator','catalog.search','a_register')!=='visible')
      throw new ProblemException(403,'forbidden','Нет прав на это действие');
    const result=await run(tx,credential.organizationId,policy);
    // The verified organization and credential identify the caller; a Pull API call has no web user.
    await this.audit.record(event(),tx);
    return result;
   });
  }catch(error){
    if(error instanceof ProblemException&&[401,403,404].includes(error.getStatus()))
      await this.audit.record({...event(),outcome:'denied'}).catch(()=>undefined);
    throw error;
  }
 }
 company(authorization:string|undefined,id:string,ip:string|null=null){
  return this.read(authorization,pullRequest('/v1/pull/catalog/:id',ip),tx=>this.catalog.publicCompany(tx,id,'operator'));
 }
 search(authorization:string|undefined,f:CatalogFilter,ip:string|null=null){
  return this.read(authorization,pullRequest('/v1/pull/catalog',ip),async (tx,_organizationId,policy)=>{
   assertOverviewFiltersAllowed(f,!!policy.can('operator','tier.read_products','a_register'));
   const where=and(...this.catalog.buildConditions(f,'public','independent'),sql`catalog_projection_current_cached(catalog_visible.profile_id)`)!;
   const total=(await tx.execute<{total:number}>(sql`select count(*)::int as total from catalog_visible where ${where}`)).rows[0]!.total;
   const ids=(await tx.execute<{id:string}>(sql`select profile_id as id from catalog_visible where ${where} order by ${sql.join(catalogOrder(f.sort,'public',undefined,{dir:f.dir}),sql`, `)}
     limit ${f.pageSize} offset ${(f.page-1)*f.pageSize}`)).rows;
   const items=await readCatalogCompanyBatch(tx,ids.map(row=>row.id),{
     focal:!!policy.can('operator','focal_point.read','b_manufacturer'),tier3:!!policy.can('operator','tier.read_products','a_register'),
   });
   return {contractVersion:2,items,total,page:f.page,pageSize:f.pageSize};
 });}
 async file(authorization:string|undefined,fileId:string,version:number|null,head:boolean,signal?:AbortSignal,ip:string|null=null){let retained:Awaited<ReturnType<typeof openCatalogObject>>|undefined;
  try{return await this.read(authorization,pullRequest('/v1/pull/catalog/files/:id/content',ip),async(tx,organizationId)=>{
   const file=(await tx.execute<{id:string;organizationId:string|null;purpose:FilePurpose;dataClass:DataClass}>(sql`select id,organization_id as "organizationId",purpose,data_class as "dataClass" from file_object where id=${fileId} and purge_requested_at is null`)).rows[0];
   if(!file)throw new ProblemException(404,'not_found','Файл не найден');
   const decision=file.purpose==='site_survey_report'?await catalogPublicSurveyReportDecision(tx,file):await catalogManufacturerFileDecision(tx,file);
   if(!decision.allowed||decision.versions==='latest')throw new ProblemException(404,'not_found','Файл не найден');
   const row=(await tx.execute<{id:string;originalName:string;mediaType:string;byteSize:number;checksum:string;key:string;available:boolean}>(sql`select id,original_name as "originalName",detected_media_type as "mediaType",byte_size as "byteSize",checksum,storage_key as key,storage_verified_at is not null as available from file_version
    where file_object_id=${fileId} and id=any(${sql.param(decision.versions)}::uuid[]) ${version===null?sql``:sql`and version_number=${version}`} order by version_number desc limit 1`)).rows[0];
   if(!row)throw new ProblemException(404,'not_found','Файл не найден');
   if(!row.available)throw new ProblemException(409,'file_content_unavailable','Содержимое файла недоступно.');
   retained=await openCatalogObject(this.storage,this.env.S3_BUCKET_FILES,row.key,{byteSize:Number(row.byteSize),checksum:row.checksum},'pull:'+organizationId,signal);
   if(head){retained.destroy();retained=undefined;}else await this.audit.record({userId:null,organizationId,action:'file.downloaded',objectType:'file_version',objectId:row.id,ip},tx);
   return {stream:retained,originalName:row.originalName,mediaType:row.mediaType,byteSize:Number(row.byteSize)};
  });}catch(error){retained?.destroy();throw error;}
 }

}
