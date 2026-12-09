import 'reflect-metadata';
import {seedSubmissionProfile} from './support/profile-submit.js';
import {createVerifiedFixtureWorkflow} from './support/verified-fixture.js';
import {CurrentNdaService} from '../src/modules/registration/current-nda.service.js';
import {NdaPublicationService} from '../src/modules/registration/nda-publication.service.js';
import {AuditService} from '../src/common/audit.service.js';
import {preparedTechnicalRequirementsStatement} from '@imbc/contracts';
import {createHash,randomUUID} from 'node:crypto';
import pg from 'pg';
import {drizzle} from 'drizzle-orm/node-postgres';
import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {ROLES,catalogDownloadContext,noticeFeedPage,noticePage,noticeSettings,type Role} from '@imbc/contracts';
import {applyAppRoleGrants} from '../src/database/app-role.js';
import type {Database} from '../src/database/database.module.js';
import * as schema from '../src/database/schema/index.js';
import {PortalNoticesController} from '../src/modules/portal-notices/portal-notices.controller.js';
import {SessionService} from '../src/modules/auth/session.service.js';
import {randomToken} from '../src/modules/auth/crypto.js';
import type {AuthUser} from '../src/modules/auth/auth.types.js';
import {startHttp,type HttpStand} from './support/http.js';
import {openTestPool,resetDatabase,migrateThrough} from './support/database.js';
import {ORGANIZATION_TYPE} from './support/organization-type.js';
describe.skipIf(!process.env.TEST_DATABASE_URL)('personal notifications on native PostgreSQL',()=>{
 let pool:pg.Pool,app:pg.Pool,http:HttpStand,installed=false;
 const restricted='notice_'+randomUUID().replaceAll('-','');
 type Account={user:AuthUser;token:string;sid:string};
 const byRole={} as Record<Role,Account>;let colleague:Account;
 async function account(role:Role,shared?:string):Promise<Account>{
 const organizationType=ORGANIZATION_TYPE[role], organizationId=shared??(await pool.query('select id from organizations where type=$1 limit 1',[organizationType])).rows[0]?.id??(await pool.query('insert into organizations(type,name) values($1,$2) returning id',[organizationType,randomUUID()])).rows[0].id,email=randomUUID()+'@notice.local';
 const id=(await pool.query("insert into user_accounts(organization_id,role,state,email) values($1,$2,'active',$3) returning id",[organizationId,role,email])).rows[0].id,token=randomToken(),sid=randomUUID();
 await pool.query("insert into sessions(token_hash,user_id,auth_version,idp_session_id,idp_auth_time,mfa_passed,expires_at) select $1,id,auth_version,$3,now(),true,now()+interval '1 hour' from user_accounts where id=$2",[createHash('sha256').update(token).digest('hex'),id,sid]);
 await pool.query("insert into responsibility_acceptances(user_id,text_version) values($1,'1')",[id]);
 return {token,sid,user:{id,email,organizationId,organizationType,role,locale:'en',fullName:null}};
 }
 function req(a:Account,path='',method='GET',payload?:unknown,context=catalogDownloadContext(a.user)){return fetch(http.base+'/api/v1/notifications'+path,{method,headers:{cookie:'imbc-session='+a.token,origin:'https://imbc.example.kz','x-imbc-notice-context':context,...(payload?{'content-type':'application/json'}:{})},body:payload?JSON.stringify(payload):undefined})}
 async function list(a:Account){const r=await req(a);expect(r.status).toBe(200);return noticePage.parse(await r.json())}
 async function publish(){const copy=JSON.stringify({kk:'Хабар',ru:'Новость',en:'News'});return (await pool.query("insert into portal_news_item(category,title_i18n,body_i18n,state,published_by,published_at)values('company',$1,$1,'published',$2,now()) returning id",[copy,byRole.administrator.user.id])).rows[0].id as string}
 beforeAll(async()=>{pool=openTestPool('portal-notice');await resetDatabase(pool);await migrateThrough(pool,'0077_portal_personal_notifications');
 for(const role of ROLES)byRole[role]=await account(role);colleague=await account('operator',byRole.operator.user.organizationId);
 await pool.query('create role '+restricted+' nologin');installed=true;await applyAppRoleGrants(pool,restricted);
 app=new pg.Pool({...pool.options,options:'-c role='+restricted});const db=drizzle(app,{schema,casing:'snake_case'}) as Database;
 http=await startHttp({controllers:[PortalNoticesController],sessions:new SessionService(db,{} as never)});},120000);
 afterAll(async()=>{await http?.close();await app?.end();try{if(installed)await pool.query('drop owned by '+restricted+';drop role '+restricted)}finally{await pool?.end()}});
 it('uses published events, role-specific settings, rechecks object visibility, keeps individual read receipts and optional mail separate',async()=>{
 const a=byRole.operator,b=colleague;
 for(const role of ROLES){expect((await list(byRole[role])).unread,role).toBe(0);const r=await req(byRole[role],'/settings');expect(r.status).toBe(200);expect(noticeSettings.parse(await r.json()).items.length).toBeGreaterThan(0)}
 const item=await publish();const first=await list(a);expect(first).toMatchObject({unread:1,total:1,items:[{event:'news',destination:'/news',read:false,emailDelivered:false}]});
 expect((await list(byRole.observer)).unread).toBe(1);expect((await list(byRole.director)).unread).toBe(0);
 expect((await req(b,'/'+first.items[0]!.id+'/read','POST')).status).toBe(404);
 expect((await req(a,'/'+first.items[0]!.id+'/read','POST')).status).toBe(200);expect((await list(a)).unread).toBe(0);expect((await list(b)).unread).toBe(1);
 expect((await req(a,'/settings/publications','PUT',{expectedVersion:0,inApp:false,email:true})).status).toBe(200);
 expect((await req(a,'/settings/publications','PUT',{expectedVersion:0,inApp:true,email:true})).status).toBe(409);
 await publish();expect((await list(a)).total).toBe(1);expect((await list(b)).unread).toBe(2);
 await pool.query("update portal_news_item set state='hidden' where id=$1",[item]);expect((await list(a)).total).toBe(0);expect((await req(a,'/'+first.items[0]!.id+'/read','POST')).status).toBe(404);
 expect((await req(b,'/read-all','POST')).status).toBe(200);expect((await list(b)).unread).toBe(0);
 expect((await req(a,'/settings/inquiries','PUT',{expectedVersion:0,inApp:true,email:false})).status).toBe(200);
 const allowed=async(actor:Account,rule:string)=>(await app.query('select public.portal_notice_email_allowed($1,$2) ok',[actor.user.id,rule])).rows[0].ok;
 expect(await allowed(a,'NOT-08')).toBe(false);expect(await allowed(b,'NOT-08')).toBe(true);expect(await allowed(a,'NOT-02')).toBe(true);
 expect((await req(a,'','GET',undefined,catalogDownloadContext(b.user))).status).toBe(409);
 await expect(app.query('select * from portal_notice')).rejects.toMatchObject({code:'42501'});
 await expect(app.query('select * from portal_notice_preference')).rejects.toMatchObject({code:'42501'});
 await pool.query('delete from sessions where idp_session_id=$1',[b.sid]);expect((await req(b)).status).toBe(401);
 });
 it('sends a new STR only to verified manufacturers with current consent and removes access on withdrawal',async()=>{
   await migrateThrough(pool,'0080_portal_notice_destinations');await applyAppRoleGrants(pool,restricted);
   const maker=await seedSubmissionProfile(pool),draft=await seedSubmissionProfile(pool),wf=await createVerifiedFixtureWorkflow(pool);
   try{await wf.verify(maker)}finally{await wf.close()}
   const audit=new AuditService(drizzle(app,{schema,casing:'snake_case'}) as Database),legal=new NdaPublicationService(app,audit),consent=new CurrentNdaService(app,audit),admin=byRole.administrator.user,ip="192.0.2.101";
   const existing=(await pool.query('select version_number n from nda_version where is_current')).rows[0]?.n??null;
   const doc=await legal.publish(admin,{operationKey:randomUUID(),previousVersionNumber:existing,body:'Synthetic NDA for notices.'},ip);
   for(const u of [maker.actor,draft.actor])await consent.accept(u,{versionNumber:doc.versionNumber,accepted:true},ip);
   const group=(await pool.query("insert into dictionary_entry(dictionary_id,code) select id,$1 from dictionary where code='commodity_group' returning id",['NOTICE_'+randomUUID()])).rows[0].id;
   const product=(await app.query("select public.technical_requirements_admin_product($1,$2,null,'create',$3,'Synthetic valve',null,null,null,null) result",[admin.id,admin.organizationId,group])).rows[0].result.id;
   const oid=(await pool.query("insert into file_object(organization_id,purpose,data_class) values($1,'technical_requirements','f_forecast') returning id",[admin.organizationId])).rows[0].id;
   const version=(await pool.query("insert into file_version(file_object_id,version_number,original_name,byte_size,declared_media_type,detected_media_type,checksum,storage_key,storage_verified_at,uploaded_by) values($1,1,'test.pdf',123,'application/pdf','application/pdf',$2,$3,now(),$4) returning id",[oid,'a'.repeat(64),randomUUID(),admin.id])).rows[0].id;
   const attached=(await app.query("select public.technical_requirements_admin_file($1,$2,$3,'str',null,$4,$5,$6,null) result",[admin.id,admin.organizationId,product,oid,version,preparedTechnicalRequirementsStatement])).rows[0].result.file.id;
   const affected=async()=> (await pool.query("select user_id,public.portal_notice_destination(n) dest from portal_notice n where n.target_id=$1",[attached])).rows;
   expect(await affected()).toEqual([{user_id:maker.actor.id,dest:'/technical-requirements?groupId='+group}]);
   await pool.query('update file_version set storage_verified_at=null where id=$1',[version]);expect(await affected()).toEqual([{user_id:maker.actor.id,dest:null}]);
 });
 it('feed: context of a notice, in-app copy of a sent email, unread mark, filters, search and audit events; the previous reader keeps its events (0094, NFR-06)',async()=>{
   await migrateThrough(pool,'0094_portal_notice_feed');await applyAppRoleGrants(pool,restricted);
   const op=await account('operator'),dir=byRole.director,adm=byRole.administrator;
   const feed=async(a:Account,query='')=>{const r=await req(a,'/feed'+query);expect(r.status,query).toBe(200);return noticeFeedPage.parse(await r.json())};
   await pool.query('update portal_notice set read_at=now()');
   // NOT-17 sent to the operator: the journal row creates the in-app copy with the Email mark.
   const warning=(await pool.query("insert into export_subscription_pause_warning(account_id,cycle_anchor,sent_at) values($1,now(),now()) returning id",[op.user.id])).rows[0].id;
   await pool.query("insert into notification(rule_code,recipient_email,user_account_id,language,dedup_key,related_object_type,related_object_id) values('NOT-17',$1,$2,'ru',$3,'export_subscription_pause_warning',$4)",[op.user.email,op.user.id,'NOT-17\n'+warning+'\n'+op.user.email,warning]);
   const news=await publish();
   const all=await feed(op,'?lang=ru');
   expect(all.unread).toBe(2);
   const pause=all.items.find(i=>i.event==='subscriptionPause')!;
   expect(pause).toMatchObject({category:'exports',read:false,emailDelivered:true,destination:'/catalog/subscriptions?tab=subscriptions'});
   expect(all.items.find(i=>i.event==='news')).toMatchObject({titles:{kk:'Хабар',ru:'Новость',en:'News'},subject:null});
   // The previous release sees only its own thirteen events.
   expect((await list(op)).items.map(i=>i.event)).not.toContain('subscriptionPause');
   expect((await req(op,'/'+pause.id+'/read','PUT',{read:true})).status).toBe(200);
   expect((await feed(op,'?unread=true')).items.map(i=>i.event)).toEqual(['news']);
   expect((await req(op,'/'+pause.id+'/read','PUT',{read:false})).status).toBe(200);
   expect((await feed(op,'?unread=true')).total).toBe(2);
   expect((await req(byRole.observer,'/'+pause.id+'/read','PUT',{read:true})).status).toBe(404);
   expect((await feed(op,'?events=subscriptionPause,exportReady')).items.map(i=>i.id)).toEqual([pause.id]);
   expect((await feed(op,'?q=%D0%BD%D0%BE%D0%B2%D0%BE%D1%81%D1%82%D1%8C&lang=ru')).items.map(i=>i.event)).toEqual(['news']);
   expect((await feed(op,'?q=zzz-none&qEvents=subscriptionPause')).items.map(i=>i.event)).toEqual(['subscriptionPause']);
   expect((await feed(op,'?q=%25')).total).toBe(0);
   expect((await feed(op,'?sort=oldest')).items.map(i=>i.event)).toEqual((await feed(op)).items.map(i=>i.event).reverse());
   expect((await feed(op,'?from=2000-01-01&to=2000-01-02')).total).toBe(0);
   expect((await req(op,'/feed?events=unknown')).status).toBe(400);
   // A blocked account: administrators see who, the director gets a critical audit event; the actor gets none.
   await pool.query("update user_accounts set full_name='Синтетический Пользователь' where id=$1",[byRole.observer.user.id]);
   await pool.query("insert into audit_entries(user_id,organization_id,action,object_type,object_id) values($1,$2,'account.blocked','account',$3)",[adm.user.id,adm.user.organizationId,byRole.observer.user.id]);
   expect((await feed(dir)).items[0]).toMatchObject({event:'critical',kind:'account.blocked',subject:'Синтетический Пользователь',destination:'/admin/audit'});
   await pool.query("insert into audit_entries(user_id,organization_id,action,object_type,object_id) values($1,$2,'pull_api.issued','api_access',null)",[dir.user.id,dir.user.organizationId]);
   expect((await feed(adm)).items[0]).toMatchObject({event:'account',kind:'pull_api.issued',destination:'/admin/system'});
   expect((await feed(adm)).items.some(i=>i.kind==='account.blocked')).toBe(false);
   await expect(app.query("select public.portal_notice_context(n,'ru') from portal_notice n limit 1")).rejects.toMatchObject({code:'42501'});
   void news;
 });
 it('adds the standard kind to existing publication notices on upgrade',async()=>{
   await migrateThrough(pool);
   const publication=(await pool.query(`select public.portal_notice_context(n,'en') context from portal_notice n
     where n.event='standard' order by created_at desc limit 1`)).rows[0];
   const critical=(await pool.query(`select portal_notice_destination(n) destination,substring(n.dedup_key from 10) id from portal_notice n where role='director' and event='critical' limit 1`)).rows[0];
   expect(critical?.destination).toBe('/admin/audit#audit='+critical.id);
   expect(publication?.context).toEqual({subject:'Synthetic valve',kind:'str'});
 });
 it('defaults news to off independently of operator surveys and keeps the explicit choice',async()=>{
   await migrateThrough(pool); await applyAppRoleGrants(pool,restricted);
   const a=await account('operator'), q=(key:string,event:string)=>pool.query("select public.portal_notice_emit($1,'publications',$2,$3,null)",[a.user.id,event,key]);
   const total=async()=>(await pool.query("select event from portal_notice where user_id=$1 order by dedup_key",[a.user.id])).rows.map(x=>x.event);
   await q('first-news','news');await q('survey','surveyed');expect(await total()).toEqual(['surveyed']);
   const read=(await req(a,'/settings')).status; // exercise the authenticated settings endpoint
   expect(read).toBe(200);
   const change=async(on:boolean,v:number)=>(await req(a,'/settings/news','PUT',{inApp:on,email:true,expectedVersion:v})).status;
   expect(await change(true,0)).toBe(200);await q('second-news','news');
   expect(await total()).toEqual(['news','surveyed']);
   expect(await change(false,1)).toBe(200);await q('third-news','news');expect(await total()).toEqual(['news','surveyed']);
 });

});
