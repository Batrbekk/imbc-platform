import { randomUUID } from 'node:crypto';
import type { Locale } from '@imbc/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import type { PgBoss } from 'pg-boss';
import { ProblemException } from '../../common/problem.js';
import { ENV, type Env } from '../../config/env.js';
import { PG_POOL, type Database } from '../../database/database.module.js';
import { boundLockWaits,lockWaitExceeded,sqlState } from '../../database/lock-waits.js';
import { withQueueTransaction } from '../../database/transaction.js';
import { QUEUE } from '../../infra/infra.module.js';
import { QUEUES } from '../../jobs/queues.js';
import { MailService } from '../../mail/mail.service.js';
import { IdentityProvisioningService } from '../auth/identity-provisioning.service.js';
import { KeycloakAdminService } from '../auth/keycloak-admin.service.js';
import type { AuthUser } from '../auth/auth.types.js';
import { renderMigrationNotice } from './migration-mail.js';
export interface Plan { batchId:string;applyRunId:string;acceptanceId:string;smeSealId:string;manifestSha256:string;importTargetId:string;profileId:string;organizationId:string;bin:string;companyName:string|null;loginEmail:string|null;companyEmail:string|null;contacts:string[];loginEmailDecisionSha256:string|null;planSha256:string;eligible:boolean;reason:string|null }
interface Run { id:string;batch_id:string;profile_id:string;organization_id:string;requested_by:string;login_email:string;company_name:string;locale:Locale;plan_sha256:string }
interface Account { id:string;organization_id:string;email:string;role:string;state:string;idp_subject:string|null;locale:Locale;last_sign_in_at:unknown;credentials_changed_at:unknown;inactive_since:unknown }
const conflict = () => new ProblemException(409,'migration_identity_conflict','Аккаунт компании не соответствует принятому приглашению');
const acceptedBatchRequired = () => new ProblemException(409,'migration_invitation_accepted_batch_required','Для приглашения нужна принятая и применённая миграция производителей');
function invitationProblem(error:unknown):never {
  if (sqlState(error)==='42501') throw new ProblemException(403,'forbidden','Нет прав на приглашение перенесённых производителей');
  if (lockWaitExceeded(error)||sqlState(error)==='40P01')
    throw new ProblemException(503,'migration_invitation_busy','Приглашения обрабатываются. Повторите попытку.');
  const pgError=error as {constraint?:unknown;cause?:{constraint?:unknown}}|null;
  if (sqlState(error)==='23514'&&(pgError?.constraint??pgError?.cause?.constraint)==='migration_invite_accepted_batch')
    throw acceptedBatchRequired();
  throw error;
}
@Injectable()
export class MigrationInvitesService {
  constructor(@Inject(PG_POOL) private readonly pool:pg.Pool,@Inject(QUEUE) private readonly queue:PgBoss,
    private readonly identities:IdentityProvisioningService,private readonly keycloak:KeycloakAdminService,
    private readonly mail:MailService,@Inject(ENV) private readonly env:Env) {}
  private async plans(tx:Database,actor:string,batch:string,profile:string|null=null):Promise<Plan[]> {
    return (await tx.execute<{plan:Plan}>(sql`select migration_invite_plan(${actor}::uuid,${batch}::uuid,${profile}::uuid) plan`)).rows.map(r=>r.plan);
  }
  private async fence(tx:Database,writesAccount=false):Promise<void> {
    await tx.execute(sql`select migration_invite_identity_fence(${writesAccount}::boolean)`);
  }
  private async audit(tx:Database,actor:string,id:string,kind:string):Promise<string> {
    return (await tx.execute<{id:string}>(sql`insert into audit_entries(user_id,organization_id,action,object_type,object_id,outcome,diff,is_account_event)
      values(${actor}::uuid,migration_invite_authority(${actor}::uuid),'migration.invite','migration_invitation',${id},'ok',${JSON.stringify({kind})}::jsonb,true)returning id`)).rows[0]!.id;
  }
  async currentBatch(actor:AuthUser) {
    return withQueueTransaction(this.pool,async tx=>{
      await boundLockWaits(tx);
      const selected=(await tx.execute<{batch_id:string|null}>(sql`select migration_invite_current_batch(${actor.id}::uuid) batch_id`)).rows[0];
      return {batchId:selected?.batch_id??null};
    }).catch(invitationProblem);
  }
  async plan(actor:AuthUser,batch:string) {
    return withQueueTransaction(this.pool,async tx=> {
      await boundLockWaits(tx);
      return this.plans(tx,actor.id,batch);
    }).catch(invitationProblem);
  }
  async start(actor:AuthUser,batch:string) {
    return withQueueTransaction(this.pool,async(tx,queueDb)=> {
      await boundLockWaits(tx);
      await this.fence(tx);
      await tx.execute(sql`select migration_invite_authority(${actor.id}::uuid)`);
      await tx.execute(sql`select pg_advisory_xact_lock(2146711142,hashtext(${batch}))`);
      const plan=await this.plans(tx,actor.id,batch),result:{profileId:string;runId:string|null;reason:string|null}[]=[];
      for (const p of plan) {
        if(!p.eligible||!p.loginEmail||!p.companyName){result.push({profileId:p.profileId,runId:null,reason:p.reason??'invalid_approved_login'});continue;}
        const existing=(await tx.execute<{id:string}>(sql`select id from migration_invitation_run where batch_id=${batch}::uuid and profile_id=${p.profileId}::uuid`)).rows[0];
        if(existing){result.push({profileId:p.profileId,runId:existing.id,reason:null});continue;}
        const accounts=(await tx.execute<Account & Record<string,unknown>>(sql`select * from user_accounts where
          (organization_id=${p.organizationId}::uuid and role='manufacturer') or lower(email)=${p.loginEmail}`)).rows;
        if(accounts.some(a=>a.organization_id!==p.organizationId||a.email!==p.loginEmail||a.role!=='manufacturer'||a.state!=='invited'||!a.idp_subject||a.last_sign_in_at||a.credentials_changed_at||a.inactive_since)) {
          result.push({profileId:p.profileId,runId:null,reason:'migration_identity_conflict'});continue;
        }
        const id=randomUUID(),audit=await this.audit(tx,actor.id,id,'requested');
        await tx.execute(sql`insert into migration_invitation_run(id,batch_id,apply_run_id,acceptance_id,sme_seal_id,manifest_sha256,import_target_id,profile_id,organization_id,login_email,company_name,plan_sha256,requested_by,audit_entry_id)
          values(${id}::uuid,${batch}::uuid,${p.applyRunId}::uuid,${p.acceptanceId}::uuid,${p.smeSealId}::uuid,${p.manifestSha256},${p.importTargetId}::uuid,${p.profileId}::uuid,${p.organizationId}::uuid,${p.loginEmail},${p.companyName},${p.planSha256},${actor.id}::uuid,${audit}::uuid)`);
        for(const email of [...new Set([p.loginEmail,p.companyEmail,...p.contacts].filter((e):e is string=>!!e))].sort())
          await tx.execute(sql`insert into migration_invitation_recipient(id,run_id,email,kind)values(${randomUUID()}::uuid,${id}::uuid,${email},${email===p.loginEmail?'password':'notice'})`);
        await this.queue.send(QUEUES.migrationProvision,{runId:id},{db:queueDb,singletonKey:id,singletonSeconds:60});
        result.push({profileId:p.profileId,runId:id,reason:null});
      }
      return {batchId:batch,companies:result};
    }).catch(invitationProblem);
  }
  private async run(tx:Database,id:string):Promise<Run|null> {
    const run=(await tx.execute<Run & Record<string,unknown>>(sql`select * from migration_invitation_run where id=${id}::uuid`)).rows[0];
    if(!run)return null;
    const plan=(await this.plans(tx,run.requested_by,run.batch_id,run.profile_id))[0];
    if(!plan?.eligible||plan.organizationId!==run.organization_id||plan.loginEmail!==run.login_email||plan.planSha256!==run.plan_sha256)throw conflict();
    return run;
  }
  private async account(tx:Database,run:Run):Promise<Account|null> {
    // The identity fence protects the candidate set, including no matching row.
    const accounts=(await tx.execute<Account & Record<string,unknown>>(sql`select * from user_accounts where
      (organization_id=${run.organization_id}::uuid and role='manufacturer') or lower(email)=${run.login_email}`)).rows;
    if(accounts.length>1||accounts.some(a=>a.organization_id!==run.organization_id||a.email!==run.login_email||a.role!=='manufacturer'))throw conflict();
    return accounts[0]??null;
  }
  private initial(account:Account):boolean {
    return account.state==='invited'&&!!account.idp_subject&&!account.last_sign_in_at&&!account.credentials_changed_at&&!account.inactive_since;
  }
  async provision({runId}:{runId:string}):Promise<void> {
    // Preliminary lookup is not authority. The exact plan and actor are re-read under locks before create().
    const bin=(await this.pool.query<{bin:string}>(`select o.bin from migration_invitation_run r join organizations o on o.id=r.organization_id where r.id=$1`,[runId])).rows[0]?.bin;
    if(!bin)return;
    await this.identities.provisionMigrated(bin,tx=>this.fence(tx,true),async(tx,queueDb,create)=> {
      const run=await this.run(tx,runId);if(!run)return;
      if((await tx.execute(sql`select 1 from migration_invitation_event where run_id=${runId}::uuid and kind='provisioned'`)).rows.length)return;
      let account=await this.account(tx,run);
      if(account&&!this.initial(account))throw conflict();
      if(!account) {
        const subject=await create({email:run.login_email,locale:run.locale,provisioningKey:run.id});
        // Causal locks still held; repeat authority/tenant checks after provider acknowledgement.
        await this.run(tx,runId);await this.account(tx,run);
        account=(await tx.execute<Account & Record<string,unknown>>(sql`insert into user_accounts(organization_id,email,role,state,locale,idp_subject)
          values(${run.organization_id}::uuid,${run.login_email},'manufacturer','invited',${run.locale}::locale,${subject})returning *`)).rows[0]!;
      }
      if(!await this.keycloak.awaitingInitialPasswordSetup(account.idp_subject!,account.email))throw conflict();
      const audit=await this.audit(tx,run.requested_by,run.id,'provisioned');
      await tx.execute(sql`insert into migration_invitation_event(id,run_id,kind,account_id,audit_entry_id)values(${randomUUID()}::uuid,${run.id}::uuid,'provisioned',${account.id}::uuid,${audit}::uuid)`);
      const recipients=(await tx.execute<{id:string}>(sql`select id from migration_invitation_recipient where run_id=${run.id}::uuid order by id`)).rows;
      for(const r of recipients)await this.queue.send(QUEUES.migrationDeliver,{recipientId:r.id},{db:queueDb,singletonKey:r.id,singletonSeconds:60});
    });
  }
  async deliver({recipientId}:{recipientId:string}):Promise<void> {
    await withQueueTransaction(this.pool,async tx=>{
      await tx.execute(sql`set transaction isolation level read committed`);
      await boundLockWaits(tx);
      await this.fence(tx);
      await tx.execute(sql`select pg_advisory_xact_lock(2146711143,hashtext(${recipientId}))`);
      const recipient=(await tx.execute<{id:string;run_id:string;kind:'password'|'notice';email:string}>(sql`
        select id,run_id,kind,email from migration_invitation_recipient where id=${recipientId}::uuid`)).rows[0];
      if(!recipient)return;
      const run=await this.run(tx,recipient.run_id);if(!run)return;
      if((await tx.execute(sql`select 1 from migration_invitation_event where recipient_id=${recipientId}::uuid and kind='delivered'`)).rows.length)return;
      const allowed=(await tx.execute<{allowed:boolean}>(sql`
        select exists(select 1 from notification_rule where code='NOT-01' and enabled and recipient_rule='person')
        and not exists(select 1 from user_accounts where lower(email)=${recipient.email} and role='observer') allowed`)).rows[0]?.allowed;
      if(!allowed)return;
      const account=await this.account(tx,run);
      if(!account?.idp_subject||!['active','invited'].includes(account.state))return;
      const subject=account.idp_subject,isPassword=recipient.kind==='password';
      if(isPassword&&(!this.initial(account)||!await this.keycloak.awaitingInitialPasswordSetup(subject,account.email)))return;
      const audit=await this.audit(tx,run.requested_by,run.id,'delivered');
      await tx.execute(sql`insert into migration_invitation_event(id,run_id,kind,recipient_id,account_id,audit_entry_id)values(${randomUUID()}::uuid,${run.id}::uuid,'delivered',${recipientId}::uuid,${account.id}::uuid,${audit}::uuid)`);
      await this.mail.sendOnceInTransaction(tx,{ruleCode:'NOT-01',eventKey:`migration:${run.id}`,to:recipient.email,
        accountId:isPassword?account.id:null,language:account.locale,related:{type:'migration_invitation',id:run.id}},
        isPassword?async()=>{
          await this.keycloak.prepareMigratedInvitation(subject,account.email,account.locale);
          await this.keycloak.sendPasswordEmail(subject);
        }:renderMigrationNotice(account.locale,run.company_name,this.env.PUBLIC_URL));
    });
  }
}
