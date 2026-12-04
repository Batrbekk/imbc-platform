import { randomUUID } from 'node:crypto';
import { seedSubmissionProfile } from './support/profile-submit.js';
import { createVerifiedFixtureWorkflow } from './support/verified-fixture.js';
import { nativeContext } from './support/native-cohort.js';
import 'reflect-metadata';
import { ROLES,lpsObserverProjectOverviewSchema,lpsObserverProjectSchema,lpsManufacturerLookupResponseSchema,LPS_OPERATOR_SORT_COLUMNS,lpsOperatorListSchema,lpsOperatorDashboardSchema,lpsOperatorEntrySchema,lpsOperatorProjectSchema,lpsOperatorEvidencePageSchema,lpsProjectListSchema,lpsProjectOverviewSchema,lpsListSchema,lpsEntryReadSchema,lpsCompanyReadSchema,type Role,type LpsEntryRead } from '@imbc/contracts';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { afterAll,afterEach,beforeAll,beforeEach,describe,expect,it } from 'vitest';
import { ActivityAuditController, LpsAuditController } from '../src/modules/audit/activity-audit.controller.js';
import { ActivityAuditService } from '../src/modules/audit/activity-audit.service.js';
import { AuditService } from '../src/common/audit.service.js';
import * as schema from '../src/database/schema/index.js';
import { LpsService } from '../src/modules/lps/lps.service.js';
import { LpsController } from '../src/modules/lps/lps.controller.js';
import { LpsOperatorService } from '../src/modules/lps/lps-operator.service.js';
import {LpsObserverProjectsController,LpsDirectorProjectsController,LpsAdministratorProjectsController,LpsExpertProjectsController} from '../src/modules/lps/lps-role-projects.controller.js';
import {LpsObserverProjectsService} from '../src/modules/lps/lps-observer-projects.service.js';
import { LpsOperatorController } from '../src/modules/lps/lps-operator.controller.js';
import { migrateThrough,openTestPool,resetDatabase } from './support/database.js';
import { waitForExclusiveReset } from './support/native-peer-drain.js';
import { startHttp,type HttpStand } from './support/http.js';
import { archiveLpsFixtureRows } from './support/lps-fixture.js';
import { ORGANIZATION_TYPE } from './support/organization-type.js';
const root='/api/v1/lps/operator';
describe.skipIf(!process.env.TEST_DATABASE_URL)('LPS-09 exact seven fields actual PostgreSQL/HTTP',()=>{
  let pool:pg.Pool,op:HttpStand,staff:HttpStand,roleProjects:HttpStand,service:LpsOperatorService;
  let org:string,imbc:string,accounts:Record<Role,string>,refs:Record<string,string>,first:LpsEntryRead,second:LpsEntryRead,unknown:LpsEntryRead;
  beforeAll(async()=>{
    const url=new URL(process.env.TEST_DATABASE_URL!);if(url.hostname!=='127.0.0.1'||url.port!==String(nativeContext().port)||url.pathname!=='/imbc_auth_test')throw new Error('Verified disposable native database required');
    pool=openTestPool();await waitForExclusiveReset(pool);
    await resetDatabase(pool);await migrateThrough(pool);
    const db=drizzle(pool,{schema,casing:'snake_case'});imbc=(await pool.query("select id from organizations where type='imbc' limit 1")).rows[0].id;
    org=(await pool.query("insert into organizations(type,name) values('operator','Operator LPS fixture') returning id")).rows[0].id;
    accounts={} as Record<Role,string>;
    for(const role of ROLES){const type=ORGANIZATION_TYPE[role];let scope=type==='imbc'?imbc:role==='operator'?org:(await pool.query("insert into organizations(type,name,bin) values($1,$2,$3) returning id",[type,`Fixture ${role}`,type==='manufacturer'?'261100000042':null])).rows[0].id;
      accounts[role]=(await pool.query("insert into user_accounts(organization_id,role,state,email) values($1,$2,'active',$3) returning id",[scope,role,`lps7-${role}@fixture.local`])).rows[0].id;
    }
    refs={};const reference=async(dictionary:string,code:string,parent?:string)=>{
      const dict=(await pool.query('select id from dictionary where code=$1',[dictionary])).rows[0]?.id??(await pool.query('insert into dictionary(code,name) values($1,$2) returning id',[dictionary,`Fixture ${dictionary}`])).rows[0].id;
      const id=(await pool.query('select id from dictionary_entry where dictionary_id=$1 and code=$2',[dict,code])).rows[0]?.id??(await pool.query('insert into dictionary_entry(dictionary_id,code,parent_entry_id) values($1,$2,$3) returning id',[dict,code,parent??null])).rows[0].id;
      refs[code]=id;const order=({planning:0,localized:2,on_hold:3,A:0,B:1,R1:50,R2:10} as Record<string,number>)[code];if(order!==undefined)await pool.query('update dictionary_entry set sort_order=$2 where id=$1',[id,order]);for(const language of ['en','ru','kk'])await pool.query('insert into dictionary_entry_translation(dictionary_entry_id,language,name) values($1,$2,$3) on conflict do nothing',[id,language,`${language} ${code}`]);
    };
    for(const code of ['LC','LPS'])await reference('programme',code);for(const code of ['planning','localized','on_hold'])await reference('lps_status',code);
    for(const code of ['A','B'])await reference('commodity_group',code);for(const [code,parent] of [['A1','A'],['A2','A'],['B1','B']])await reference('commodity_type',code!,refs[parent!]);
    for(const code of ['R1','R2'])await reference('region',code);await reference('country','KZ');
    const audit=new AuditService(db);service=new LpsOperatorService(pool,audit);
    op=await startHttp({controllers:[LpsOperatorController,LpsController],providers:[{provide:LpsOperatorService,useValue:service},{provide:LpsService,useValue:new LpsService(pool,audit)}],organizationId:org,accountIds:accounts});
    const actors=Object.fromEntries((await pool.query('select u.id,u.email,u.role,u.organization_id "organizationId",o.type "organizationType",u.locale,null as "fullName" from user_accounts u join organizations o on o.id=u.organization_id where u.id=any($1::uuid[])',[Object.values(accounts)])).rows.map(a=>[a.role,a]));
    roleProjects=await startHttp({controllers:[LpsController,LpsOperatorController,LpsObserverProjectsController,LpsDirectorProjectsController,LpsAdministratorProjectsController,LpsExpertProjectsController],providers:[{provide:LpsObserverProjectsService,useValue:new LpsObserverProjectsService(pool,audit)},{provide:LpsOperatorService,useValue:service},{provide:LpsService,useValue:new LpsService(pool,audit)}],actors});
    staff=await startHttp({controllers:[LpsController,ActivityAuditController,LpsAuditController],providers:[{provide:ActivityAuditService,useValue:new ActivityAuditService(pool,audit)},{provide:LpsService,useValue:new LpsService(pool,audit)}],organizationId:imbc,accountIds:accounts});
  },60000);
  beforeEach(async()=>{
    await archiveLpsFixtureRows(pool,accounts.expert,Object.values(accounts));
    const company=lpsCompanyReadSchema.parse(await body(await staff.send('POST','/api/v1/lps/companies','expert',{name:'Same display company',countryIds:[refs.KZ]})));
    const other=lpsCompanyReadSchema.parse(await body(await staff.send('POST','/api/v1/lps/companies','expert',{name:'Same display company'})));
    first=await create({companyId:company.id,scopeDescription:'Fixture pump',statusId:refs.planning,plannedLaunch:'Q4 2027 / Q1 2028',lastUpdatedOn:'2026-11-01',commodityTypeIds:[refs.A1,refs.A2,refs.B1],locations:[{city:'HIDDEN_CITY_ONE',regionId:refs.R2},{city:'HIDDEN_CITY_TWO',regionId:refs.R1},{city:'HIDDEN_CITY_NULL',regionId:null}],comment:'HIDDEN_COMMENT',investmentUsd:'9007199254740993.0012',newJobs:700,contacts:[{fullName:'HIDDEN_PERSON',roleTitle:'HIDDEN_TITLE',emails:['hidden@fixture.local'],phones:['+77010000001']}]});
    second=await create({companyId:company.id,scopeDescription:'Fixture service',statusId:refs.localized,plannedLaunch:'2026',lastUpdatedOn:'2026-11-02',commodityTypeIds:[refs.A1],locations:[{city:'HIDDEN_CITY_THREE',regionId:refs.R1}]});
    unknown=await create({companyId:other.id,scopeDescription:'Fixture unknown',statusId:refs.on_hold,plannedLaunch:'TBD',locations:[{city:'HIDDEN_CITY_ONLY',regionId:null}]});
  });
  afterEach(async()=>{await pool.query("update policy_rule set effect='allow' where role='operator' and action in('lps.read','lps.dashboard')");await pool.query("update user_accounts set role='operator',state='active',organization_id=$2 where id=$1",[accounts.operator,org]);await pool.query("update organizations set type='operator' where id=$1",[org]);});
  afterAll(async()=>{await op?.close();await staff?.close();await roleProjects?.close();await pool?.end();});
  const body=async(response:Response)=>{
    const result=await response.json();
    const problem=result as {code?:string;errors?:{path:string;message:string}[]}|null;
    const fields=Array.isArray(problem?.errors)?problem.errors.map(({path,message})=>path||(/^Unrecognized keys?:/.test(message)?message:'<root>')).join(','):'';
    expect(response.status,`LPS request failed: ${problem?.code??''} ${fields}`).toBeLessThan(300);
    return result;
  };
  const create=async(input:unknown)=>lpsEntryReadSchema.parse(await body(await staff.send('POST','/api/v1/lps/entries','expert',input)));
  const list=async(query='')=>lpsOperatorListSchema.parse(await body(await op.get(`${root}/entries?${query}`,'operator')));
  const dashboard=async(query='')=>lpsOperatorDashboardSchema.parse(await body(await op.get(`${root}/dashboard?${query}`,'operator')));
  const write=(row:LpsEntryRead)=>({companyId:row.company.id,sourceTypeId:row.sourceType.id,scopeDescription:row.scopeDescription,statusId:row.status.id,plannedLaunch:row.plannedLaunch,lastUpdatedOn:row.lastUpdatedOn,commodityTypeIds:row.commodityTypes.map(item=>item.id),locations:row.locations.map(item=>({id:item.id,city:item.city,regionId:item.region?.id??null})),contacts:row.contacts,investmentUsd:row.investmentUsd,newJobs:row.newJobs,comment:row.comment});
  it.each(ROLES)('%s HTTP reads only its actual role projection',async role=>{
    for(const path of ['/entries',`/entries/${first.id}`,'/dashboard'])expect((await op.get(root+path,role)).status).toBe(role==='operator'?200:403);
    expect((await op.send('POST',root+'/entries',role,{})).status).toBe(404);
    if(role==='operator')for(const path of ['/entries',`/entries/${first.id}`,'/companies',`/companies/${first.company.id}`,'/dashboard'])expect((await op.get('/api/v1/lps'+path,role)).status).toBe(403);
  });
  it('gives observer only the separately scoped open fields, rejects hidden filters, staff routes, and private files; director gets the project grid without an operator privilege',async()=>{
    const og='/api/v1/lps/observer/projects',dg='/api/v1/lps/director/projects',ag='/api/v1/lps/administrator/projects',eg='/api/v1/lps/expert/projects';
    for(const role of ROLES){
      for(const suffix of ['', '/overview','/'+first.id]){
        expect((await roleProjects.get(og+suffix,role)).status,role+suffix).toBe(role==='observer'?200:403);
        expect((await roleProjects.get(dg+suffix,role)).status,role+suffix).toBe(role==='director'?200:403);
        // ADM-03 (prototype «Каталог → Локализация»): only the IMBC administrator reads the same staff grid here.
        expect((await roleProjects.get(ag+suffix,role)).status,'administrator route '+role+suffix).toBe(role==='administrator'?200:403);
        // SME «Проекты по локализации»: the expert reads the same project register under its own route.
        expect((await roleProjects.get(eg+suffix,role)).status,role+suffix).toBe(role==='expert'?200:403);
      }
    }
    const adminRow=await (await roleProjects.get(ag+'/'+first.id,'administrator')).json() as object;
    const directorRow=await (await roleProjects.get(dg+'/'+first.id,'director')).json() as object;
    expect(Object.keys(adminRow).sort()).toEqual(Object.keys(directorRow).sort());
    expect(await (await roleProjects.get(eg+'/'+first.id,'expert')).json()).toEqual(await (await roleProjects.get(dg+'/'+first.id,'director')).json());
    for(const path of ['/api/v1/lps/entries/'+first.id,'/api/v1/lps/entries','/api/v1/lps/dashboard',root+'/projects',root+'/projects/'+first.id])
      expect((await roleProjects.get(path,'observer')).status).toBe(403);
    // The overview's portfolio totals follow the records' figures (owner decision 03.12.2026); the rest of the open answer does not.
    const open=(path:string,text:string)=>path.endsWith('/overview')?JSON.stringify({...JSON.parse(text),portfolio:undefined}):text;
    const before=async()=>Promise.all([og,og+'/overview',og+'/'+first.id,og+'?sort=regions',og+'?sort=commodityTypes'].map(async path=>open(path,await (await roleProjects.get(path,'observer')).text())));
    const [page,,detail]=await before();
    const row=JSON.parse(detail!);expect(Object.keys(row).sort()).toEqual(['id','companyName','scopeDescription','status','regions','commodityTypes','potential','plannedLaunch','manufacturerProfileId'].sort());
    expect(row.companyName).toBe(first.company.name);expect(row.manufacturerProfileId).toBeNull();expect(JSON.parse(page!).total).toBe(3);
    for(const query of ['sort=lastUpdatedOn','companyId='+first.company.id,'lastUpdatedFrom=2000-01-01','commodityGroupIds='+refs.A,'sort=investmentUsd'])
      expect((await roleProjects.get(og+'?'+query,'observer')).status).toBe(400);
    for(const phrase of ['HIDDEN_CITY_ONLY','HIDDEN_COMMENT','hidden@fixture.local'])expect((await (await roleProjects.get(og+'?q='+phrase,'observer')).json()) as unknown).toMatchObject({total:0});
    const beforeEdits=await before();
    expect((await staff.send('PUT','/api/v1/lps/entries/'+first.id,'director',{...write(first),lastUpdatedOn:'2050-04-03',investmentUsd:'987654321',newJobs:123,comment:'INTERNAL',contacts:[]})).status).toBe(200);
    expect(await before()).toEqual(beforeEdits);
    const dir=await (await roleProjects.get(dg+'/'+first.id,'director')).json();expect(dir).toMatchObject({lastUpdatedOn:'2050-04-03'});expect(dir).not.toHaveProperty('contacts');
    expect((await roleProjects.send('POST',og,'observer',{})).status).toBe(404);
  },60000);
  it('reveals the manufacturer link only while the independently linked profile is published and the observer still has catalogue access',async()=>{
    const graph=await seedSubmissionProfile(pool),flow=await createVerifiedFixtureWorkflow(pool);
    const read=async()=>(await (await roleProjects.get('/api/v1/lps/observer/projects/'+first.id,'observer')).json()) as {manufacturerProfileId:string|null};
    try{
      expect((await staff.send('PUT','/api/v1/lps/entries/'+first.id,'expert',{...write(first),manufacturerProfileId:graph.profile})).status).toBe(200);
      expect((await read()).manufacturerProfileId).toBeNull();
      await flow.verify(graph);await flow.green(graph);expect((await read()).manufacturerProfileId).toBe(graph.profile);
      await pool.query("update policy_rule set effect='deny' where role='observer' and action='catalog.search'");
      expect((await read()).manufacturerProfileId).toBeNull();
      expect((await roleProjects.get('/api/v1/lps/observer/projects/'+first.id,'observer')).status).toBe(200);
    }finally{await pool.query("update policy_rule set effect='allow' where role='observer' and action='catalog.search'");await flow.close();}
  },60000);
  it('projects exactly seven values, full allowed texts, and unique companies by entity',async()=>{
    const value=await list(),read=lpsOperatorEntrySchema.parse(await body(await op.get(`${root}/entries/${first.id}`,'operator'))),stats=await dashboard();
    expect(value.total).toBe(3);expect(stats.totalCompanies).toBe(2);expect(stats.totalEntries).toBe(3);expect(value.items.filter(item=>item.company.id===first.company.id)).toHaveLength(2);
    expect(Object.keys(read).sort()).toEqual(['id','company','scopeDescription','status','commodityGroups','regions','plannedLaunch','lastUpdatedOn'].sort());
    expect(read.commodityGroups.map(item=>item.code)).toEqual(['A','B']);expect(read.regions.map(item=>item.code)).toEqual(['R2','R1']);expect(read.plannedLaunch).toBe('Q4 2027 / Q1 2028');
    const serialized=JSON.stringify({value,read,stats});expect(serialized).not.toMatch(/HIDDEN_|hidden@|investmentUsd|newJobs|sourceType|country|createdAt|updatedAt|rowNumber|commodityTypes|sortOrder|retiredAt/);
    expect((await op.get(root+'/entries','operator')).headers.get('cache-control')).toContain('no-store');
  });
  it('hidden-only edits leave list/detail/dashboard/order/ETag byte-identical',async()=>{
    const requests=[`${root}/entries`,`${root}/entries?sort=regions`,`${root}/entries?sort=commodityGroups&direction=desc`,`${root}/dashboard`,`${root}/entries/${first.id}`];
    const capture=async()=>Promise.all(requests.map(async path=>{const response=await op.get(path,'operator');return {status:response.status,text:await response.text(),etag:response.headers.get('etag')};}));
    const before=await capture();
    await body(await staff.send('PUT',`/api/v1/lps/entries/${first.id}`,'director',{...write(first),sourceTypeId:refs.LC,comment:'NEW_HIDDEN_COMMENT',investmentUsd:'0.0000',newJobs:0,commodityTypeIds:[refs.A2,refs.B1],locations:[{id:first.locations[2]!.id,city:'DIFFERENT_HIDDEN_NULL',regionId:null},{id:first.locations[0]!.id,city:'DIFFERENT_HIDDEN_CITY',regionId:refs.R2},{id:first.locations[1]!.id,city:'OTHER_HIDDEN_CITY',regionId:refs.R1}],contacts:[{fullName:'OTHER_HIDDEN_PERSON',roleTitle:null,emails:['other@fixture.local'],phones:[]}]}));
    await body(await staff.send('PUT',`/api/v1/lps/companies/${first.company.id}`,'administrator',{name:first.company.name,countryIds:[]}));
    expect(await capture()).toEqual(before);
    for(const q of ['NEW_HIDDEN_COMMENT','OTHER_HIDDEN_PERSON','OTHER_HIDDEN_CITY','other@fixture.local','9007199254740993'])expect((await list('q='+encodeURIComponent(q))).total).toBe(0);
  });
  it('Unknown means no known regions/groups; city-only facts never add Unknown to a known entry',async()=>{
    const stats=await dashboard();expect(stats.regions.find(item=>item.reference===null)?.count).toBe(1);expect(stats.commodityGroups.find(item=>item.reference===null)?.count).toBe(1);
    expect((await list('regionIds=unknown')).items.map(item=>item.id)).toEqual([unknown.id]);
    expect((await list(`regionIds=${refs.R1}&regionIds=unknown`)).total).toBe(3);
    expect(stats.regions.find(item=>item.reference?.id===refs.R1)?.count).toBe(2);expect(stats.commodityGroups.find(item=>item.reference?.id===refs.A)?.count).toBe(2);
  });
  it('AND dimensions/OR alternatives share exact filtered IDs and dashboard totals',async()=>{
    const filters=[`statusIds=${refs.planning}&statusIds=${refs.localized}`,`commodityGroupIds=${refs.A}&regionIds=${refs.R1}`,`commodityGroupIds=${refs.B}&regionIds=${refs.R1}`,`regionIds=unknown&commodityGroupIds=unknown`,`lastUpdatedFrom=2026-11-02&lastUpdatedTo=2026-11-02`];
    for(const query of filters){const rows=await list(query),stats=await dashboard(query);expect(stats.totalEntries).toBe(rows.total);expect(stats.statuses.reduce((sum,b)=>sum+b.count,0)).toBe(rows.total);expect(stats.totalCompanies).toBe(new Set(rows.items.map(item=>item.company.id)).size);}
    expect((await list(filters[2])).items.map(item=>item.id)).toEqual([first.id]);
    expect((await list(filters[4])).items.map(item=>item.id)).toEqual([second.id]);
  });
  it.each(LPS_OPERATOR_SORT_COLUMNS)('stable %s paging contains one entry once in both directions',async sort=>{
    for(const direction of ['asc','desc']){const all=await list(`sort=${sort}&direction=${direction}`),page=await list(`sort=${sort}&direction=${direction}&limit=1&offset=1`);expect(new Set(all.items.map(item=>item.id)).size).toBe(3);expect(page.items[0]!.id).toBe(all.items[1]!.id);expect(page.total).toBe(3);}
  });
  it.each(['sourceTypeIds','countryIds','commodityTypeIds','cities','comment','investmentUsd','contactNames','createdAt','rowNumber'])('copied hidden %s query and sort returns400',async key=>{
    for(const path of ['entries','dashboard'])expect((await op.get(`${root}/${path}?${key}=${refs.KZ}`,'operator')).status).toBe(400);
    expect((await op.get(`${root}/entries?sort=${key}`,'operator')).status).toBe(400);
  });
  it('wrong dictionary IDs, malformed UUIDs, reversed dates and out-of-range pages fail closed',async()=>{
    for(const query of [`regionIds=${refs.KZ}`,`commodityGroupIds=${refs.A1}`,'statusIds=no','lastUpdatedFrom=2026-11-20&lastUpdatedTo=2026-11-01','limit=201','offset=-1'])expect((await op.get(root+'/entries?'+query,'operator')).status).toBe(400);
    expect((await op.get(`${root}/entries/00000000-0000-4000-8000-000000000099`,'operator')).status).toBe(404);
  });
  it('filters and counts authorized project rows without widening the historical seven-field API',async()=>{
    const updated=lpsEntryReadSchema.parse(await body(await staff.send('PUT',`/api/v1/lps/entries/${first.id}`,'expert',{...write(first),potential:'high'})));
    expect(updated.potential).toBe('high');
    const projects=async(query='')=>lpsProjectListSchema.parse(await body(await op.get(`${root}/projects?${query}`,'operator')));
    const filtered=await projects(`potentials=high&commodityTypeIds=${refs.A2}&statusIds=${refs.planning}`);
    expect(filtered.total).toBe(1);
    expect(filtered.items[0]).toMatchObject({
      id:first.id,potential:'high',manufacturerProfileId:null,commodityTypes:expect.arrayContaining([expect.objectContaining({code:'A2'})]),
    });
    expect(JSON.stringify(filtered)).not.toMatch(/HIDDEN_|investmentUsd|newJobs|hidden@fixture\.local/);
    expect((await projects('potentials=medium')).items).toEqual([]);
    expect((await projects('commodityTypeIds=unknown')).items.map(row=>row.id)).toEqual([unknown.id]);
    expect((await op.get(`${root}/projects?commodityTypeIds=${refs.A}`,'operator')).status).toBe(400);
    const overview=lpsProjectOverviewSchema.parse(await body(await op.get(`${root}/projects/overview?commodityTypeIds=${refs.A1}&statusIds=${refs.planning}&potentials=high`,'operator')));
    expect(overview.totalEntries).toBe(2);
    expect(overview.potentialByStatus).toEqual(expect.arrayContaining([
      {statusId:refs.planning,potential:'high',count:1},{statusId:refs.localized,potential:null,count:1},
    ]));
    const detail=lpsOperatorProjectSchema.parse(await body(await op.get(`${root}/projects/${first.id}`,'operator')));
    expect(detail.potential).toBe('high');
    // Owner decision 30.11.2026 (delta v1.4, instead of LPS-09): the operator's project card carries every field of the record.
    expect(detail.details).toMatchObject({
      comment:'HIDDEN_COMMENT',investmentUsd:'9007199254740993.0012',newJobs:700,sourceType:{id:first.sourceType.id},
      countries:[expect.objectContaining({code:'KZ'})],
      locations:expect.arrayContaining([{city:'HIDDEN_CITY_ONE',region:expect.objectContaining({code:'R2'})},{city:'HIDDEN_CITY_NULL',region:null}]),
      contacts:[{fullName:'HIDDEN_PERSON',roleTitle:'HIDDEN_TITLE',emails:['hidden@fixture.local'],phones:['+77010000001']}],
    });
    expect(JSON.stringify(detail)).not.toMatch(/createdBy|updatedBy|createdAt|updatedAt|sortOrder|retiredAt/);
    expect(JSON.stringify(detail)).not.toContain(accounts.expert);
    // The observer's open projection and the IMBC staff grids keep their own shapes.
    const observerDetail=await body(await roleProjects.get('/api/v1/lps/observer/projects/'+first.id,'observer'));
    expect(JSON.stringify(observerDetail)).not.toMatch(/HIDDEN_|hidden@fixture\.local|details/);
    expect(await body(await roleProjects.get('/api/v1/lps/director/projects/'+first.id,'director'))).not.toHaveProperty('details');
    expect(await list()).not.toMatchObject({items:expect.arrayContaining([expect.objectContaining({potential:'high'})])});
    expect((await op.get(`${root}/entries?potentials=high`,'operator')).status).toBe(400);
    expect((await op.get(`${root}/projects`,'observer')).status).toBe(403);
    expect((await op.get(`${root}/projects/overview`,'expert')).status).toBe(403);
    await body(await staff.send('PUT',`/api/v1/lps/entries/${first.id}`,'expert',write(first)));
    expect((await projects('potentials=high')).total).toBe(1);
    await body(await staff.send('PUT',`/api/v1/lps/entries/${first.id}`,'expert',{...write(first),potential:null}));
    expect((await projects('potentials=high')).total).toBe(0);
  });
  it('portfolio tiles: staff readers, the operator and the observer get investment and new-job sums of the filtered selection; the observer still gets no per-project figure',async()=>{
    await body(await staff.send('PUT',`/api/v1/lps/entries/${second.id}`,'expert',{...write(second),investmentUsd:'7.5',newJobs:3}));
    const overview=async(role:'director'|'expert'|'administrator'|'operator',query='')=>lpsProjectOverviewSchema.parse(await body(await roleProjects.get(`/api/v1/lps/${role}/projects/overview?${query}`,role)));
    const observerOverview=async(query='')=>lpsObserverProjectOverviewSchema.parse(await body(await roleProjects.get(`/api/v1/lps/observer/projects/overview?${query}`,'observer')));
    // Owner decisions: the operator reads the financial fields (30.11.2026); the observer gets only the totals (03.12.2026).
    const expected:[string,{investmentUsd:string|null;newJobs:number|null}][]=[
      // Exact PostgreSQL numeric: the sum exceeds the float range without rounding.
      ['',{investmentUsd:'9007199254741000.5012',newJobs:703}],
      [`statusIds=${refs.localized}`,{investmentUsd:'7.5',newJobs:3}],
      ['q=Fixture%20pump',{investmentUsd:'9007199254740993.0012',newJobs:700}],
      // No project of the selection has a value: the tile shows «—», not 0.
      [`statusIds=${refs.on_hold}`,{investmentUsd:null,newJobs:null}],
    ];
    for(const [query,portfolio] of expected){
      for(const role of ['director','expert','administrator','operator'] as const)expect((await overview(role,query)).portfolio,role+query).toEqual(portfolio);
      expect((await observerOverview(query)).portfolio,'observer '+query).toEqual(portfolio);
    }
    // The open projection of a project and its list stay without financial fields, contacts or comment.
    for(const path of ['/api/v1/lps/observer/projects','/api/v1/lps/observer/projects?q=Fixture%20pump','/api/v1/lps/observer/projects/'+first.id,'/api/v1/lps/observer/projects/'+second.id]){
      const text=await (await roleProjects.get(path,'observer')).text();
      expect(text,path).not.toMatch(/portfolio|investment|newJobs|contacts|comment|9007199254740993|"7\.5"/);
    }
    const detail=lpsObserverProjectSchema.parse(await body(await roleProjects.get('/api/v1/lps/observer/projects/'+second.id,'observer')));
    expect(Object.keys(detail).sort()).toEqual(['id','companyName','scopeDescription','status','regions','commodityTypes','potential','plannedLaunch','manufacturerProfileId'].sort());
    // The overview of the observer has exactly the open keys plus the two totals.
    expect(Object.keys(await body(await roleProjects.get('/api/v1/lps/observer/projects/overview','observer')) as object).sort())
      .toEqual(['totalEntries','statuses','regions','commodityTypes','potentialByStatus','portfolio'].sort());
  });
  // IMBC remark 03.12.2026 (ADM-03, LPS-03): «Localization» is the administrator's own menu item over the same register as
  // the SME and the general director. It uses the existing lps.read / lps.edit rows; no policy action was added.
  it('administrator reads, creates, edits and deletes projects from its own grid; other roles keep their rights',async()=>{
    const ag='/api/v1/lps/administrator/projects',input={companyId:first.company.id,scopeDescription:'Administrator project',statusId:refs.planning,plannedLaunch:'2028',commodityTypeIds:[refs.A1],locations:[{city:'Admin city',regionId:refs.R1}]};
    const ids=async()=>lpsProjectListSchema.parse(await body(await roleProjects.get(ag,'administrator'))).items.map(item=>item.id);
    const created=lpsEntryReadSchema.parse(await body(await staff.send('POST','/api/v1/lps/entries','administrator',input)));
    expect(await ids()).toContain(created.id);
    await body(await staff.send('PUT','/api/v1/lps/entries/'+created.id,'administrator',{...write(created),scopeDescription:'Administrator project, revised'}));
    expect(await body(await roleProjects.get(ag+'/'+created.id,'administrator'))).toMatchObject({id:created.id,scopeDescription:'Administrator project, revised'});
    for(const role of ['operator','observer','manufacturer'] as const){
      expect((await staff.send('POST','/api/v1/lps/entries',role,input)).status,role).toBe(403);
      expect((await staff.send('PUT','/api/v1/lps/entries/'+created.id,role,{...write(created),scopeDescription:'Refused'})).status,role).toBe(403);
      expect((await staff.send('DELETE','/api/v1/lps/entries/'+created.id,role)).status,role).toBe(403);
      expect((await roleProjects.get(ag,role)).status,role).toBe(403);
    }
    for(const role of ['director','expert'] as const){
      const own=lpsEntryReadSchema.parse(await body(await staff.send('POST','/api/v1/lps/entries',role,{...input,scopeDescription:'Project by '+role})));
      expect((await staff.send('DELETE','/api/v1/lps/entries/'+own.id,role)).status,role).toBe(204);
    }
    expect((await staff.send('DELETE','/api/v1/lps/entries/'+created.id,'administrator')).status).toBe(204);
    expect(await ids()).not.toContain(created.id);
  });
  it('M-6 denies a catalogue-free LPS editor both lookup and profile assignment, including create; staff can search by BIN',async()=>{
    // Delta v1.4 (owner decision 30.11.2026): the administrator now reads the catalogue. The M-6 rule is kept for a
    // catalogue-free editor, so this disposable database revokes the administrator's catalogue row for the case.
    const revoke=(effect:'deny'|'allow')=>pool.query("update policy_rule set effect=$1 where role='administrator' and action='catalog.search' and data_class='a_register'",[effect]);
    // Profiles own immutable sections; give this case its own organisation in the disposable database.
    const manufacturer=(await pool.query("insert into organizations(type,name,bin) values('manufacturer','M6 lookup fixture','991129990075') returning id")).rows[0].id;
    const profile=(await pool.query("insert into manufacturer_profile(organization_id) values($1) returning id",[manufacturer])).rows[0].id;
    const {name,bin}= (await pool.query("select name,bin from organizations where id=$1",[manufacturer])).rows[0];
    const base='/api/v1/lps/manufacturer-profiles',exact=base+'?profileId='+profile;
    await revoke('deny');
    try {
    expect((await staff.get(exact,'administrator')).status).toBe(403);
    expect((await staff.get(exact,'operator')).status).toBe(403);
    for(const role of ['expert','director'] as const){
      expect(await body(await staff.get(exact,role))).toEqual({items:[{id:profile,name,bin,legalForm:null}]});
      expect(lpsManufacturerLookupResponseSchema.parse(await body(await staff.get(base+'?q='+encodeURIComponent(bin)+'&locale=en',role))).items).toContainEqual({id:profile,name,bin,legalForm:null});
    }
    expect(await body(await staff.get(base+'?q=NoSuchManufacturerM6','expert'))).toEqual({items:[]});
    expect((await staff.get(base+'?q=x','expert')).status).toBe(400);
    expect((await staff.get(base+'?q=test&profileId='+profile,'expert')).status).toBe(400);
    const forbidden=await staff.send('PUT','/api/v1/lps/entries/'+first.id,'administrator',{...write(first),manufacturerProfileId:profile});
    expect(forbidden.status).toBe(403);
    expect((await staff.send('POST','/api/v1/lps/entries','administrator',{companyId:first.company.id,statusId:refs.planning,scopeDescription:'Rejected link',manufacturerProfileId:profile})).status).toBe(403);
    expect((await pool.query('select manufacturer_profile_id from lps_entry where id=$1',[first.id])).rows[0].manufacturer_profile_id).toBeNull();
    // GEN-08/LPS-09: use the identical URL before and after linking, including null and forged assignment.
    const forbiddenWrites=async()=>Promise.all([{companyId:unknown.company.id},{manufacturerProfileId:null},{manufacturerProfileId:profile}].map(async patch=>{
      const response=await staff.send('PUT','/api/v1/lps/entries/'+first.id,'administrator',{...write(first),...patch});
      return {status:response.status,problem:await response.json()};
    }));
    const unlinkedDenials=await forbiddenWrites();
    expect(unlinkedDenials.map(x=>x.status)).toEqual([403,403,403]);
    const linked=lpsEntryReadSchema.parse(await body(await staff.send('PUT','/api/v1/lps/entries/'+first.id,'expert',{...write(first),manufacturerProfileId:profile})));
    const linkedDenials=await forbiddenWrites();
    expect(linkedDenials).toEqual(unlinkedDenials);
    for (const {problem} of linkedDenials) expect(problem).toMatchObject({code:'lps_profile_link_requires_catalog'});

    expect((await staff.send('PUT','/api/v1/lps/entries/'+first.id,'administrator',{...write(linked),manufacturerProfileId:null})).status).toBe(403);
    expect((await staff.send('PUT','/api/v1/lps/entries/'+first.id,'administrator',{...write(linked),companyId:unknown.company.id})).status).toBe(403);
    const ordinary=await body(await staff.send('PUT','/api/v1/lps/entries/'+first.id,'administrator',{...write(linked),comment:'ordinary staff edit'}));
    for (const route of ['/api/v1/audit','/api/v1/lps/audit']) {
      const path=route+'?objectType=lps_entry&objectId='+first.id;
      const privileged=await body(await staff.get(path,'director'));
      const limited=await body(await staff.get(path,'administrator'));
      expect(JSON.stringify(privileged)).toContain(profile);
      expect(JSON.stringify(limited)).not.toContain(profile);
    }
    expect(lpsEntryReadSchema.parse(ordinary)).not.toHaveProperty('manufacturerProfileId');
    const adminDetail=await body(await staff.get('/api/v1/lps/entries/'+first.id,'administrator'));
    expect(lpsEntryReadSchema.parse(adminDetail)).not.toHaveProperty('manufacturerProfileId');
    const adminList=lpsListSchema.parse(await body(await staff.get('/api/v1/lps/entries','administrator')));
    expect(adminList.items.find(item=>item.id===first.id)).toMatchObject({id:first.id});
    expect(adminList.items.find(item=>item.id===first.id)).not.toHaveProperty('manufacturerProfileId');
    const expertDetail=await body(await staff.get('/api/v1/lps/entries/'+first.id,'expert'));
    expect(lpsEntryReadSchema.parse(expertDetail).manufacturerProfileId).toBe(profile);
    expect((await pool.query('select manufacturer_profile_id from lps_entry where id=$1',[first.id])).rows[0].manufacturer_profile_id).toBe(profile);
    } finally { await revoke('allow'); }
    // With the release rule the administrator finds and reads the link like the other staff editors.
    expect(await body(await staff.get(exact,'administrator'))).toEqual({items:[{id:profile,name,bin,legalForm:null}]});
    expect(lpsEntryReadSchema.parse(await body(await staff.get('/api/v1/lps/entries/'+first.id,'administrator'))).manufacturerProfileId).toBe(profile);
  });
  it('gives the operator the read-only project attachments and keeps the IMBC decision history and staff routes closed',async()=>{
    const path=`${root}/projects/${first.id}/source-evidence`;
    const page=lpsOperatorEvidencePageSchema.parse(await body(await op.get(path,'operator')));
    expect(page).toMatchObject({entryId:first.id,total:0,items:[]});
    for(const role of ROLES.filter(role=>role!=='operator'))expect((await op.get(path,role)).status,role).toBe(403);
    expect((await op.get(`${root}/projects/${randomUUID()}/source-evidence`,'operator')).status).toBe(404);
    // The staff evidence and its decision history stay with IMBC staff.
    expect((await op.get(`/api/v1/lps/entries/${first.id}/source-evidence`,'operator')).status).toBe(403);
    await pool.query("update policy_rule set effect='deny' where role='operator' and action='lps.read'");
    expect((await op.get(path,'operator')).status).toBe(403);
  });
  it('does not reveal the linked draft profile ID to an operator',async()=>{
    const manufacturer=(await pool.query("select organization_id from user_accounts where id=$1",[accounts.manufacturer])).rows[0].organization_id;
    const profile=(await pool.query("insert into manufacturer_profile(organization_id) values($1) returning id",[manufacturer])).rows[0].id;
    const revised=lpsEntryReadSchema.parse(await body(await staff.send('PUT',`/api/v1/lps/entries/${first.id}`,'expert',{...write(first),manufacturerProfileId:profile})));
    expect(revised.manufacturerProfileId).toBe(profile);
    const response=await body(await op.get(`${root}/projects/${first.id}`,'operator'));
    expect(lpsOperatorProjectSchema.parse(response).manufacturerProfileId).toBeNull();
    expect(JSON.stringify(response)).not.toContain(profile);
  });
  it('staff logical deletion removes compact rows and counts without revealing history or children',async()=>{
    expect((await staff.send('DELETE',`/api/v1/lps/entries/${first.id}`,'administrator')).status).toBe(204);expect((await list()).total).toBe(2);expect((await op.get(`${root}/entries/${first.id}`,'operator')).status).toBe(404);expect((await op.get(`${root}/entries/${first.id}/history`,'operator')).status).toBe(404);
  });
  it('uses defined reference order before labels consistently in list cells, typed sorts and dashboard',async()=>{
    expect((await list('sort=status&locale=en')).items.map(row=>row.id)).toEqual([first.id,second.id,unknown.id]);
    expect((await list('sort=regions&locale=en')).items.map(row=>row.id)).toEqual([first.id,second.id,unknown.id]);
    const stats=await dashboard('locale=en');expect(stats.statuses.map(bucket=>bucket.reference?.code)).toEqual(['planning','localized','on_hold']);expect(stats.regions.map(bucket=>bucket.reference?.code??'unknown')).toEqual(['R2','R1','unknown']);
    const read=lpsOperatorEntrySchema.parse(await body(await op.get(`${root}/entries/${first.id}?locale=en`,'operator')));expect(read.regions.map(ref=>ref.code)).toEqual(['R2','R1']);expect(JSON.stringify(read)).not.toContain('sortOrder');
  });
  it('each displayed filtered bucket opens exactly its counted entries with all other filters retained',async()=>{
    await create({companyId:unknown.company.id,scopeDescription:'B-only and R2-only',statusId:refs.planning,commodityTypeIds:[refs.B1],locations:[{city:'Hidden other city',regionId:refs.R2}]});
    const groups=await dashboard(`commodityGroupIds=${refs.A}`);expect(groups.commodityGroups.map(bucket=>bucket.reference?.id)).toEqual([refs.A]);
    const regions=await dashboard(`regionIds=${refs.R1}`);expect(regions.regions.map(bucket=>bucket.reference?.id)).toEqual([refs.R1]);
    for(const base of [`commodityGroupIds=${refs.A}&commodityGroupIds=${refs.B}`,`regionIds=${refs.R1}&regionIds=${refs.R2}`,`commodityGroupIds=${refs.B}&regionIds=${refs.R2}`]){
      const stats=await dashboard(base);for(const [buckets,field]of [[stats.commodityGroups,'commodityGroupIds'],[stats.regions,'regionIds'],[stats.statuses,'statusIds']] as const)
        for(const bucket of buckets){const query=new URLSearchParams(base);query.delete(field);query.set(field,bucket.reference?.id??'unknown');expect((await list(query.toString())).total).toBe(bucket.count);}
    }
  });
  it('same-name company reference changes are visible entity changes and correctly change unique company totals',async()=>{
    expect((await dashboard()).totalCompanies).toBe(2);const before=lpsOperatorEntrySchema.parse(await body(await op.get(`${root}/entries/${unknown.id}`,'operator')));
    await body(await staff.send('PUT',`/api/v1/lps/entries/${unknown.id}`,'expert',{...write(unknown),companyId:first.company.id}));
    const after=lpsOperatorEntrySchema.parse(await body(await op.get(`${root}/entries/${unknown.id}`,'operator')));expect(before.company.name).toBe(after.company.name);expect(before.company.id).not.toBe(after.company.id);expect((await dashboard()).totalCompanies).toBe(1);
  });
  it('preserves year/quarter/range/TBD/null precision and sorts chronological bounds without invented dates',async()=>{
    const year=await create({companyId:first.company.id,scopeDescription:'Year precision',statusId:refs.planning,plannedLaunch:'2027'}),quarter=await create({companyId:first.company.id,scopeDescription:'Quarter precision',statusId:refs.planning,plannedLaunch:'Q2 2027'}),absent=await create({companyId:first.company.id,scopeDescription:'Unknown precision',statusId:refs.planning});
    expect((await list('sort=plannedLaunch')).items.map(row=>row.id)).toEqual([second.id,year.id,quarter.id,first.id,unknown.id,absent.id]);
    expect((await list('sort=plannedLaunch&direction=desc')).items.map(row=>row.id)).toEqual([first.id,quarter.id,year.id,second.id,unknown.id,absent.id]);
    expect((await list()).items.find(row=>row.id===year.id)?.plannedLaunch).toBe('2027');expect((await list()).items.find(row=>row.id===quarter.id)?.plannedLaunch).toBe('Q2 2027');
  });
  it.each(['inactive','role','organization','organizationType','policy'] as const)('fresh persisted %s refusal denies with no private response',async kind=>{
    if(kind==='inactive')await pool.query("update user_accounts set state='inactive' where id=$1",[accounts.operator]);
    if(kind==='role')await pool.query("update user_accounts set role='observer' where id=$1",[accounts.operator]);
    if(kind==='organization')await pool.query('update user_accounts set organization_id=$2 where id=$1',[accounts.operator,imbc]);
    if(kind==='organizationType')await pool.query("update organizations set type='observer' where id=$1",[org]);
    if(kind==='policy')await pool.query("update policy_rule set effect='deny' where role='operator' and action in('lps.read','lps.dashboard')");
    for(const path of ['/entries',`/entries/${first.id}`,'/dashboard']){const response=await op.get(root+path,'operator');expect(response.status).toBe(403);expect(await response.text()).not.toContain(first.scopeDescription);}
  });
  it('read waiting behind real account revocation rechecks persisted actor after commit',async()=>{
    const lock=await pool.connect();try{await lock.query('begin');await lock.query("update user_accounts set state='inactive' where id=$1",[accounts.operator]);const pending=op.get(root+'/entries','operator');
      for(let tries=0;tries<100;tries++){const waiting=await pool.query("select count(*)::int count from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and query like '%user_accounts%'");if(waiting.rows[0].count)break;if(tries===99)throw new Error('No real actor lock wait');await new Promise(resolve=>setTimeout(resolve,10));}
      await lock.query('commit');expect((await pending).status).toBe(403);
    }finally{await lock.query('rollback');lock.release();}
  });
  it.each(['en','ru','kk'])('Astra: equal-order reference labels use one ordering in SQL, cells and dashboard (%s)',async locale=>{
    const originals=await pool.query('select * from dictionary_entry_translation where dictionary_entry_id=any($1::uuid[])',[ [refs.R1,refs.R2] ]);
    try{
      await pool.query('update dictionary_entry set sort_order=0 where id=any($1::uuid[])',[[refs.R1,refs.R2]]);
      await pool.query("update dictionary_entry_translation set name=case when dictionary_entry_id=$1 then 'a' else 'B' end where dictionary_entry_id=any($2::uuid[]) and language=$3",[refs.R1,[refs.R1,refs.R2],locale]);
      const expected=(await pool.query('select d.id from dictionary_entry d join dictionary_entry_translation t on t.dictionary_entry_id=d.id and t.language=$2 where d.id=any($1::uuid[]) order by d.sort_order,t.name,d.code,d.id',[[refs.R1,refs.R2],locale])).rows.map(row=>row.id);
      const read=lpsOperatorEntrySchema.parse(await body(await op.get(`${root}/entries/${first.id}?locale=${locale}`,'operator')));
      expect(read.regions.map(ref=>ref.id)).toEqual(expected);
      expect((await dashboard(`locale=${locale}`)).regions.filter(b=>b.reference).map(b=>b.reference!.id)).toEqual(expected);
    }finally{
      for(const row of originals.rows)await pool.query('update dictionary_entry_translation set name=$3 where dictionary_entry_id=$1 and language=$2',[row.dictionary_entry_id,row.language,row.name]);
      await pool.query('update dictionary_entry set sort_order=case when id=$1 then 50 else 10 end where id=any($2::uuid[])',[refs.R1,[refs.R1,refs.R2]]);
    }
  });
});
