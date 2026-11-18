import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { PgBoss } from 'pg-boss';
import nodemailer from 'nodemailer';
import { startMigrationIdp } from './support/migration-idp.js';
import { completeMigrationIdpSignIn } from './support/migration-idp-browser.js';
import { assertNativeMailpit } from './support/native-cohort.js';
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { migrationInvitationReportSchema, ROLES, type Role } from '@imbc/contracts';
import { AuditService } from '../src/common/audit.service.js';
import * as schema from '../src/database/schema/index.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import type { Env } from '../src/config/env.js';
import { MailService } from '../src/mail/mail.service.js';
import { QUEUES } from '../src/jobs/queues.js';
import { sha256 } from '../src/modules/auth/crypto.js';
import { SessionService } from '../src/modules/auth/session.service.js';
import { IdentityProvisioningService } from '../src/modules/auth/identity-provisioning.service.js';
import type { KeycloakAdminService } from '../src/modules/auth/keycloak-admin.service.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { InitialImportService } from '../src/modules/initial-import/initial-import.service.js';
import { rowPlanSchema } from '../src/modules/initial-import/import-plan.js';
import { MigrationInvitesService } from '../src/modules/migration-invites/migration-invites.service.js';
import { MigrationInvitesController } from '../src/modules/migration-invites/migration-invites.controller.js';
import { renderMigrationNotice } from '../src/modules/migration-invites/migration-mail.js';
import { startHttp, type HttpStand } from './support/http.js';
import { ORGANIZATION_TYPE } from './support/organization-type.js';
import { fixtureWorkbook,inline } from './support/initial-workbook.js';
import { migrateThrough,openTestPool,resetDatabase } from './support/database.js';
import { JobHandlers } from '../src/worker/handlers.service.js';

const EXISTING_EMAIL='adopted@migration.local';
const inviteEndpoint='/api/v1/admin/migration-invitations';
const sharedLoginBins=['001100000004','001100000005'] as const;
const acceptedBins=['001100000001','001100000002','001100000003',...sharedLoginBins] as const;

interface ProfileFootprint {
  bin:string;
  id:string;
  organization_id:string;
  status:string;
  source:string;
  migrated:boolean;
  content_sha256:string;
}
// Real accepted synthetic batch from native 41 semantics; no fabricated apply/seal/acceptance rows.
for(const provider of ['fake','local'] as const) describe.skipIf(!process.env.TEST_DATABASE_URL)(`NOT25 actual0–37 + immutable41 + own42 PostgreSQL/HTTP provider=${provider}`,()=>{
  let pool:pg.Pool,appPool:pg.Pool,boss:PgBoss,service:MigrationInvitesService,http:HttpStand,batch:string;
  let actors:Record<Role,AuthUser>;let runId:string,adoptionRunId:string;
  let acceptedProfiles:ProfileFootprint[];

  async function acceptedProfileFootprint():Promise<ProfileFootprint[]> {
    return (await pool.query<ProfileFootprint>(`
      select o.bin,p.id,p.organization_id,p.status,p.source,p.migrated,
        encode(sha256(convert_to(to_jsonb(p)::text,'UTF8')),'hex') as content_sha256
      from manufacturer_profile p join organizations o on o.id=p.organization_id
      where p.migration_flags->>'sourceBatchId'=($1::uuid)::text or exists (
        select 1 from import_target t where t.batch_id=$1::uuid and t.target_kind='manufacturer_profile'
          and t.organization_id=p.organization_id
      )
      order by o.bin,p.id
    `,[batch])).rows;
  }

  async function expectPreservedAcceptedProfiles() {
    expect(await acceptedProfileFootprint()).toEqual(acceptedProfiles);
    const {rows}=await pool.query(`
      select t.scope_key as bin,
        exists (select 1 from migration_invitation_run r where r.batch_id=t.batch_id and r.profile_id=t.target_id) as has_request,
        exists (select 1 from user_accounts a where a.organization_id=t.organization_id) as has_account
      from import_target t
      where t.batch_id=$1 and t.target_kind='manufacturer_profile' and t.scope_key=any($2::text[])
      order by t.scope_key
    `,[batch,sharedLoginBins]);
    expect(rows).toEqual(sharedLoginBins.map(bin=>({bin,has_request:false,has_account:false})));
  }
  let existing:{id:string;subject:string};let local:Awaited<ReturnType<typeof startMigrationIdp>>|undefined;let transport:ReturnType<typeof nodemailer.createTransport>|undefined;const appRole='migration_invites_'+randomUUID().replaceAll('-','');
  const password=vi.fn(async(_subject:string):Promise<void>=>undefined),deleted=vi.fn(async(_subject:string):Promise<void>=>undefined),created=vi.fn(async(_input:{email:string;locale:string;provisioningKey?:string}):Promise<string>=>randomUUID());
  const prepare=vi.fn(async(_subject:string,_email:string,_locale:string):Promise<void>=>undefined);
  const keycloak={createUser:created,deleteUser:deleted,findMigratedProvisioning:vi.fn(async(_email:string,_key:string):Promise<string|null>=>null),sendPasswordEmail:password,prepareMigratedInvitation:prepare,awaitingInitialPasswordSetup:vi.fn(async(_subject:string,_email:string)=>true)};
  const sent:{to:string;text:string;subject:string}[]=[];
  beforeAll(async()=>{
    vi.setConfig({hookTimeout:120000,testTimeout:30000});
    if(provider==='local'){local=await startMigrationIdp();created.mockImplementation(input=>local!.keycloak.createUser(input));password.mockImplementation(subject=>local!.keycloak.sendPasswordEmail(subject));deleted.mockImplementation(subject=>local!.keycloak.deleteUser(subject));keycloak.awaitingInitialPasswordSetup.mockImplementation((subject,email)=>local!.keycloak.awaitingInitialPasswordSetup(subject,email));keycloak.findMigratedProvisioning.mockImplementation((email,key)=>local!.keycloak.findMigratedProvisioning(email,key));transport=nodemailer.createTransport(assertNativeMailpit(process.env.SURVEY_NOTICE_TEST_SMTP_URL,'smtp'));}
    if(local)prepare.mockImplementation((subject,email,locale)=>local!.keycloak.prepareMigratedInvitation(subject,email,locale));
    pool=openTestPool();await resetDatabase(pool);await migrateThrough(pool);
    const db=drizzle(pool,{schema,casing:'snake_case'}),initial=new InitialImportService(pool,new AuditService(db));
    const imbc=(await pool.query("select id from organizations where type='imbc'")).rows[0].id;actors={} as Record<Role,AuthUser>;
    for(const role of ROLES){const type=ORGANIZATION_TYPE[role],org=type==='imbc'?imbc:(await pool.query('insert into organizations(type,name,bin)values($1,$2,$3)returning id',[type,'Invite fixture '+role,type==='manufacturer'?'261100000041':null])).rows[0].id;
      const a=(await pool.query("insert into user_accounts(organization_id,role,state,email)values($1,$2,'active',$3)returning id",[org,role,role+'@invite.local'])).rows[0];actors[role]={id:a.id,role,organizationId:org,organizationType:type,email:role+'@invite.local',fullName:null,locale:'kk'};}
    const workbook=fixtureWorkbook('manufacturer',[
      inline('C2','Migrated synthetic company')+inline('D2','001100000001')+inline('O2','Synthetic product one'),
      inline('C3','Missing login synthetic company')+inline('D3','001100000002')+inline('O3','Synthetic product two'),
      inline('C4','Existing login synthetic company')+inline('D4','001100000003')+inline('O4','Synthetic product three'),
      inline('C5','Shared login fixture A')+inline('D5',sharedLoginBins[0])+inline('O5','Synthetic product four'),
      inline('C6','Shared login fixture B')+inline('D6',sharedLoginBins[1])+inline('O6','Synthetic product five'),
    ]);
    batch=(await initial.stage(actors.expert,'manufacturer','invitation-fixture.xlsx',workbook)).batchId;
    const source=(await pool.query('select id,excel_row_number from import_row where batch_id=$1 order by excel_row_number',[batch])).rows;
    for(const r of source){const n=r.excel_row_number,
      login=n===2?'company@migration.local':n===4?EXISTING_EMAIL:n===5?'Shared@migration.local':n===6?'shared@migration.local':null;
      const plan=rowPlanSchema.parse({outcome:'flagged',reason:'Explicit synthetic SME resolution with original BIN checksum warning',evidenceCells:['C'+n,'D'+n],
      columnDecisions:Array.from({length:38},(_,i)=>{const column=i<26?String.fromCharCode(65+i):'A'+String.fromCharCode(65+i-26);return{column,disposition:column==='A'?'metadata':['C','D','O'].includes(column)?'mapped':'empty',reason:'Synthetic complete column reconciliation'};}),
      manufacturer:{company:{bin:acceptedBins[n-2],legalName:n===2?'Migrated synthetic company':n===3?'Missing login synthetic company':n===4?'Existing login synthetic company':'Shared login fixture '+n,companyEmail:login,loginEmail:login,loginEmailDecision:login?'Approved explicit company mailbox by SME and IMBC':null,contacts:n===2?[{emails:['company@migration.local']},{emails:['contact@migration.local']}]:[]},identityDecision:'Preserved original BIN with checksum warning',products:[{scopeKey:'synthetic-product-'+n,nameEn:'Synthetic product row '+n}]}});
      await initial.resolve(actors.expert,batch,r.id,{supersedesId:null,plan});}
    const seal=await initial.seal(actors.expert,batch),acceptance=await initial.accept(actors.director,batch,{reviewedRowIds:source.map(r=>r.id),fieldsCompared:38*source.length,mismatchedFields:0,conclusion:'All synthetic rows compared independently'});
    await initial.apply(actors.expert,batch,{sourceSha256:(await pool.query('select source_sha256 from import_batch where id=$1',[batch])).rows[0].source_sha256,sealId:seal.sealId,acceptanceId:acceptance.acceptanceId,manifestSha256:seal.manifestSha256});
    acceptedProfiles=await acceptedProfileFootprint();
    expect(acceptedProfiles.map(({bin,status,source,migrated})=>({bin,status,source,migrated}))).toEqual(
      acceptedBins.map(bin=>({bin,status:'draft',source:'migration',migrated:true})),
    );
    const existingSubject=local?await local.keycloak.createUser({email:EXISTING_EMAIL,firstName:'Existing',locale:'en'}):randomUUID();
    const existingRow=(await pool.query(`insert into user_accounts(organization_id,email,role,state,locale,idp_subject)
      select id,$1,'manufacturer','invited','ru',$2 from organizations where bin='001100000003' returning id`,[EXISTING_EMAIL,existingSubject])).rows[0];
    existing={id:existingRow.id,subject:existingSubject};
    await pool.query(`create role "${appRole}"`);await applyAppRoleGrants(pool,appRole);
    appPool=new pg.Pool({connectionString:process.env.TEST_DATABASE_URL,max:5,options:`-c role=${appRole}`});
    boss=new PgBoss({connectionString:process.env.TEST_DATABASE_URL,schema:'pgboss_auth_test',supervise:false,schedule:false});await boss.start();
    for(const q of [QUEUES.migrationProvision,QUEUES.migrationDeliver,QUEUES.cleanupIdentity])await boss.createQueue(q);
    await pool.query(`grant usage on schema pgboss_auth_test to "${appRole}";grant select,insert,update,delete on all tables in schema pgboss_auth_test to "${appRole}"`);
    const appDb=drizzle(appPool,{schema,casing:'snake_case'}),mailer={sendMail:async(m:{to:string;text:string;subject:string})=>{expect(m.to.endsWith('.local')).toBe(true);if(transport)await transport.sendMail({from:'sender@migration.local',...m});sent.push(m);}};
    const env={PUBLIC_URL:'http://imbc.local',MAIL_FROM:'IMBC <sender@imbc.local>',SESSION_SECRET:'synthetic migration fixture '+randomUUID()} as Env;
    const sessions=new SessionService(appDb,env);
    await pool.query("insert into responsibility_acceptances(user_id,text_version) values($1,'1')",[actors.administrator.id]);
    for (const cookie of ['administrator','second-admin-session'])
      await pool.query(`insert into sessions(token_hash,user_id,auth_version,idp_session_id,idp_auth_time,mfa_passed,expires_at)
        select $1,id,auth_version,$2,now(),true,now()+interval '1 hour' from user_accounts where id=$3`,
      [sha256(cookie),randomUUID(),actors.administrator.id]);
    service=new MigrationInvitesService(appPool,boss,new IdentityProvisioningService(appPool,boss,keycloak as unknown as KeycloakAdminService),keycloak as unknown as KeycloakAdminService,new MailService(mailer as never,env,appDb),env,sessions,new AuditService(appDb));
    http=await startHttp({controllers:[MigrationInvitesController],providers:[{provide:MigrationInvitesService,useValue:service}],actors,
      sessions:{resolve:async token=>{
        if (token==='administrator'||token==='second-admin-session') return sessions.resolve(token);
        if (!token||!(ROLES as readonly string[]).includes(token)) return null;
        return {sessionId:randomUUID(),mfaPassed:true,responsibilityAccepted:true,user:actors[token as Role]};
      }},
    });
  },120000);
  afterAll(async()=>{await http?.close();transport?.close();await local?.close();await boss?.stop();await appPool?.end();if(pool){if((await pool.query('select to_regrole($1) present',[appRole])).rows[0].present)await pool.query(`drop owned by "${appRole}";drop role "${appRole}"`);await pool.end();}});
  it.each(ROLES)('authorizes actual %s current account/IMBC tenant/narrow policy at HTTP and database boundary',async role=>{
    const r=await http.get(inviteEndpoint+'/'+batch,role);expect(r.status).toBe(role==='administrator'?200:403);
    if(role==='administrator'){
      const text=await r.text();
      expect(text).not.toMatch(/@|columnDecisions|loginEmail|companyEmail|manifestSha256|business|evidenceCells|identityDecision|raw|Approved explicit/);
      expect(migrationInvitationReportSchema.safeParse(JSON.parse(text)).success).toBe(true);
    }
  });
  it('discovers only the accepted manufacturer batch and returns a typed unavailable-batch response',async()=>{
    const root='/api/v1/admin/migration-invitations';
    const allowed=await http.get(root,'administrator');
    expect(allowed.status).toBe(200);expect(allowed.headers.get('cache-control')).toBe('no-store');
    expect(await allowed.json()).toEqual({batchId:batch});
    expect((await http.get(root,'director')).status).toBe(403);
    const unavailable=await http.get(root+'/'+randomUUID(),'administrator');
    expect(unavailable.status).toBe(409);
    expect(await unavailable.json()).toMatchObject({code:'migration_invitation_accepted_batch_required'});
  });
  async function readReport() {
    const response=await http.get(inviteEndpoint+'/'+batch,'administrator');
    expect(response.status).toBe(200);
    return migrationInvitationReportSchema.parse(await response.json());
  }
  async function sendPlan(reviewToken: string, cookie='administrator', expectedAccount=actors.administrator.id) {
    return fetch(http.base+inviteEndpoint+'/'+batch,{
      method:'POST',
      headers:{origin:'https://imbc.example.kz',cookie:'imbc-session='+cookie,'content-type':'application/json',
        'x-imbc-migration-account':expectedAccount},
      body:JSON.stringify({reviewToken}),
    });
  }
  it('persists fallback SQL authority denials after rollback without writing requests',async()=>{
    const report=await readReport();
    const guardDenials=http.audit.record.mock.calls.length;
    const policy=`role='administrator' and data_class='e_administration' and action='migration.invite' and condition='none'`;
    expect((await pool.query("update policy_rule set effect='deny' where "+policy)).rowCount).toBe(1);
    try {
      const denied=await sendPlan(report.reviewToken);
      expect(denied.status).toBe(403);
      expect(await denied.json()).toMatchObject({code:'forbidden'});
      expect(http.audit.record.mock.calls).toHaveLength(guardDenials);
      expect((await pool.query(`
        select user_id,organization_id,object_id,outcome,diff,is_account_event
        from audit_entries where action='migration.invite' and object_type='migration_invitation_batch' and outcome='denied'
      `)).rows).toEqual([{
        user_id:actors.administrator.id,organization_id:actors.administrator.organizationId,object_id:batch,
        outcome:'denied',diff:{kind:'start'},is_account_event:true,
      }]);
      expect((await pool.query('select id from migration_invitation_run')).rows).toHaveLength(0);
      expect((await pool.query('select id from pgboss_auth_test.job where name=$1',[QUEUES.migrationProvision])).rows).toHaveLength(0);
    } finally {
      await pool.query("update policy_rule set effect='allow' where "+policy);
    }
  });
  it('reports the exact accepted accounts and refuses stale plan, a replaced session, and a changed browser actor without writing',async()=>{
    const report=await readReport();
    expect(report.companies.map(c=>c.status)).toEqual(['ready','excluded','ready','excluded','excluded']);
    expect(report.companies[1]).toMatchObject({status:'excluded',reason:'missing_approved_login_email'});
    for (const entry of report.companies.slice(3))
      expect(entry).toMatchObject({status:'excluded',reason:'ambiguous_approved_login_email'});
    expect((await http.send('POST',inviteEndpoint+'/'+batch,'administrator')).status).toBe(400);
    expect((await sendPlan(report.reviewToken,'second-admin-session')).status).toBe(409);
    const switched=await sendPlan(report.reviewToken,'administrator',randomUUID());
    expect(switched.status).toBe(409);
    expect(await switched.json()).toMatchObject({code:'migration_invitation_session_changed'});
    await pool.query("update user_accounts set state='active' where id=$1",[existing.id]);
    try {
      const changed=await sendPlan(report.reviewToken);
      expect(changed.status).toBe(409);
      expect(await changed.json()).toMatchObject({code:'migration_invitation_plan_changed'});
      expect((await readReport()).companies[2]).toMatchObject({status:'excluded',reason:'migration_identity_conflict'});
    } finally {
      await pool.query("update user_accounts set state='invited' where id=$1",[existing.id]);
    }
    expect((await pool.query('select count(*)::int n from migration_invitation_run')).rows[0].n).toBe(0);
    expect(created).not.toHaveBeenCalled();
  });
  it('appends one receipt/outbox per reviewed company and reuses existing receipts after a lost response',async()=>{
    const report=await readReport();
    const response=await sendPlan(report.reviewToken);
    expect(response.status).toBe(200);
    // Ignore the first response body as a browser losing its HTTP response would.
    const replay=await sendPlan(report.reviewToken);
    expect(replay.status).toBe(200);
    const result=migrationInvitationReportSchema.parse(await replay.json());
    const runs=(await pool.query('select id,login_email from migration_invitation_run where batch_id=$1',[batch])).rows;
    runId=runs.find(r=>r.login_email==='company@migration.local')!.id;
    adoptionRunId=runs.find(r=>r.login_email===EXISTING_EMAIL)!.id;
    expect(runs).toHaveLength(2);
    expect(result.companies.map(c=>c.status)).toEqual(['requested','excluded','requested','excluded','excluded']);
    expect(result.reviewToken).toBe(report.reviewToken);
    const recipients=(await pool.query('select email,kind from migration_invitation_recipient where run_id=$1 order by email',[runId])).rows;
    expect(recipients).toEqual([{email:'company@migration.local',kind:'password'},{email:'contact@migration.local',kind:'notice'}]);
    expect((await pool.query('select id from pgboss_auth_test.job where name=$1',[QUEUES.migrationProvision])).rows).toHaveLength(2);
    expect(created).not.toHaveBeenCalled();expect(password).not.toHaveBeenCalled();expect(sent).toHaveLength(0);
    expect(await readReport()).toEqual(result);
  });
  it('current actor block before worker prevents IdP side effect',async()=>{
    await pool.query("update user_accounts set state='blocked' where id=$1",[actors.administrator.id]);await expect(service.provision({runId})).rejects.toThrow();expect(created).not.toHaveBeenCalled();await pool.query("update user_accounts set state='active' where id=$1",[actors.administrator.id]);
  });
  it('rechecks policy before worker and preserves outbox for approved retry',async()=>{
    const deletedRule=(await pool.query("delete from policy_rule where action='migration.invite' and role='administrator' returning *")).rows;
    await expect(service.provision({runId})).rejects.toThrow();expect(created).not.toHaveBeenCalled();
    for(const r of deletedRule)await pool.query('insert into policy_rule(id,role,data_class,action,condition,effect)values($1,$2,$3,$4,$5,$6)',[r.id,r.role,r.data_class,r.action,r.condition,r.effect]);
  });
  it('holds actor/org/policy locks across IdP create and commits one manufacturer without NDA or fresh profile',async()=>{
    let release!:()=>void,entered!:()=>void;const enteredPromise=new Promise<void>(r=>entered=r),hold=new Promise<void>(r=>release=r);
    created.mockImplementationOnce(async(input)=>{entered();await hold;return local?local.keycloak.createUser(input):randomUUID();});
    const work=service.provision({runId});work.catch(()=>undefined);await enteredPromise;
    const client=await pool.connect();await client.query('begin');await client.query("set local lock_timeout='250ms'");
    await expect(client.query("update user_accounts set role='expert' where id=$1",[actors.administrator.id])).rejects.toMatchObject({code:'55P03'});await client.query('rollback');client.release();
    release();await work;
    const a=(await pool.query("select * from user_accounts where email='company@migration.local'")).rows[0];expect(a).toMatchObject({role:'manufacturer',state:'invited',platform_terms_accepted_at:null,personal_data_accepted_at:null});
    expect((await pool.query("select count(*)::int n from user_accounts where email='contact@migration.local'")).rows[0].n).toBe(0);
    expect((await pool.query('select count(*)::int n from account_nda_acceptance')).rows[0].n).toBe(0);
    await service.provision({runId});expect(created).toHaveBeenCalledTimes(1);
    await expectPreservedAcceptedProfiles();
  });
  it('delivers company Keycloak NOT01 and contact NOT01 once; acknowledged logical replay is silent',async()=>{
    const recipients=(await pool.query('select id,kind from migration_invitation_recipient where run_id=$1 order by kind',[runId])).rows;
    const recipientId=recipients.find(r=>r.kind==='password')!.id;
    await service.deliver({recipientId});
    await service.deliver({recipientId});
    const contactId=recipients.find(r=>r.kind==='notice')!.id;
    await pool.query("update notification_rule set enabled=false where code='NOT-01'");
    try{await service.deliver({recipientId:contactId});expect(sent).toHaveLength(0);}
    finally{await pool.query("update notification_rule set enabled=true where code='NOT-01'");}
    await pool.query("update user_accounts set email='contact@migration.local' where id=$1",[actors.observer.id]);
    try{await service.deliver({recipientId:contactId});expect(sent).toHaveLength(0);}
    finally{await pool.query("update user_accounts set email=$2 where id=$1",[actors.observer.id,actors.observer.email]);}
    // Simulate persisted state after real password setup/sign-in. An invitation
    // link is no longer needed; the separately queued contact notice still is.
    await pool.query("update user_accounts set state='active',last_sign_in_at=now(),credentials_changed_at=now(),locale='ru' where email='company@migration.local'");
    const evidenceCalls=keycloak.awaitingInitialPasswordSetup.mock.calls.length;
    await service.deliver({recipientId:contactId});
    await service.deliver({recipientId:contactId});
    expect(keycloak.awaitingInitialPasswordSetup).toHaveBeenCalledTimes(evidenceCalls);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(password).toHaveBeenCalledTimes(1);expect(sent).toHaveLength(1);expect(sent[0]!.to).toBe('contact@migration.local');expect(sent[0]!.text).not.toContain('action-token');
    expect(sent[0]!.text).toContain('пяти рабочих дней');
    expect((await pool.query("select count(*)::int n from migration_invitation_event where kind='delivered'")).rows[0].n).toBe(2);
    expect((await pool.query(`select recipient_email,language,user_account_id is not null account from notification
      where related_object_type='migration_invitation' order by recipient_email`)).rows).toEqual([
      {recipient_email:'company@migration.local',language:'kk',account:true},
      {recipient_email:'contact@migration.local',language:'ru',account:false},
    ]);
    await expectPreservedAcceptedProfiles();
  });
  it('adopts the exact existing invited account and prepares only its once-claimed password email',async()=>{
    if(local) {
      const before=await(await local.admin('/migration-local/users/'+existing.subject)).json() as {attributes?:Record<string,string[]>};
      expect(before.attributes?.imbcMigratedInvitation).toBeUndefined();
    }
    await service.provision({runId:adoptionRunId});
    const target=(await pool.query('select id,kind from migration_invitation_recipient where run_id=$1',[adoptionRunId])).rows;
    expect(target).toHaveLength(1); expect(target[0]!.kind).toBe('password');
    await service.deliver({recipientId:target[0]!.id});
    await service.deliver({recipientId:target[0]!.id});
    expect(created).not.toHaveBeenCalled();
    expect(prepare.mock.calls.filter(call=>call[0]===existing.subject)).toEqual([[existing.subject,EXISTING_EMAIL,'ru']]);
    expect(password.mock.calls.filter(call=>call[0]===existing.subject)).toHaveLength(1);
    expect((await pool.query('select id,idp_subject from user_accounts where email=$1',[EXISTING_EMAIL])).rows).toEqual([{id:existing.id,idp_subject:existing.subject}]);
    expect((await pool.query(`select kind,account_id from migration_invitation_event where run_id=$1 order by kind`,[adoptionRunId])).rows).toEqual([
      {kind:'delivered',account_id:existing.id},{kind:'provisioned',account_id:existing.id},
    ]);
    if(local) {
      const after=await(await local.admin('/migration-local/users/'+existing.subject)).json() as {firstName:string;attributes?:Record<string,string[]>};
      expect(after.firstName).toBe('Existing');
      expect(after.attributes).toMatchObject({imbcMigratedInvitation:['true'],locale:['ru']});
      expect(after.attributes?.imbcMigrationProvisioning).toBeUndefined();
    }
  });
  it('native accepted-plan/recipient/evidence mutations fail under app role',async()=>{
    await expect(appPool.query('update migration_invitation_run set login_email=$1 where id=$2',['other@migration.local',runId])).rejects.toMatchObject({code:'42501'});
    await expect(appPool.query('delete from migration_invitation_event')).rejects.toMatchObject({code:'42501'});
    await expect(appPool.query("insert into migration_invitation_recipient(id,run_id,email,kind)values($1,$2,'foreign@migration.local','notice')",[randomUUID(),runId])).rejects.toMatchObject({code:'23514'});
  });
  it.each(['en','ru','kk'] as const)('renders %s contact five-working-days notice without credentials/account creation link',locale=>{
    const m=renderMigrationNotice(locale,'Synthetic <company>','http://imbc.local');expect(m.html).toContain('&lt;company&gt;');expect(m.text).toContain('http://imbc.local/api/auth/login');expect(m.text).not.toContain('action-token');
    expect(m.text).toContain(locale==='en'?'five working days':locale==='ru'?'пяти рабочих дней':'бес жұмыс күні');
  });
  if(provider==='local') {
    it('actual local Keycloak and Mailpit deliver NOT25 without external mail or contacts identities',async()=>{
      const mailpit=assertNativeMailpit(process.env.SURVEY_NOTICE_TEST_MAILPIT_URL,'http');
      const messages=await(await fetch(mailpit+'/api/v1/messages')).json() as {messages:Array<{ID:string;To:Array<{Address:string}>}>};
      const relevant=messages.messages.filter(m=>m.To.some(t=>['company@migration.local','contact@migration.local'].includes(t.Address)));
      expect(relevant).toHaveLength(2);
      const company=relevant.find(m=>m.To.some(t=>t.Address==='company@migration.local'))!;
      const detail=await(await fetch(mailpit+'/api/v1/message/'+company.ID)).json() as {Text:string;HTML:string};
      expect(detail.Text).toContain('Бес жұмыс күні');expect(detail.Text).toContain('3 күн');
      const contact=relevant.find(m=>m.To.some(t=>t.Address==='contact@migration.local'))!;
      const contactMime=await(await fetch(mailpit+'/api/v1/message/'+contact.ID)).json() as {Text:string;HTML:string};
      expect(contactMime.Text).toContain('пяти рабочих дней');expect(contactMime.HTML).toContain('пяти рабочих дней');
      expect(contactMime.Text+contactMime.HTML).not.toContain('action-token');
      const link=detail.Text.match(/http:\/\/[^\s]+action-token[^\s]+/)?.[0];expect(link).toBeTruthy();
      const response=await fetch(link!);const html=await response.text();expect(html).toContain('IMBC');expect(html).toContain('keycloakify');
      const users=await(await local!.admin('/migration-local/users?email=contact%40migration.local&exact=true')).json() as unknown[];expect(users).toHaveLength(0);
    });
    it('adopted company gets the migration copy; after real IdP sign-in its ordinary inactive reset gets the generic copy',async()=>{
      const mailpit=assertNativeMailpit(process.env.SURVEY_NOTICE_TEST_MAILPIT_URL,'http');
      const related=async()=>{
        const messages=await(await fetch(mailpit+'/api/v1/messages')).json() as {messages:Array<{ID:string;To:Array<{Address:string}>}>};
        return messages.messages.filter(m=>m.To.some(t=>t.Address===EXISTING_EMAIL));
      };
      const mime=async(id:string)=>await(await fetch(mailpit+'/api/v1/message/'+id)).json() as {Text:string;HTML:string};
      const messages=await related();expect(messages).toHaveLength(1);
      const initial=await mime(messages[0]!.ID);
      expect(initial.Text).toContain('пяти рабочих дней');expect(initial.HTML).toContain('пяти рабочих дней');
      const link=initial.Text.match(/http:\/\/[^\s]+action-token[^\s]+/)?.[0];
      if(!link)throw new Error('Missing owned initial password action URL');
      await completeMigrationIdpSignIn(local!.base,link,EXISTING_EMAIL);
      expect(await local!.keycloak.hasPasswordCredential(existing.subject)).toBe(true);
      // The actual identity flow above is completed; the BFF inactivity timeline is represented by this row.
      await pool.query("update user_accounts set state='inactive',last_sign_in_at=now()-interval '400 days',credentials_changed_at=now()-interval '400 days',inactive_since=now() where id=$1",[existing.id]);
      const db=drizzle(appPool,{schema,casing:'snake_case'});
      await new JobHandlers(db,undefined!,local!.env,new AuditService(db),local!.keycloak,undefined!,undefined!,appPool,boss).sendInactivityReset({accountId:existing.id});
      const withReset=await related();expect(withReset).toHaveLength(2);
      const reset=await mime(withReset.find(m=>m.ID!==messages[0]!.ID)!.ID);
      expect(reset.Text).toContain('3 дня');
      expect((reset.Text+' '+reset.HTML).includes('пяти рабочих дней')).toBe(false);
      const user=await(await local!.admin('/migration-local/users/'+existing.subject)).json() as {attributes:Record<string,string[]>};
      expect(user.attributes.imbcMigratedInvitation).toEqual(['true']);
    });
    it.each(['en','ru','kk'] as const)('actual %s Keycloak migration template preserves owned URL and 72h expiry',async locale=>{
      const email=locale+'-provider-probe@migration.local',subject=await local!.keycloak.createUser({email,locale,provisioningKey:randomUUID()});
      await local!.keycloak.sendPasswordEmail(subject);
      const mailpit=assertNativeMailpit(process.env.SURVEY_NOTICE_TEST_MAILPIT_URL,'http');
      const messages=await(await fetch(mailpit+'/api/v1/messages')).json() as {messages:Array<{ID:string;To:Array<{Address:string}>}>};
      const message=messages.messages.find(m=>m.To.some(t=>t.Address===email))!;expect(message).toBeTruthy();
      const detail=await(await fetch(mailpit+'/api/v1/message/'+message.ID)).json() as {Text:string;HTML:string};
      expect(detail.Text).toContain(locale==='en'?'five working days':locale==='ru'?'пяти рабочих дней':'Бес жұмыс күні');
      expect(detail.Text).toContain(locale==='en'?'3 days':locale==='ru'?'3 дня':'3 күн');
      const link=detail.Text.match(/http:\/\/[^\s]+action-token[^\s]+/)?.[0];expect(link).toBeTruthy();expect(new URL(link!).origin).toBe(local!.base);
      const key=new URL(link!).searchParams.get('key')!,payload=JSON.parse(Buffer.from(key.split('.')[1]!,'base64url').toString()) as {iat:number;exp:number};expect(payload.exp-payload.iat).toBe(259200);
      const foreign=await local!.keycloak.findMigratedProvisioning(email,randomUUID());expect(foreign).toBeNull();
    });
  }
});
