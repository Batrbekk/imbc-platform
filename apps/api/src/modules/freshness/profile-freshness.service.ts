import { profileFreshnessViewSchema,profileFreshnessReceiptSchema,profileFreshnessHistorySchema,type ProfileFreshnessHistoryQuery,type ProfileFreshnessConfirm } from '@imbc/contracts';
import { Inject,Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { actorTransaction } from '../../common/actor-transaction.js';
import { AuditService } from '../../common/audit.service.js';
import { policyForTransaction } from '../../common/policy.js';
import { ProblemException } from '../../common/problem.js';
import { PG_POOL } from '../../database/database.module.js';
import type { AuthUser } from '../auth/auth.types.js';
import { ownProfile, OwnProfileDenied } from '../profiles/profile-store.js';
import { rebuildVerifiedCatalogProjection } from '../due-diligence/catalog-projection.js';
const route='/api/v1/profiles/own/freshness';
const scopeChanged=()=>new ProblemException(409,'quarterly_scope_changed','Аккаунт или профиль изменился. Обновите страницу.');
function errorMessage(e:unknown):string|undefined { const x=e as {message?:string;cause?:unknown}; return x?.cause ? errorMessage(x.cause) : x?.message; }
@Injectable()
export class ProfileFreshnessService {
 constructor(@Inject(PG_POOL) private readonly pool:pg.Pool,private readonly audit:AuditService){}
 private async run<T>(actor:AuthUser,action:'profile.read'|'profile.edit',ip:string|null,run:Parameters<typeof actorTransaction<T>>[4]) {
  try{return await actorTransaction(this.pool,this.audit,actor,{action,route,ip},run);}catch(e){
   if(e instanceof OwnProfileDenied) await this.audit.record({userId:actor.id,organizationId:actor.organizationId,action,objectType:'route',objectId:route,outcome:'denied',ip});
   const code=errorMessage(e); if(code?.startsWith('quarterly_')) throw new ProblemException(code==='quarterly_denied'?403:409,code,'Не удалось подтвердить актуальность. Обновите профиль.'); throw e;
  }
 }
 async read(actor:AuthUser,ip:string|null=null) {
  return this.run(actor, 'profile.read', ip, async tx => {
   const p = await ownProfile(tx, actor);
   const { rows } = await tx.execute<{ value: Record<string, unknown> | null }>(sql`select quarterly_view(${p.id}::uuid) value`);
   const canConfirm = p.status === 'verified' && actor.organizationType === 'manufacturer' &&
    (await policyForTransaction(tx)).can('manufacturer', 'profile.edit', 'b_manufacturer') === 'own';
   return profileFreshnessViewSchema.parse({ ...rows[0]?.value, accountId: actor.id, canConfirm });
  });
 }
 async history(actor:AuthUser,q:ProfileFreshnessHistoryQuery,ip:string|null=null) {
  return this.run(actor,'profile.read',ip,async tx=>{const p=await ownProfile(tx,actor);
   const {rows}=await tx.execute<{value:unknown}>(sql`with scoped as(select a.* from audit_entries a where ((a.object_type='update_status' and a.object_id=${p.id}) or (a.object_type='update_confirmation' and exists(select 1 from update_confirmation c where c.id::text=a.object_id and c.profile_id=${p.id}::uuid and c.audit_entry_id=a.id))) and a.organization_id=${p.organizationId}::uuid and a.outcome='ok' and a.diff ? 'before' and a.diff ? 'after'),page as(select * from scoped order by at desc,id desc offset ${q.offset} limit ${q.limit})
   select jsonb_build_object('total',(select count(*) from scoped),'items',coalesce((select jsonb_agg(jsonb_build_object('id',id,'actorId',user_id,'at',at,'action',action,'before',diff->'before','after',diff->'after') order by at desc,id desc) from page),'[]'::jsonb)) value`);
   return profileFreshnessHistorySchema.parse(rows[0]?.value);
  });
 }
 async confirm(actor:AuthUser,input:ProfileFreshnessConfirm,ip:string|null=null) {
  return this.run(actor,'profile.edit',ip,async tx=>{
   if(input.expectedAccountId!==actor.id||input.expectedOrganizationId!==actor.organizationId)throw scopeChanged();
   const p=await ownProfile(tx,actor);
   if(input.expectedProfileId!==p.id)throw scopeChanged();
   const {rows}=await tx.execute<{value:unknown}>(sql`select quarterly_confirm(${actor.id}::uuid,${p.id}::uuid,${input.generation}::bigint,${input.version},${input.sectionKind}::section_kind,${input.operationKey}::uuid,
     encode(sha256(convert_to(jsonb_build_object('generation',${input.generation}::text,'version',${input.version}::integer,'sectionKind',${input.sectionKind}::text)::text,'UTF8')),'hex')) value`);
   await rebuildVerifiedCatalogProjection(tx,{profileId:p.id,organizationId:p.organizationId});
   return profileFreshnessReceiptSchema.parse(rows[0]?.value);
  });
 }
}
