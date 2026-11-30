import {auditDiff,legacyDirectorDiff} from './director-audit-projection.js';
import {activityAuditViewer,auditPageSchema,activitySnapshotPageSchema,type AuditQuery,type SnapshotQuery} from '@imbc/contracts';
import {Inject,Injectable} from '@nestjs/common';
import {sql,type SQL} from 'drizzle-orm';
import type pg from 'pg';
import {ActorDenied,actorTransaction} from '../../common/actor-transaction.js';
import {AuditService} from '../../common/audit.service.js';
import {policyForTransaction} from '../../common/policy.js';
import {PG_POOL,type Database} from '../../database/database.module.js';
import type {AuthUser} from '../auth/auth.types.js';
import {canReadInternalProfileLink} from '../lps/lps-profile-visibility.js';
import {LPS_AUDIT_ROUTES,LPS_AUDIT_ROUTES_BY_ACTION} from '../lps/lps-audit-routes.js';

const lpsRouteConditions = sql.join(Object.entries(LPS_AUDIT_ROUTES_BY_ACTION).map(([action, routes]) => {
  // Older LPS transactions stored denials without /api. Mixed migration routes do not prove LPS scope.
  const legacy = routes.legacy.map(route => route.slice('/api'.length));
  return sql`(a.action=${action} and (
    a.object_id=any(${sql.param(routes.current)}::text[])
    or (a.outcome='denied' and a.diff is null and a.object_id=any(${sql.param(legacy)}::text[]))
  ))`;
}), sql` or `);

export const visibleLpsAudit = sql`(
    (a.action in ('lps.read','lps.edit','lps.dashboard') and a.object_type in ('lps_company','lps_entry','lps_contact','lps_location'))
    or (a.object_type='route' and (${lpsRouteConditions}))
)`;
export const adminAuditVisibility = sql`(a.is_account_event or ${visibleLpsAudit})`;

@Injectable()
export class ActivityAuditService {
 constructor(@Inject(PG_POOL) private readonly pool:pg.Pool,private readonly audit:AuditService){}
 private async scope(tx:Database,actor:AuthUser,lpsOnly:boolean) {
  const a=(await tx.execute<{role:string;organizationId:string;type:string}>(sql`select a.role,a.organization_id as "organizationId",o.type from user_accounts a join organizations o on o.id=a.organization_id where a.id=${actor.id}::uuid for share of o`)).rows[0];
  const policy=await policyForTransaction(tx);
  if(!a||a.role!==actor.role||a.organizationId!==actor.organizationId||a.type!=='imbc'||(lpsOnly?!['expert','administrator','director'].includes(a.role):!['administrator','director'].includes(a.role))) throw new ActorDenied('Нет доступа к журналу.');
  if(!lpsOnly&&policy.can(actor.role,'audit.read','e_administration')===null) throw new ActorDenied('Нет доступа к журналу.');
  if(lpsOnly&&policy.can(actor.role,'lps.read','g_lps')===null) throw new ActorDenied('Нет доступа к журналу.');
  return {role:a.role,canReadLink:canReadInternalProfileLink(policy,actor.role)};
 }
 private async run<T>(actor:AuthUser,lpsOnly:boolean,ip:string|null,viewer:string|undefined,work:(tx:Database,role:string,canReadLink:boolean)=>Promise<T>) {
  const action=lpsOnly?'lps.read':'audit.read';
  const route=lpsOnly?LPS_AUDIT_ROUTES.audit:'/api/v1/audit';
  return actorTransaction(this.pool,this.audit,actor,{action,route,ip},async tx=>{
   const {role,canReadLink}=await this.scope(tx,actor,lpsOnly);
   if(viewer!==undefined&&viewer!==activityAuditViewer(actor)) throw new ActorDenied('Изменился активный сеанс.');
   return work(tx,role,canReadLink);
  });
 }
 async list(actor:AuthUser,q:AuditQuery,lpsOnly=false,ip:string|null=null){
  return this.run(actor,lpsOnly,ip,q.viewer,async(tx,role,canReadLink)=>{
   // Apply the same profile visibility to both journal views. The append-only audit row is unchanged.
   const diff=canReadLink?sql`diff`:sql`case when object_type='lps_entry'
    then diff #- '{before,manufacturerProfileId}' #- '{after,manufacturerProfileId}' else diff end`;
   const where:SQL[]=[lpsOnly?visibleLpsAudit:role==='administrator'?adminAuditVisibility:sql`true`];
   if(q.event)where.push(sql`a.id=${q.event}::uuid`);
   if(q.action)where.push(sql`a.action=${q.action}`);if(q.objectType)where.push(sql`a.object_type=${q.objectType}`);if(q.objectId)where.push(sql`a.object_id=${q.objectId}`);
   if(q.userId)where.push(sql`a.user_id=${q.userId}::uuid`);if(q.organizationId)where.push(sql`a.organization_id=${q.organizationId}::uuid`);
   if(q.outcome)where.push(sql`a.outcome=${q.outcome}`);if(q.from)where.push(sql`a.at>=${q.from}::timestamptz`);if(q.to)where.push(sql`a.at<=${q.to}::timestamptz`);
   // Only the LPS journal uses the snapshot labels. An older journal can still be read without enrichment.
   const hasActorContext=lpsOnly && (await tx.execute<{present:boolean}>(sql`
    select to_regclass('public.audit_event_actor_context') is not null as present
   `)).rows[0]?.present;
   const names=hasActorContext?sql`'userName',ctx.actor_name,'organizationName',ctx.organization_name,`:sql``;
   const actorContext=hasActorContext?sql`left join public.audit_event_actor_context ctx on ctx.event_id=page.id`:sql``;
   const {rows}=await tx.execute<{value:unknown}>(sql`with scoped as(select a.* from audit_entries a where ${sql.join(where,sql` and `)}),page as(select * from scoped order by at desc,id desc offset ${q.offset} limit ${q.limit})
    select jsonb_build_object('total',(select count(*) from scoped),'items',coalesce((select jsonb_agg(jsonb_build_object('id',id,'at',at,'userId',user_id,'organizationId',organization_id,${names}'action',action,'objectType',object_type,'objectId',object_id,'outcome',outcome,'diff',${diff},'isAccountEvent',is_account_event,'ip',${role==='administrator'?sql`ip`:sql`null::inet`}) order by at desc,id desc) from page ${actorContext}),'[]'::jsonb)) value`);
   const result=auditPageSchema.parse(rows[0]?.value);
   for (const item of result.items) {
    if (role==='director' || lpsOnly) item.diff=legacyDirectorDiff(item.action,item.objectType,item.diff,canReadLink);
    else if (role==='administrator') {
     const safe = auditDiff(item.action,item.diff,canReadLink&&item.objectType==='lps_entry');
     item.diff = safe.before || safe.after ? safe : null;
    }
   }
   return result;
  });
 }
 async snapshots(actor:AuthUser,q:SnapshotQuery,ip:string|null=null){
  return this.run(actor,false,ip,q.viewer,async(tx,role)=>{
   if(role!=='director') throw new ActorDenied('Нет доступа к снимкам реестра.');
   const {rows}=await tx.execute<{value:unknown}>(sql`with scoped as(select * from activity_snapshot where ${q.period?sql`period=${q.period}::snapshot_period`:sql`true`}),page as(select * from scoped order by period_start desc,id offset ${q.offset} limit ${q.limit})
    select jsonb_build_object('total',(select count(*) from scoped),'items',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'period',p.period,'periodStart',p.period_start,'periodEnd',p.period_end,'newRegistrations',p.new_registrations,'takenAt',p.taken_at,
     'counts',coalesce((select jsonb_agg(jsonb_build_object('dimension',c.dimension,'dimensionKey',c.dimension_key,'manufacturerCount',c.manufacturer_count) order by c.dimension,c.dimension_key) from activity_snapshot_count c where c.activity_snapshot_id=p.id),'[]'::jsonb)) order by p.period_start desc,p.id) from page p),'[]'::jsonb)) value`);
   return activitySnapshotPageSchema.parse(rows[0]?.value);
  });
 }
}
