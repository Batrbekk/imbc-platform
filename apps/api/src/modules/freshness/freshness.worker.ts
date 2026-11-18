import { randomUUID } from 'node:crypto';
import { DEFAULT_LOCALE, type Locale } from '@imbc/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import type { PgBoss } from 'pg-boss';
import { z } from 'zod';
import { ENV, type Env } from '../../config/env.js';
import { DB, PG_POOL, type Database } from '../../database/database.module.js';
import { withQueueTransaction } from '../../database/transaction.js';
import { QUEUE } from '../../infra/infra.module.js';
import { QUEUES } from '../../jobs/queues.js';
import { MailService } from '../../mail/mail.service.js';
import { renderNotification } from '../../mail/templates.js';
import { notifyJobSchema, type NotifyJob } from '../../notifications/enqueue.js';
import { appLink } from '../../notifications/links.js';
import { rebuildVerifiedCatalogProjection } from '../due-diligence/catalog-projection.js';

const freshnessKinds={quarter_notice:'NOT-12',second_notice:'NOT-15',unresponsive_notice:'NOT-16'} as const;
type Notice={id:string;profile_id:string;organization_id:string;generation:string;kind:keyof typeof freshnessKinds;state:string};
type Attempt={id:string;outbox_id:string;recipient_key:string;disposition:string};
type Batch={id:string;local_day:string;recipient_key:string;snapshots:{scheduleId:string;thresholdDays:number;profileId:string}[]};
const freshParams=z.strictObject({schema:z.literal('freshness-v1'),generation:z.string().regex(/^[1-9][0-9]{0,18}$/)});
const certParams=z.strictObject({schema:z.literal('certificate-expiry-v1')});
/** Only an explicit negative SMTP response proves refusal; unknown network/COMMIT outcomes stay held. */
function provenSmtpRefusal(error:unknown):boolean {
 const x=error as {responseCode?:unknown;cause?:unknown};
 return typeof x?.responseCode==='number' && x.responseCode>=400 && x.responseCode<600 || !!x?.cause && provenSmtpRefusal(x.cause);
}
@Injectable()
export class FreshnessWorker {
 constructor(@Inject(PG_POOL) private readonly pool:pg.Pool,@Inject(DB) private readonly db:Database,@Inject(QUEUE) private readonly queue:PgBoss,
  private readonly mail:MailService,@Inject(ENV) private readonly env:Env){}
 async snapshot(period:'week'|'month') { return (await this.db.execute<{id:string}>(sql`select quarterly_activity_snapshot(${period}::snapshot_period) as id`)).rows[0]; }
 async refresh(limit=1000) {
  if(!Number.isSafeInteger(limit)||limit<1||limit>10000) throw new Error('Invalid freshness batch size');
  let checked=0,last:string|null=null;
  // Keyset pages cover the entire register; old Draft rows cannot starve later Verified profiles.
  for(;;){
   const profiles:{id:string;organizationId:string}[]=(await this.db.execute<{id:string;organizationId:string}>(sql`select id,organization_id as "organizationId" from manufacturer_profile where ${last?sql`id>${last}::uuid`:sql`true`} order by id limit ${limit}`)).rows;
   for(const p of profiles) await withQueueTransaction(this.pool,async tx=>{
    await tx.execute(sql`select quarterly_tick(${p.id}::uuid)`);
    await rebuildVerifiedCatalogProjection(tx,{profileId:p.id,organizationId:p.organizationId});
   });
   checked+=profiles.length;if(profiles.length<limit)break;last=profiles.at(-1)!.id;
  }
  const notices=(await this.db.execute<Notice>(sql`select * from quarterly_notice_outbox where state='pending' order by due_on,created_at,id`)).rows;
  for(const n of notices) await this.queue.send(QUEUES.notify,{
   rule:freshnessKinds[n.kind],eventKey:`freshness:${n.id}`,profileId:n.profile_id,organizationId:n.organization_id,
   related:{type:'quarterly_notice',id:n.id},params:{schema:'freshness-v1',generation:n.generation},
  } satisfies NotifyJob,{singletonKey:`freshness:${n.id}`,singletonSeconds:60});
  return {checked,queued:notices.length};
 }
 async refreshCertificates() {
  const profiles=(await this.db.execute<{id:string;organizationId:string}>(sql`with day as materialized(select quarterly_today() today)
   select p.id,p.organization_id as "organizationId" from manufacturer_profile p cross join day
   left join profile_update_status u on u.profile_id=p.id where
   exists(select 1 from certificate_identity i left join certificate_expiry_schedule s on s.id=i.current_expiry_schedule_id
    where i.profile_id=p.id and (i.current_expiry_schedule_id is null or (s.state='active' and s.expires_on in(day.today,day.today+7,day.today+30,day.today+60))))
   or (p.update_status='active' and exists(select 1 from certificate_identity i join certificate_expiry_schedule s on s.id=i.current_expiry_schedule_id where i.profile_id=p.id and s.state='active' and s.expires_on<day.today))
   or (u.outdated_by_certificate and not exists(select 1 from certificate_identity i join certificate_expiry_schedule s on s.id=i.current_expiry_schedule_id where i.profile_id=p.id and s.state='active' and s.expires_on<day.today)) order by p.id`)).rows;
  for(const p of profiles) await withQueueTransaction(this.pool,async tx=>{
   await tx.execute(sql`select quarterly_sync_certificates(${p.id}::uuid,null::uuid),quarterly_expiry_state(${p.id}::uuid)`);
   await rebuildVerifiedCatalogProjection(tx,{profileId:p.id,organizationId:p.organizationId});
  });
  const recipients=(await this.db.execute<{recipient_key:string}>(sql`select distinct r.recipient_key from quarterly_certificate_due() d
   cross join lateral quarterly_certificate_recipients(d.profile_id) r order by r.recipient_key`)).rows;
  let queued=0;
  for(const r of recipients){
   const b=(await this.db.execute<{value:Batch|null}>(sql`select to_jsonb(quarterly_certificate_prepare(${r.recipient_key})) value`)).rows[0]?.value;
   if(!b) continue;
   await this.queue.send(QUEUES.notify,{rule:'NOT-06',eventKey:`certificate-expiry:${b.local_day}`,related:{type:'certificate_expiry_batch',id:b.id},params:{schema:'certificate-expiry-v1'}} satisfies NotifyJob,{singletonKey:`certificate-expiry:${b.id}`,singletonSeconds:60});
   queued++;
  }
  return {checked:profiles.length,queued};
 }
 async runJob(raw:unknown) {
  const parsed=notifyJobSchema.safeParse(raw);
  if(!parsed.success) return {state:'refused',sent:0};
  const job=parsed.data;
  if(job.rule==='NOT-06') return this.certificateJob(job);
  if(!(['NOT-12','NOT-15','NOT-16'] as string[]).includes(job.rule)) return {state:'refused',sent:0};
  const params=freshParams.safeParse(job.params);
  if(!params.success||job.related?.type!=='quarterly_notice'||!job.profileId||!job.organizationId||job.accountId||job.eventKey!==`freshness:${job.related.id}`) return {state:'refused',sent:0};
  const n=(await this.db.execute<Notice>(sql`select * from quarterly_notice_outbox where id=${job.related.id}::uuid`)).rows[0];
  if(!n||n.profile_id!==job.profileId||n.organization_id!==job.organizationId||n.generation!==params.data.generation||freshnessKinds[n.kind]!==job.rule) return {state:'stale',sent:0};
  // Lost completion ACK is repaired only from an immutable accepted notification journal.
  const unresolved=(await this.db.execute<Attempt>(sql`select * from quarterly_mail_attempt where outbox_id=${n.id}::uuid and disposition in('started','uncertain') order by attempted_at`)).rows;
  for(const m of unresolved) if(await this.journalExists(job.rule,job.eventKey,m.recipient_key)) await this.accept(m.id,n);
  const attempts=(await this.db.execute<Attempt>(sql`select * from quarterly_reserve(${n.id}::uuid)`)).rows;
  let sent=0,held=0;
  for(const m of attempts){
   const token=randomUUID();
   const started=(await this.db.execute<{value:boolean}>(sql`select quarterly_start_attempt(${m.id}::uuid,${token}::uuid) value`)).rows[0]?.value;
   if(!started) continue;
   try{
    const outcome=await this.mail.sendCurrent({ruleCode:job.rule,eventKey:job.eventKey,to:m.recipient_key,related:job.related},async tx=>{
     if(!(await tx.execute<{value:boolean}>(sql`select quarterly_delivery_guard(${m.id}::uuid,${token}::uuid) value`)).rows[0]?.value) return null;
     const recipient=(await tx.execute<{account_id:string|null;language:Locale}>(sql`select * from quarterly_recipients(${n.profile_id}::uuid) where recipient_key=${m.recipient_key}`)).rows[0];
     if(!recipient) return null;
     const language=recipient.language??DEFAULT_LOCALE;
     return {accountId:recipient.account_id,language,mail:renderNotification(job.rule as 'NOT-12'|'NOT-15'|'NOT-16',language,{link:appLink(this.env.PUBLIC_URL,'/app/profile')})};
    });
    if(outcome==='skipped') await this.finish(m.id,token,'cancelled');
    else {await this.accept(m.id,n);if(outcome==='sent') sent++;}
   }catch(error){
    if(await this.journalExists(job.rule,job.eventKey,m.recipient_key)) await this.accept(m.id,n);
    else {await this.finish(m.id,token,provenSmtpRefusal(error)?'rejected':'uncertain');held++;}
   }
  }
  const state=(await this.db.execute<{state:string}>(sql`select state from quarterly_notice_outbox where id=${n.id}::uuid`)).rows[0]?.state??'stale';
  return {state,sent,held};
 }
 private async journalExists(rule:string,event:string,recipient:string) {
  return (await this.db.execute<{value:boolean}>(sql`select exists(select 1 from notification where dedup_key=${rule+'\n'+event+'\n'+recipient}) value`)).rows[0]?.value===true;
 }
 private finish(id:string,token:string,outcome:string){return this.db.execute(sql`select quarterly_finish_attempt(${id}::uuid,${token}::uuid,${outcome})`);}
 private accept(id:string,n:Notice){return withQueueTransaction(this.pool,async tx=>{
  await tx.execute(sql`select quarterly_accept_delivery(${id}::uuid)`);
  await rebuildVerifiedCatalogProjection(tx,{profileId:n.profile_id,organizationId:n.organization_id});
 });}
 private async certificateJob(job:NotifyJob){
  if(!certParams.safeParse(job.params).success||job.related?.type!=='certificate_expiry_batch'||job.accountId||job.profileId||job.organizationId) return {state:'refused',sent:0};
  const b=(await this.db.execute<Batch>(sql`select id,local_day::text,recipient_key,snapshots from certificate_expiry_batch where id=${job.related.id}::uuid`)).rows[0];
  if(!b||job.eventKey!==`certificate-expiry:${b.local_day}`) return {state:'stale',sent:0};
  const journal=(await this.db.execute<{related_object_id:string|null}>(sql`select related_object_id from notification where dedup_key=${'NOT-06\n'+job.eventKey+'\n'+b.recipient_key}`)).rows[0];
  if(journal?.related_object_id){await this.db.execute(sql`select quarterly_certificate_accept(${journal.related_object_id}::uuid)`);return {state:'duplicate',sent:0};}
  const token=randomUUID();
  if(!(await this.db.execute<{value:boolean}>(sql`select quarterly_certificate_start(${b.id}::uuid,${token}::uuid) value`)).rows[0]?.value) return {state:'held',sent:0};
  try{
   const outcome=await this.mail.sendCurrent({ruleCode:'NOT-06',eventKey:job.eventKey,to:b.recipient_key,related:job.related},async tx=>{
    if(!(await tx.execute<{value:boolean}>(sql`select quarterly_certificate_dispatch_guard(${b.id}::uuid,${token}::uuid) value`)).rows[0]?.value) return null;
    const recipient=(await tx.execute<{account_id:string|null;language:Locale}>(sql`select r.* from quarterly_certificate_recipients(${b.snapshots[0]!.profileId}::uuid) r where recipient_key=${b.recipient_key} order by account_id nulls last limit 1`)).rows[0];
    if(!recipient) return null;
    const language=recipient.language??DEFAULT_LOCALE;
    const lines=(await tx.execute<{label:string;expires_on:string;threshold_days:number}>(sql`select
     coalesce(t.name,c.custom_type_name,c.number,c.identity_id::text) as label,s.expires_on::text,x."thresholdDays" as threshold_days
     from jsonb_to_recordset(${JSON.stringify(b.snapshots)}::jsonb) as x("scheduleId" uuid,"thresholdDays" integer,"profileId" uuid)
     join certificate_expiry_schedule s on s.id=x."scheduleId"
     join certificate_identity i on i.id=s.certificate_identity_id
     join profile_section ps on ps.profile_id=i.profile_id and ps.kind='certificates'
     left join profile_section_candidate cursor on cursor.profile_section_id=ps.id
     join certificate c on c.identity_id=i.id and c.section_revision_id=coalesce(ps.working_revision_id,ps.pending_revision_id,cursor.section_revision_id,ps.verified_revision_id)
     left join dictionary_entry_translation t on t.dictionary_entry_id=c.certificate_type_id and t.language=${language}::locale
     order by s.id`)).rows;
    return {accountId:recipient.account_id,language,mail:renderNotification('NOT-06',language,{certificates:lines.map(x=>`${x.label} — ${x.expires_on}`).join('\n'),link:appLink(this.env.PUBLIC_URL,'/app/profile')})};
   });
   if(outcome==='skipped'){await this.db.execute(sql`select quarterly_certificate_finish(${b.id}::uuid,${token}::uuid,'cancelled')`);return {state:'stale',sent:0};}
   await this.db.execute(sql`select quarterly_certificate_accept(${b.id}::uuid),quarterly_certificate_finish(${b.id}::uuid,${token}::uuid,'accepted')`);
   return {state:outcome,sent:outcome==='sent'?1:0};
  }catch(error){
   if(await this.journalExists('NOT-06',job.eventKey,b.recipient_key)) {await this.db.execute(sql`select quarterly_certificate_accept(${b.id}::uuid),quarterly_certificate_finish(${b.id}::uuid,${token}::uuid,'accepted')`);return {state:'recovered',sent:0};}
   await this.db.execute(sql`select quarterly_certificate_finish(${b.id}::uuid,${token}::uuid,${provenSmtpRefusal(error)?'rejected':'uncertain'})`);
   return {state:'held',sent:0};
  }
 }
}
