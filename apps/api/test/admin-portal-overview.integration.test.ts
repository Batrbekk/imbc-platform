import {ActivityAuditService} from '../src/modules/audit/activity-audit.service.js';
import {DB} from '../src/database/database.module.js';
import {OrgChartSampleController} from '../src/modules/files/org-chart-sample.controller.js';
import {OrgChartSampleService} from '../src/modules/files/org-chart-sample.service.js';
import {CatalogService} from '../src/modules/catalog/catalog.service.js';
import {CatalogPullService} from '../src/modules/catalog/catalog-pull.service.js';
import {CatalogDeliveryService} from '../src/modules/catalog/catalog-delivery.service.js';
import {CatalogController} from '../src/modules/catalog/catalog.controller.js';
import {CatalogDeliveryController,CatalogPullController} from '../src/modules/catalog/catalog-delivery.controller.js';
import {AuditService} from '../src/common/audit.service.js';
import {createVerifiedFixtureWorkflow} from './support/verified-fixture.js';
import {seedSubmissionProfile} from './support/profile-submit.js';
import 'reflect-metadata';
import {createHash,randomUUID} from 'node:crypto';
import pg from 'pg';
import {drizzle} from 'drizzle-orm/node-postgres';
import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {z} from 'zod';
import {ROLES,adminOperatorAccessSchema,adminRuntimeSettings,adminOperationsOverviewSchema,adminRegistryPage,catalogDownloadContext,type Role} from '@imbc/contracts';
import {applyAppRoleGrants} from '../src/database/app-role.js';
import * as schema from '../src/database/schema/index.js';
import {AdminPortalOverviewController} from '../src/modules/admin/portal-overview.controller.js';
import {SessionService} from '../src/modules/auth/session.service.js';
import {randomToken} from '../src/modules/auth/crypto.js';
import type {AuthUser} from '../src/modules/auth/auth.types.js';
import {startHttp,type HttpStand} from './support/http.js';
import {openTestPool,resetDatabase,migrateThrough} from './support/database.js';
import {ORGANIZATION_TYPE} from './support/organization-type.js';
describe.skipIf(!process.env.TEST_DATABASE_URL)('ADM-01: actual scoped admin operations overview',()=>{
 let owner:pg.Pool,runtime:pg.Pool,http:HttpStand,installed=false,acceptedUploads=0,pull:CatalogPullService;
 const restricted='adm_ov_'+randomUUID().replaceAll('-','');
 type Who={user:AuthUser;token:string};
 const actors={} as Record<Role,Who>;
 beforeAll(async()=>{
 owner=openTestPool();await resetDatabase(owner);await migrateThrough(owner);
 for(const role of ROLES){
  const orgType=ORGANIZATION_TYPE[role];
  const org=(await owner.query('select id from organizations where type=$1 limit 1',[orgType])).rows[0]??(await owner.query('insert into organizations(type,name) values($1,$2) returning id',[orgType,'Synthetic organization'])).rows[0];
  const email=randomUUID()+'@admin-overview.local',token=randomToken();
  const saved=(await owner.query("insert into user_accounts(organization_id,role,state,email) values($1,$2,'active',$3) returning id",[org.id,role,email])).rows[0];
  await owner.query("insert into sessions(token_hash,user_id,auth_version,idp_session_id,idp_auth_time,mfa_passed,expires_at) select $1,id,auth_version,$3,now(),true,now()+interval '1 hour' from user_accounts where id=$2",[createHash('sha256').update(token).digest('hex'),saved.id,randomUUID()]);
  await owner.query("insert into responsibility_acceptances(user_id,text_version) values($1,'1')",[saved.id]);
  actors[role]={token,user:{id:saved.id,email,organizationId:org.id,organizationType:orgType,role,locale:'en',fullName:null}};
 }
 await owner.query('create role '+restricted+' nologin');installed=true;await applyAppRoleGrants(owner,restricted);
 runtime=new pg.Pool({...owner.options,options:'-c role='+restricted});
 const db=drizzle(runtime,{schema,casing:'snake_case'});
 const audit=new AuditService(db),catalog=new CatalogService(db,{} as never,audit);
 pull=new CatalogPullService(db,audit,catalog,{} as never,{} as never);const delivery=new CatalogDeliveryService(db,audit,catalog,{} as never,{} as never);
 http=await startHttp({controllers:[OrgChartSampleController,AdminPortalOverviewController,CatalogController,CatalogDeliveryController,CatalogPullController],sessions:new SessionService(db,{} as never),
   providers:[{provide:DB,useValue:db},{provide:OrgChartSampleService,useValue:{upload:async()=>{acceptedUploads++;return {ok:true};}}},{provide:CatalogService,useValue:catalog},{provide:CatalogDeliveryService,useValue:delivery},{provide:CatalogPullService,useValue:pull}]});
 },120000);
 afterAll(async()=>{await http?.close();await runtime?.end();if(installed)await owner.query('drop owned by '+restricted+'; drop role '+restricted);await owner?.end();});
 function read(a:Who,context=catalogDownloadContext(a.user)){return fetch(http.base+'/api/v1/admin/portal/overview',{headers:{cookie:'imbc-session='+a.token,'x-imbc-catalog-context':context}});}
 it('archives only the administration record: publication disappears and restoration never grants an unverified company a publication',async()=>{
  const wf=await createVerifiedFixtureWorkflow(owner);
  try{
   const m=await seedSubmissionProfile(owner),draft=await seedSubmissionProfile(owner);
   await wf.verify(m);await wf.green(m);
   const visible=async(id:string)=>(await owner.query('select public.catalog_projection_current($1) as current',[id])).rows[0]?.current;
   expect(await visible(m.profile)).toBe(true);expect(await visible(draft.profile)).toBe(false);
   const r=async(a:Who,path:string,data?:unknown)=>(await fetch(http.base+'/api/v1/admin/portal/manufacturers'+path,{method:data?'PUT':'GET',
    headers:{cookie:'imbc-session='+a.token,'x-imbc-catalog-context':catalogDownloadContext(a.user),origin:'https://imbc.example.kz','content-type':'application/json'},body:data?JSON.stringify(data):undefined}));
   const list=await r(actors.administrator,'?limit=25');expect(list.status).toBe(200);
   const body=adminRegistryPage.parse(await list.json());expect(body.items.find((x:{id:string})=>x.id===m.profile)).toMatchObject({archived:false,version:0,published:true});
   expect(JSON.stringify(body)).not.toContain('verifiedRevisionId');
   const key=randomUUID();
   const {key:bearer,id:keyId}=await pull.issue(actors.administrator.user,actors.operator.user.organizationId,null);
   const bin=(await owner.query('select bin from organizations where id=$1',[m.org])).rows[0].bin;
   async function checkOrdinary(isVisible:boolean){
    const pub=await fetch(http.base+'/api/v1/pull/catalog/'+m.profile,{headers:{authorization:'Bearer '+bearer}});expect(pub.status,'pull detail').toBe(isVisible?200:404);
    const search=await fetch(http.base+'/api/v1/pull/catalog?'+new URLSearchParams({q:bin}),{headers:{authorization:'Bearer '+bearer}});expect(search.status,'pull search').toBe(200);expect(z.object({total:z.number().int()}).parse(await search.json()).total,'pull total').toBe(isVisible?1:0);
    for(const a of [actors.operator,actors.director]){
      const headers={cookie:'imbc-session='+a.token,'x-imbc-catalog-context':catalogDownloadContext(a.user),'content-type':'application/json',origin:'https://imbc.example.kz'};
      const list=await fetch(http.base+'/api/v1/catalog/search?'+new URLSearchParams({q:bin}),{headers});expect(list.status,a.user.role+' catalog').toBe(200);expect(z.object({total:z.number().int()}).parse(await list.json()).total,a.user.role+' list total').toBe(isVisible?1:0);
      const detail=await fetch(http.base+'/api/v1/catalog/companies/'+m.profile,{headers});expect(detail.status,a.user.role+' direct profile').toBe(isVisible?200:404);
      const exportFile=await fetch(http.base+'/api/v1/catalog/exports',{method:'POST',headers,body:JSON.stringify({format:'csv',filters:{q:bin}})});expect(exportFile.status,'export '+a.user.role).toBe(201);
      const bytes=await exportFile.text();if(isVisible)expect(bytes,'csv '+a.user.role).toContain(bin);else expect(bytes,'csv '+a.user.role).not.toContain(bin);
    }
   }
   await checkOrdinary(true);const act=(a:Who,id:string,archive:boolean,version:number,operationKey=randomUUID())=>r(a,'/'+id,{archived:archive,version,operationKey});
   for(const role of ROLES.filter(r=>r!=='administrator'))expect((await act(actors[role],m.profile,true,0)).status).toBe(403);
   expect((await act(actors.administrator,m.profile,true,0,key)).status).toBe(200);
   expect(await visible(m.profile)).toBe(false);await checkOrdinary(false);
   expect((await act(actors.administrator,m.profile,true,0,key)).status).toBe(200);
   expect((await act(actors.administrator,m.profile,false,0)).status).toBe(409);
   expect((await act(actors.administrator,m.profile,false,1)).status).toBe(200);expect(await visible(m.profile)).toBe(true);await checkOrdinary(true);await pull.revoke(actors.administrator.user,actors.operator.user.organizationId,keyId);
   expect((await act(actors.administrator,draft.profile,true,0)).status).toBe(200);
   expect((await act(actors.administrator,draft.profile,false,1)).status).toBe(200);expect(await visible(draft.profile)).toBe(false);
  }finally{await wf.close();}
 });
 it('applies only authenticated administrative limits: concurrent revision conflict, unchanged old uploads, and an existing idle session is rejected',async()=>{
  const who=actors.administrator,settings=(a:Who,data?:unknown)=>fetch(http.base+'/api/v1/admin/portal/settings',{method:data?'PUT':'GET',headers:{cookie:'imbc-session='+a.token,'x-imbc-catalog-context':catalogDownloadContext(a.user),origin:'https://imbc.example.kz','content-type':'application/json'},body:data?JSON.stringify(data):undefined});
  const initial=await settings(who);expect(initial.status).toBe(200);const cfg=adminRuntimeSettings.parse(await initial.json());
  const uploads=(bytes:Uint8Array<ArrayBuffer>,name:string)=>{const body=new FormData();body.append('file',new Blob([bytes]),name);return fetch(http.base+'/api/v1/org-chart-sample',{method:'POST',headers:{cookie:'imbc-session='+who.token,origin:'https://imbc.example.kz'},body});};
  const png=Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aunsAAAAASUVORK5CYII=','base64'));
  const original=await uploads(png,'synthetic.png');expect(original.status).toBe(201);expect(acceptedUploads).toBe(1);
  const next={...cfg,formats:['PDF'],maxFileMb:1,idleMinutes:5};
  for(const role of ROLES.filter(r=>r!=='administrator'))expect((await settings(actors[role],next)).status).toBe(403);
  for(const bad of [{...next,idleMinutes:31},{...next,formats:[]},{...next,maxFileMb:26},{...next,passwordComplexity:false}])expect((await settings(who,bad)).status).toBe(400);
  const pair=await Promise.all([settings(who,next),settings(who,next)]);expect(pair.map(r=>r.status).sort()).toEqual([200,409]);
  expect((await uploads(png,'synthetic.png')).status).toBe(415);expect((await uploads(new Uint8Array(1024*1024+1),'size.pdf')).status).toBe(413);expect(acceptedUploads).toBe(1);
  const inactive={...actors.observer,token:randomToken()};
  const inactiveHash=createHash('sha256').update(inactive.token).digest('hex');
  await owner.query("insert into sessions(token_hash,user_id,auth_version,idp_session_id,idp_auth_time,mfa_passed,expires_at,last_seen_at) select $1,id,auth_version,$3,now(),true,now()+interval '1 hour',now()-interval '6 minutes' from user_accounts where id=$2",[inactiveHash,inactive.user.id,randomUUID()]);
  expect((await read(inactive)).status).toBe(401);
  const latest=adminRuntimeSettings.parse(await(await settings(who)).json());expect(latest.version).toBe(cfg.version+1);
  expect((await settings(who,{...cfg,version:latest.version})).status).toBe(200);expect((await uploads(png,'synthetic.png')).status).toBe(201);
  expect((await owner.query("select count(*)::int as n from audit_entries where action='portal.settings_changed'")).rows[0].n).toBe(2);
 });
 it('ADM-03: reports only the number of live Pull API keys per operator organisation to the administrator',async()=>{
  const admin=actors.administrator,operatorOrg=actors.operator.user.organizationId;
  const access=(a:Who,context=catalogDownloadContext(a.user))=>fetch(http.base+'/api/v1/admin/portal/operator-access',{headers:{cookie:'imbc-session='+a.token,'x-imbc-catalog-context':context}});
  const count=async()=>{const r=await access(admin);expect(r.status).toBe(200);expect(r.headers.get('cache-control')).toContain('no-store');
   const body=adminOperatorAccessSchema.parse(await r.json());expect(JSON.stringify(body)).not.toMatch(/imbc_|keyPrefix|secret/i);return body.items.find(x=>x.id===operatorOrg)?.activeKeys;};
  const operators=(await owner.query("select count(*)::int as n from organizations where type='operator'")).rows[0].n;
  const first=adminOperatorAccessSchema.parse(await(await access(admin)).json());expect(first.items).toHaveLength(operators);
  const before=await count();
  const {id:keyId}=await pull.issue(admin.user,operatorOrg,null);
  expect(await count()).toBe((before??0)+1);
  await pull.revoke(admin.user,operatorOrg,keyId);
  expect(await count()).toBe(before);
  for(const role of ROLES.filter(r=>r!=='administrator'))expect((await access(actors[role])).status,role).toBe(403);
  expect((await access(admin,catalogDownloadContext(actors.director.user))).status).toBe(409);
 });
 it('counts live accounts and organisations; never labels an unobserved integration healthy, or returns audit payloads',async()=>{
  const admin=actors.administrator;
  const secretMarker='Synthetic confined body '+randomUUID();
  const counted=await owner.query("insert into audit_entries(at,user_id,organization_id,action,object_type,outcome,diff,is_account_event) values(now(),$1,$2,'account.blocked','account','ok',$3,true), (now()-interval '27 hour',$1,$2,'account.blocked','account','ok',$3,true) returning id",[admin.user.id,admin.user.organizationId,{privateNote:secretMarker}]);
  const hidden=(await owner.query("insert into audit_entries(action,object_type,outcome,diff) values('protected.internal','profile','denied',$1) returning id",[{confidential:secretMarker}])).rows[0];
  const auditDb=drizzle(runtime,{schema,casing:'snake_case'}),journal=new ActivityAuditService(runtime,new AuditService(auditDb));
  const exact=await journal.list(admin.user,{offset:0,limit:25,event:counted.rows[0]!.id});
  expect(exact.total).toBe(1);expect(exact.items[0]?.id).toBe(counted.rows[0].id);
  const outside=await journal.list(admin.user,{offset:0,limit:25,event:hidden!.id});expect(outside).toEqual({total:0,items:[]});
  const response=await read(admin);expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toContain('no-store');
  const body=adminOperationsOverviewSchema.parse(await response.json());
  const controls=(await owner.query("select (select count(*)::int from user_accounts where state='active') as users,(select count(*)::int from organizations where type in ('operator','observer')) as orgs,(select count(*)::int from audit_entries where at>=now()-interval '24 hours' and at<=now()) as events")).rows[0];
  expect(body.metrics).toMatchObject({activeUsers:controls.users,activeRoles:6,organizations:controls.orgs,events24h:controls.events,activeKeys:0});
  expect(body.integrations).toEqual([{provider:'adata',state:'unobserved',observedAt:null},{provider:'e_ondiris',state:'unobserved',observedAt:null}]);
  expect(body.critical.map((event:{id:string})=>event.id)).toContain(counted.rows[0]!.id);
  // The new overview covers the full journal (AUD-03); the legacy account journal above stays scoped.
  expect(body.critical).toContainEqual(expect.objectContaining({id:hidden!.id,kind:'denied'}));
  // B-20: the initiator is the account's name when the event has no recorded name; an event without a user has none.
  const named=(await owner.query('select full_name from user_accounts where id=$1',[admin.user.id])).rows[0]?.full_name??null;
  expect(body.critical.find((event:{id:string})=>event.id===counted.rows[0]!.id)?.actorLabel).toBe(named||null);
  expect(body.critical.find((event:{id:string})=>event.id===hidden!.id)?.actorLabel).toBeNull();
  expect(JSON.stringify(body)).not.toContain(secretMarker);
  expect(JSON.stringify(body)).not.toContain(admin.user.email);
  for(const role of ROLES.filter(r=>r!=='administrator'))expect((await read(actors[role])).status,role).toBe(403);
  expect((await read(admin,catalogDownloadContext(actors.director.user))).status).toBe(409);
  await owner.query("update user_accounts set state='blocked' where id=$1",[admin.user.id]);
  expect([401,403]).toContain((await read(admin)).status);
 });
});
