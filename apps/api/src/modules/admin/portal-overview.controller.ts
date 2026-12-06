import { lastAdataObservation } from '../adata/attempt-status.js';
import {readRuntimeSettings} from './runtime-settings.js';
import {z} from 'zod';
import {auditIp} from '../../common/audit-ip.js';
import type {Database} from '../../database/database.module.js';
import {adminRuntimeSettings,adminOperatorsSchema,adminOperatorAccessSchema,adminRegistryFilterSchema,adminRegistryPage,adminRegistryChangeSchema,adminRegistryReceipt,adminOperationsOverviewSchema,CATALOG_DOWNLOAD_CONTEXT_HEADER,catalogDownloadContext} from '@imbc/contracts';
import {Body,Param,Put,Query,Controller,Get,Header,Headers,Inject,Req} from '@nestjs/common';
import {sql} from 'drizzle-orm';
import type {Request} from 'express';
import {policyForTransaction} from '../../common/policy.js';
import {parseResponse} from '../../common/response.js';
import {parseOrThrow,ProblemException} from '../../common/problem.js';
import {ENV,type Env} from '../../config/env.js';
import {Auth,Can} from '../auth/guards.js';
import {liveOrganization} from '../../common/organization-deletion.js';
import type {AuthContext} from '../auth/auth.types.js';
import {SessionService} from '../auth/session.service.js';
// AUD-03 (delta v1.4): the overview reads the administrator's full journal.
const denied=()=>new ProblemException(403,'forbidden','Нет доступа к административному обзору.');
@Controller('v1/admin/portal')
export class AdminPortalOverviewController{
 constructor(private readonly sessions:SessionService,@Inject(ENV) private readonly env:Env){}
 private async scoped<T>(original:AuthContext,req:Request,context:string|undefined,work:(tx:Database,token:string)=>Promise<T>){
  if(context!==catalogDownloadContext(original.user))throw new ProblemException(409,'admin_context_changed','Изменился сеанс.');
  const token:unknown=req.cookies?.[this.env.SESSION_COOKIE_NAME];if(typeof token!=='string') throw denied();
  const result=await this.sessions.withCurrentSession(token,original,async(a,tx,unexpired)=>{
   if(a.user.role!=='administrator'||a.user.organizationType!=='imbc'||context!==catalogDownloadContext(a.user)||!a.mfaPassed||!a.responsibilityAccepted||!unexpired())throw denied();
   await tx.execute(sql`select pg_advisory_xact_lock_shared(19761118,40)`);
   if(!(await policyForTransaction(tx)).can(a.user.role,'accounts.manage'))throw denied();
   const value=await work(tx,token);if(!unexpired()||req.aborted)throw denied();return value;
  });if(result===null)throw denied();return result;
 }
 @Get('settings') @Can('accounts.manage') @Header('Cache-Control','private, no-store')
 settings(@Auth() a:AuthContext,@Req() req:Request,@Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) context?:string){
  return this.scoped(a,req,context,tx=>readRuntimeSettings(tx,true));
 }
 @Put('settings') @Can('accounts.manage') @Header('Cache-Control','private, no-store')
 updateSettings(@Auth() a:AuthContext,@Req() req:Request,@Body() raw:unknown,@Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) context?:string){
  const f=parseOrThrow(adminRuntimeSettings,raw);
  return this.scoped(a,req,context,async(tx,token)=>{
   const v=(await tx.execute<{value:unknown}>(sql`select public.portal_runtime_settings_set(${a.user.id},${a.user.organizationId},${a.sessionId},${token},${f.version},${f.maxFileMb},ARRAY[${sql.join(f.formats.map(x=>sql`${x}`),sql`,`)}]::text[],${f.idleMinutes},${auditIp(req)}::inet) value`)).rows[0]?.value;
   if(!v)throw denied();
   if(z.object({error:z.literal('conflict')}).safeParse(v).success)throw new ProblemException(409,'conflict','Настройки изменились. Обновите страницу.');
   return parseResponse(adminRuntimeSettings,v,'настройки портала');
  });
 }
 @Get('operators') @Can('pull_api.manage') @Header('Cache-Control','private, no-store')
 operators(@Auth() a:AuthContext,@Req() req:Request,@Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) context?:string){
  return this.scoped(a,req,context,async tx=>{
   if(!(await policyForTransaction(tx)).can(a.user.role,'pull_api.manage'))throw denied();
   const live=await liveOrganization(tx,sql`organizations.id`);
   const {rows}=await tx.execute(sql`select id,name,type from organizations where type='operator' and ${live} order by name,id`);
   return parseResponse(adminOperatorsSchema,{items:rows},'организации для Pull API');
  });
 }
 // ADM-03 (prototype «Организации»): «Доступ к API» — число действующих ключей у каждой организации оператора.
 @Get('operator-access') @Can('pull_api.manage') @Header('Cache-Control','private, no-store')
 operatorAccess(@Auth() a:AuthContext,@Req() req:Request,@Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) context?:string){
  return this.scoped(a,req,context,async tx=>{
   if(!(await policyForTransaction(tx)).can(a.user.role,'pull_api.manage'))throw denied();
   const live=await liveOrganization(tx,sql`o.id`);
   const {rows}=await tx.execute(sql`select o.id,count(k.id) filter (where k.revoked_at is null and (k.expires_at is null or k.expires_at>now()))::int as "activeKeys"
    from organizations o left join api_access k on k.organization_id=o.id where o.type='operator' and ${live} group by o.id order by o.id`);
   return parseResponse(adminOperatorAccessSchema,{items:rows},'доступ операторов к Pull API');
  });
 }
 @Get('manufacturers') @Can('accounts.manage') @Header('Cache-Control','private, no-store')
 manufacturers(@Auth() a:AuthContext,@Req() req:Request,@Query() raw:unknown,@Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) context?:string){
  const f=parseOrThrow(adminRegistryFilterSchema,raw);
  return this.scoped(a,req,context,async(tx)=>{
    const term='%'+f.q.replace(/[!%_]/g,'!$&')+'%';
    const result=(await tx.execute<{value:unknown}>(sql`with scoped as materialized(select p.id,o.name,o.bin,coalesce(s.archived,false) as archived,coalesce(s.version,0) as version,
      public.catalog_projection_current(p.id) as published,p.updated_at as "updatedAt" from manufacturer_profile p join organizations o on o.id=p.organization_id and o.type='manufacturer'
      left join admin_registry_state s on s.profile_id=p.id where (${f.q}::text='' or o.name ilike ${term} escape '!' or o.bin ilike ${term} escape '!')),
      filtered as (select * from scoped where case ${f.state}::text when 'active' then not archived when 'archived' then archived when 'published' then published else true end),
      page as(select * from filtered order by name,id offset ${f.offset} limit ${f.limit})
      select jsonb_build_object('items',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'bin',bin,'published',published,'archived',archived,'version',version,'updatedAt',to_char("updatedAt" at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) order by name,id),'[]') from page),
        'total',(select count(*) from filtered),'limit',${f.limit}::int,'offset',${f.offset}::int) value`)).rows[0]?.value;
    return parseResponse(adminRegistryPage,result,'административный реестр');
  });
 }
 @Put('manufacturers/:id') @Can('accounts.manage') @Header('Cache-Control','private, no-store')
 mutate(@Auth() a:AuthContext,@Req() req:Request,@Param('id') id:string,@Body() raw:unknown,@Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) context?:string){
  const subject=parseOrThrow(z.uuid(),id),f=parseOrThrow(adminRegistryChangeSchema,raw);
  return this.scoped(a,req,context,async(tx,token)=>{
   const v=(await tx.execute<{v:unknown}>(sql`select public.admin_registry_set(${a.user.id},${a.user.organizationId},${a.sessionId},${token},${subject}::uuid,${f.archived},${f.version},${f.operationKey}::uuid,${auditIp(req)}::inet) v`)).rows[0]?.v;
   if(!v)throw denied();const err=z.object({error:z.enum(['conflict','not_found'])}).safeParse(v);
   if(err.success)throw new ProblemException(err.data.error==='conflict'?409:404,err.data.error,'Проверьте текущее состояние записи.');
   return parseResponse(adminRegistryReceipt,v,'статус в реестре');
  });
 }
 @Get('overview') @Can('accounts.manage') @Header('Cache-Control','private, no-store')
 async read(@Auth() original:AuthContext,@Req() req:Request,@Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) context?:string){
  return this.scoped(original,req,context,async(tx)=>{
   const liveOrgs=await liveOrganization(tx,sql`organizations.id`);
   const policy=await policyForTransaction(tx);
   if(!policy.can(original.user.role,'audit.read','e_administration')||!policy.can(original.user.role,'pull_api.manage'))throw denied();
   const {rows}=await tx.execute<{value:unknown}>(sql`
    with observed as (select transaction_timestamp() as t), visible_events as materialized
    (select a.id,a.at,a.action,a.outcome,
      -- B-20 (SYS-07): the initiator — the recorded name, else the account's current name; never an e-mail (the overview
      -- carries no contact data), so an initiator without a name stays null and the screen says it is not determined.
      left(coalesce(nullif(ctx.actor_name,''),nullif(u.full_name,'')),512) as actor_name
      from audit_entries a left join audit_event_actor_context ctx on ctx.event_id=a.id left join user_accounts u on u.id=a.user_id
      where a.at<=(select t from observed) and a.at>=(select t from observed)-interval '90 days'),critical as
    (select e.*,case when e.outcome='denied' then 'denied' when e.outcome<>'ok' then 'failed' when e.action='account.blocked' then 'accountBlocked' when e.action='pull_api.revoked' then 'apiKeyRevoked'
      when e.action='manufacturer.archived' then 'companyArchived' when e.action='nda.published' then 'ndaPublished' else 'other' end as kind
      from visible_events e where e.outcome<>'ok' or e.action in ('account.blocked','pull_api.revoked','manufacturer.archived','nda.published') order by at desc,id desc limit 5),
    adata as (${lastAdataObservation}),
    eo as (select max(accepted_observed_at) as at from e_ondiris_sync_scope where provenance='provider')
    select jsonb_build_object('asOf',to_char(t at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'metrics',jsonb_build_object('activeUsers',(select count(*) from user_accounts where state='active'),
      'activeRoles',(select count(distinct role) from user_accounts where state='active'),
      'userOrganizations',(select count(distinct organization_id) from user_accounts where state='active'),
      'organizations',(select count(*) from organizations where type in ('operator','observer') and ${liveOrgs}),
      'activeKeys',(select count(*) from api_access k join organizations o on o.id=k.organization_id and o.type='operator' where k.revoked_at is null and (k.expires_at is null or k.expires_at>t)),
      'events24h',(select count(*) from visible_events where at>=t-interval '24 hours')),
      'integrations',jsonb_build_array(jsonb_build_object('provider','adata','state',coalesce((select status from adata),'unobserved'),
        'observedAt',(select to_char(at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') from adata)),
        jsonb_build_object('provider','e_ondiris','state',(select case when at is null then 'unobserved' else 'accepted' end from eo),
        'observedAt',(select to_char(at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') from eo))),
      'critical',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'kind',kind,'actorLabel',actor_name,'at',to_char(at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) order by at desc,id desc),'[]') from critical)
     ) value from observed`);
   return parseResponse(adminOperationsOverviewSchema,rows[0]?.value,'административный обзор');
  });
 }
}
