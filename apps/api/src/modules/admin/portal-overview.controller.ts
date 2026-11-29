import {adminOperationsOverviewSchema,CATALOG_DOWNLOAD_CONTEXT_HEADER,catalogDownloadContext} from '@imbc/contracts';
import {Controller,Get,Header,Headers,Inject,Req} from '@nestjs/common';
import {sql} from 'drizzle-orm';
import type {Request} from 'express';
import {policyForTransaction} from '../../common/policy.js';
import {parseResponse} from '../../common/response.js';
import {ProblemException} from '../../common/problem.js';
import {ENV,type Env} from '../../config/env.js';
import {Auth,Can} from '../auth/guards.js';
import type {AuthContext} from '../auth/auth.types.js';
import {SessionService} from '../auth/session.service.js';
import {adminAuditVisibility} from '../audit/activity-audit.service.js';
const denied=()=>new ProblemException(403,'forbidden','Нет доступа к административному обзору.');
@Controller('v1/admin/portal')
export class AdminPortalOverviewController{
 constructor(private readonly sessions:SessionService,@Inject(ENV) private readonly env:Env){}
 @Get('overview') @Can('accounts.manage') @Header('Cache-Control','private, no-store')
 async read(@Auth() original:AuthContext,@Req() req:Request,@Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) context?:string){
  if(context!==catalogDownloadContext(original.user))throw new ProblemException(409,'admin_context_changed','Изменился сеанс.');
  const token:unknown=req.cookies?.[this.env.SESSION_COOKIE_NAME];if(typeof token!=='string') throw denied();
  const result=await this.sessions.withCurrentSession(token,original,async(a,tx,unexpired)=>{
   if(a.user.role!=='administrator'||a.user.organizationType!=='imbc'||context!==catalogDownloadContext(a.user)||!a.mfaPassed||!a.responsibilityAccepted||!unexpired())throw denied();
   await tx.execute(sql`select pg_advisory_xact_lock_shared(19761118,40)`);
   const policy=await policyForTransaction(tx);
   if(!policy.can(a.user.role,'accounts.manage')||!policy.can(a.user.role,'audit.read','e_administration')||!policy.can(a.user.role,'pull_api.manage'))throw denied();
   const {rows}=await tx.execute<{value:unknown}>(sql`
    with observed as (select transaction_timestamp() as t), visible_events as materialized
    (select a.id,a.at,a.action,a.outcome,ctx.actor_name from audit_entries a left join audit_event_actor_context ctx on ctx.event_id=a.id
      where ${adminAuditVisibility} and a.at<=(select t from observed)),critical as
    (select e.*,case when e.outcome='denied' then 'denied' when e.outcome<>'ok' then 'failed' when e.action='account.blocked' then 'accountBlocked' when e.action='pull_api.revoked' then 'apiKeyRevoked' else 'other' end as kind
      from visible_events e where e.outcome<>'ok' or e.action in ('account.blocked','pull_api.revoked') order by at desc,id desc limit 5),
    adata as (select state,coalesce(completed_at,request_sent_at,requested_at) as at from external_check_attempt
      where not is_test_data order by coalesce(completed_at,request_sent_at,requested_at) desc,id desc limit 1),
    eo as (select max(accepted_observed_at) as at from e_ondiris_sync_scope where provenance='provider')
    select jsonb_build_object('asOf',to_char(t at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'metrics',jsonb_build_object('activeUsers',(select count(*) from user_accounts where state='active'),
      'activeRoles',(select count(distinct role) from user_accounts where state='active'),
      'userOrganizations',(select count(distinct organization_id) from user_accounts where state='active'),
      'organizations',(select count(*) from organizations where type in ('operator','observer')),
      'activeKeys',(select count(*) from api_access k join organizations o on o.id=k.organization_id and o.type='operator' where k.revoked_at is null and (k.expires_at is null or k.expires_at>t)),
      'events24h',(select count(*) from visible_events where at>=t-interval '24 hours')),
      'integrations',jsonb_build_array(jsonb_build_object('provider','adata','state',coalesce((select case when state='received' then 'accepted' when state in ('polling','queued') then 'working' else 'unavailable' end from adata),'unobserved'),
        'observedAt',(select to_char(at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') from adata)),
        jsonb_build_object('provider','e_ondiris','state',(select case when at is null then 'unobserved' else 'accepted' end from eo),
        'observedAt',(select to_char(at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') from eo))),
      'critical',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'kind',kind,'actorLabel',actor_name,'at',to_char(at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) order by at desc,id desc),'[]') from critical)
     ) value from observed`);
   if(!unexpired()||req.aborted)throw denied();
   return parseResponse(adminOperationsOverviewSchema,rows[0]?.value,'административный обзор');
  });
  if(!result)throw denied();return result;
 }
}
