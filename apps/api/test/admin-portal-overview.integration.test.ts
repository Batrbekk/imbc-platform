import 'reflect-metadata';
import {createHash,randomUUID} from 'node:crypto';
import pg from 'pg';
import {drizzle} from 'drizzle-orm/node-postgres';
import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {ROLES,catalogDownloadContext,type Role} from '@imbc/contracts';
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
 let owner:pg.Pool,runtime:pg.Pool,http:HttpStand,installed=false;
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
 http=await startHttp({controllers:[AdminPortalOverviewController],sessions:new SessionService(db,{} as never)});
 },120000);
 afterAll(async()=>{await http?.close();await runtime?.end();if(installed)await owner.query('drop owned by '+restricted+'; drop role '+restricted);await owner?.end();});
 function read(a:Who,context=catalogDownloadContext(a.user)){return fetch(http.base+'/api/v1/admin/portal/overview',{headers:{cookie:'imbc-session='+a.token,'x-imbc-catalog-context':context}});}
 it('counts live accounts and organisations; never labels an unobserved integration healthy, or returns audit payloads',async()=>{
  const admin=actors.administrator;
  const secretMarker='Synthetic confined body '+randomUUID();
  const counted=await owner.query("insert into audit_entries(at,user_id,organization_id,action,object_type,outcome,diff,is_account_event) values(now(),$1,$2,'account.blocked','account','ok',$3,true), (now()-interval '27 hour',$1,$2,'account.blocked','account','ok',$3,true) returning id",[admin.user.id,admin.user.organizationId,{privateNote:secretMarker}]);
  const hidden=(await owner.query("insert into audit_entries(action,object_type,outcome,diff) values('protected.internal','profile','denied',$1) returning id",[{confidential:secretMarker}])).rows[0];
  const response=await read(admin);expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toContain('no-store');
  const body=await response.json();
  const controls=(await owner.query("select (select count(*)::int from user_accounts where state='active') as users,(select count(*)::int from organizations where type in ('operator','observer')) as orgs,(select count(*)::int from audit_entries where is_account_event and at>=now()-interval '24 hours' and at<=now()) as events")).rows[0];
  expect(body.metrics).toMatchObject({activeUsers:controls.users,activeRoles:6,organizations:controls.orgs,events24h:controls.events,activeKeys:0});
  expect(body.integrations).toEqual([{provider:'adata',state:'unobserved',observedAt:null},{provider:'e_ondiris',state:'unobserved',observedAt:null}]);
  expect(body.critical.map((event:{id:string})=>event.id)).toContain(counted.rows[0]!.id);
  expect(body.critical.map((event:{id:string})=>event.id)).not.toContain(hidden!.id);
  expect(JSON.stringify(body)).not.toContain(secretMarker);
  expect(JSON.stringify(body)).not.toContain(admin.user.email);
  for(const role of ROLES.filter(r=>r!=='administrator'))expect((await read(actors[role])).status,role).toBe(403);
  expect((await read(admin,catalogDownloadContext(actors.director.user))).status).toBe(409);
  await owner.query("update user_accounts set state='blocked' where id=$1",[admin.user.id]);
  expect([401,403]).toContain((await read(admin)).status);
 });
});
