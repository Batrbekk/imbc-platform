import {readCatalogCompanyBatch} from '../src/modules/catalog/catalog-company-batch.js';
import {readCatalogSection} from '../src/modules/catalog/catalog-company-projector.js';
import{purgeLegacyCatalogExports}from'../src/modules/catalog/catalog-export-purge.js';
import 'reflect-metadata';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {randomUUID,createHash} from 'node:crypto';
import {Readable} from 'node:stream';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {and} from 'drizzle-orm';
import {getTableConfig} from 'drizzle-orm/pg-core';
import {afterAll,beforeAll,describe,expect,it,vi} from 'vitest';
import pg from 'pg';
import {drizzle} from 'drizzle-orm/node-postgres';
import {ownPersonnelSchema,catalogOverviewSchema,PRE_REQUESTS_POLICY_RULES,RELEASE_POLICY_RULES,catalogDownloadContext,CATALOG_DOWNLOAD_CONTEXT_HEADER,catalogSearchReadSchema,catalogFilterSchema,catalogPublicCompanySchema,catalogObserverCompanySchema,catalogInternalCompanySchema,catalogPullPageSchema,catalogPublicPageSchema,ownMainInformationSchema,ownProductsSchema} from '@imbc/contracts';
import type {AuthUser} from '../src/modules/auth/auth.types.js';
import type {Database} from '../src/database/database.module.js';
import * as schema from '../src/database/schema/index.js';
import {applyAppRoleGrants} from '../src/database/app-role.js';
import {applyMigrations} from '../src/database/migrator.js';
import {CatalogService} from '../src/modules/catalog/catalog.service.js';
import {CatalogDeliveryService} from '../src/modules/catalog/catalog-delivery.service.js';
import {CatalogPullService} from '../src/modules/catalog/catalog-pull.service.js';
import {CatalogController} from '../src/modules/catalog/catalog.controller.js';
import {CatalogDeliveryController,CatalogPullController,CatalogPullAdminController} from '../src/modules/catalog/catalog-delivery.controller.js';
import {AuditService} from '../src/common/audit.service.js';
import {rebuildVerifiedCatalogProjection} from '../src/modules/due-diligence/catalog-projection.js';
import {literalSpreadsheetText,CATALOG_EXPORT_COLUMNS,catalogCsv,catalogXlsx} from '../src/modules/catalog/catalog-export.js';
import {seedSubmissionProfile} from './support/profile-submit.js';
import {createVerifiedFixtureWorkflow} from './support/verified-fixture.js';
import {openTestPool,resetDatabase,migrateThrough} from './support/database.js';
import {startHttp,type HttpStand} from './support/http.js';
import {nativeContext} from './support/native-cohort.js';
import {expectCurrentPolicyUpgrade,type StoredPolicy} from './support/policy-upgrade.js';
import {writeNativeArtifact,nativeArtifactPath} from './support/native-artifacts.js';
import ExcelJS from 'exceljs';
import {catalogPolicySnapshot,authorizeCatalogReader} from '../src/modules/catalog/catalog-reader.js';
import {policyForTransaction} from '../src/common/policy.js';
import {seedDemo} from '../src/database/seed.js';
import {ProfileSectionsService} from '../src/modules/profiles/profile-sections.service.js';
import {ManufacturerPortalService} from '../src/modules/profiles/manufacturer-portal.service.js';
import {submissionHandlers} from './support/profile-submit.js';
import {DiligenceService} from '../src/modules/due-diligence/diligence.service.js';
import {FilesService} from '../src/modules/files/files.service.js';
import {FilesController} from '../src/modules/files/files.controller.js';
import {ImbcRecordsService} from '../src/modules/imbc-records/imbc-records.service.js';
import {ImbcNotesController} from '../src/modules/imbc-records/imbc-records.controller.js';
import {SiteSurveyService} from '../src/modules/site-survey/site-survey.service.js';
import {SiteSurveyUploadService} from '../src/modules/site-survey/site-survey-upload.service.js';
import {SiteSurveyPublicationService} from '../src/modules/site-survey/site-survey-publication.service.js';
import {acceptUpload} from '../src/modules/files/upload.js';
import type {AuthContext} from '../src/modules/auth/auth.types.js';

describe.skipIf(!process.env.TEST_DATABASE_URL)('full catalog after the joined PostgreSQL migrations',()=>{
 vi.setConfig({hookTimeout:90000,testTimeout:30000});
 let pool:pg.Pool,app:pg.Pool,db:Database,w:Awaited<ReturnType<typeof createVerifiedFixtureWorkflow>>,g:Awaited<ReturnType<typeof seedSubmissionProfile>>,draft:Awaited<ReturnType<typeof seedSubmissionProfile>>,
 catalog:CatalogService,files:FilesService,delivery:CatalogDeliveryService,pull:CatalogPullService,http:HttpStand;
 const actors={} as Record<'operator'|'observer'|'director'|'expert'|'administrator',AuthUser>,storage=new Map<string,Buffer>();
 let storageBarrier:(()=>Promise<void>)|undefined;
 let wireQueries=0;
 let migratedRosterAccess:Record<string,boolean>;
 const batchBins:string[]=[];
 async function seedBatch(){if(batchBins.length)return;for(let i=1;i<=16;i++){const graph=await seedSubmissionProfile(pool);const bin='98111811'+String(i).padStart(4,'0');await pool.query('update organizations set bin=$1 where id=$2',[bin,graph.org]);await w.verify(graph);await w.green(graph);batchBins.push(bin);}}
 async function measureQueries<T>(run:()=>Promise<T>){wireQueries=0;const started=performance.now();const value=await run();return{value,queries:wireQueries,milliseconds:performance.now()-started};}
 const role='catalog_full_'+randomUUID().replaceAll('-',''),password=randomUUID(),storageCalls={put:0,get:0,remove:0};
 const readStream=async(stream:Readable)=>{const chunks:Buffer[]=[];for await(const chunk of stream)chunks.push(Buffer.from(chunk));return Buffer.concat(chunks);};
 const filter=(q:Record<string,unknown>={})=>catalogFilterSchema.parse(q);
 const ids=(p:{items:{profileId:string}[]})=>p.items.map(i=>i.profileId);
 const sha=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
 async function actor(kind:keyof typeof actors){
  const type=kind==='operator'||kind==='observer'?kind:'imbc';
  let org=(await pool.query('select id from organizations where type=$1 limit 1',[type])).rows[0]?.id;
  if(!org)org=(await pool.query('insert into organizations(type,name)values($1,$2)returning id',[type,'Catalogue '+kind])).rows[0].id;
  const a=(await pool.query("insert into user_accounts(organization_id,role,state,email,full_name)values($1,$2,'active',$3,$4)returning id",[org,kind,`${randomUUID()}@catalog.local`,`QA ${kind}`])).rows[0];
  actors[kind]={id:a.id,organizationId:org,organizationType:type,role:kind,email:`${kind}@catalog.local`,fullName:null,locale:'en'} as AuthUser;
 }
 async function rebuild(){await db.transaction(async raw=>{const tx=raw as unknown as Database;await tx.execute((await import('drizzle-orm')).sql`select id from manufacturer_profile where id=${g.profile} for no key update`);await rebuildVerifiedCatalogProjection(tx,{profileId:g.profile,organizationId:g.org});});}
 beforeAll(async()=>{
  pool=openTestPool();await resetDatabase(pool);await migrateThrough(pool,'0037_operator_cooperation');
  g=await seedSubmissionProfile(pool);draft=await seedSubmissionProfile(pool);
  await pool.query('update organizations set name=$1 where id=$2',['Verified catalogue fixture',g.org]);
  const main=g.rows.main_information!.id,baseSite=(await pool.query('select * from production_site where id=$1',[g.rows.production_site!.id])).rows[0],line=g.rows.product_line!,cert=g.rows.certificate!;
  const region2=(await pool.query("insert into dictionary_entry(dictionary_id,code)select id,'catalog_R2' from dictionary where code='region' returning id")).rows[0].id;
  for(const code of ['catalog_R1dup','catalog_R2site']){const identity=(await pool.query('insert into production_site_identity(profile_id,organization_id)values($1,$2)returning id',[g.profile,g.org])).rows[0].id;
    await pool.query('insert into production_site(main_information_id,organization_id,identity_id,address,city,region_id,position_in_list)values($1,$2,$3,$4,$5,$6,$7)',
      [main,g.org,identity,code,'City2',code==='catalog_R2site'?region2:baseSite.region_id,code==='catalog_R2site'?2:1]);}
  const typeA=(await pool.query("insert into dictionary_entry(dictionary_id,code)select id,'A-certificate' from dictionary where code='certificate_type' returning id")).rows[0].id;
  const typeB=(await pool.query("insert into dictionary_entry(dictionary_id,code)select id,'B-certificate' from dictionary where code='certificate_type' returning id")).rows[0].id;
  await pool.query("update certificate set certificate_type_id=$1,custom_type_name=null,expires_on='2026-01-02' where id=$2",[typeA,cert.id]);
  for(const[type,number,expiry]of[[typeB,'B-2030','2030-01-01'],[typeA,'A-2029','2029-01-01']]as const){const identity=(await pool.query('insert into certificate_identity(profile_id,organization_id)values($1,$2)returning id',[g.profile,g.org])).rows[0].id;
    await pool.query('insert into certificate(section_revision_id,organization_id,identity_id,"group",certificate_type_id,number,issuing_body,issued_on,expires_on,file_object_id,position_in_list)values($1,$2,$3,\'product\',$4,$5,\'Issuer\',\'2026-01-01\',$6,$7,$8)',[g.revisions.certificates,g.org,identity,type,number,expiry,cert.file_object_id,number.startsWith('B')?10:11]);}
  const second=(await pool.query('insert into product_line_identity(profile_id,organization_id)values($1,$2)returning id',[g.profile,g.org])).rows[0].id;
  await pool.query('insert into product_line(section_revision_id,organization_id,identity_id,source,name_en,name_ru,commodity_type_id,tn_ved_entry_id,tn_ved_code,capacity_quantity,capacity_unit_id,production_site_identity_id,position_in_list) select section_revision_id,organization_id,$1,source,\'=formula\',\'Второе изделие\',commodity_type_id,tn_ved_entry_id,tn_ved_code,\'25\',capacity_unit_id,production_site_identity_id,position_in_list from product_line where id=$2',[second,line.id]);
  const productRows=(await pool.query('select id,identity_id from product_line where section_revision_id=$1 order by identity_id',[g.revisions.products])).rows;
  const selectedSecondSite=(await pool.query("select identity_id from production_site where main_information_id=$1 and address='catalog_R1dup'",[main])).rows[0].identity_id;
  await pool.query('update product_line set production_site_identity_id=$1 where identity_id=$2',[selectedSecondSite,second]);
  const certificateIdentities=(await pool.query("select identity_id from certificate where section_revision_id=$1 and number in ('B-2030','A-2029') order by identity_id",[g.revisions.certificates])).rows;
  for(const product of productRows){
    for(const[code,position]of[['catalog_kpved_001',1],['catalog_kpved_002',2],['catalog_kpved_003',3]]as const)
      await pool.query('insert into product_line_kpved(product_line_id,organization_id,code,position_in_list)values($1,$2,$3,$4)',[product.id,g.org,code,position]);
    for(const certificate of certificateIdentities)
      await pool.query('insert into product_line_certificate(product_line_id,organization_id,certificate_identity_id)values($1,$2,$3)on conflict do nothing',[product.id,g.org,certificate.identity_id]);
  }
  const PDFDocument=(await import('pdfkit')).default;
  const incomingBytes=await new Promise<Buffer>((resolve,reject)=>{const document=new PDFDocument();const chunks:Buffer[]=[];
    document.on('data',b=>chunks.push(Buffer.from(b)));document.once('error',reject);document.once('end',()=>resolve(Buffer.concat(chunks)));document.text('Actual synthetic certificate bytes for exact-version verification');document.end();});
  const incoming=(await pool.query('select id,storage_key from file_version where file_object_id=$1 and version_number=1',[cert.file_object_id])).rows[0];
  storage.set(incoming.storage_key,incomingBytes);await pool.query('update file_version set checksum=$1,byte_size=$2 where id=$3',[createHash('sha256').update(incomingBytes).digest('hex'),incomingBytes.length,incoming.id]);
  const sourceBefore=(await pool.query('select to_jsonb(m) as row from main_information m order by id')).rows,
    personnelBefore=(await pool.query('select to_jsonb(p) as row from personnel p order by id')).rows,
    policyBefore=(await pool.query<{row:StoredPolicy}>('select to_jsonb(p) as row from policy_rule p order by id')).rows,
    journalBefore=(await pool.query('select * from drizzle.__drizzle_migrations order by id')).rows;
  await migrateThrough(pool,'0062_agar_program_participant');
  await pool.query(`create role ${pg.escapeIdentifier(role)} login password '${password}'`);
  await pool.query('grant select,insert,update,delete,truncate on agar_program_participant to '+pg.escapeIdentifier(role));
  await pool.query('grant select(source_reference) on agar_program_participant to public');
  await pool.query('create role '+pg.escapeIdentifier(role+'_reader'));
  await pool.query('grant select(source_reference) on agar_program_participant to '+pg.escapeIdentifier(role+'_reader'));
  await applyMigrations(pool,fileURLToPath(new URL('../drizzle',import.meta.url)),undefined,undefined,role);
  migratedRosterAccess=(await pool.query(`select
    has_column_privilege($1,'agar_program_participant','status','SELECT') as readable,
    has_column_privilege($2,'agar_program_participant','source_reference','SELECT') as "approvedReader",
    has_column_privilege($1,'agar_program_participant','source_reference','SELECT') as provenance,
    (has_table_privilege($1,'agar_program_participant','INSERT') or has_table_privilege($1,'agar_program_participant','UPDATE') or
     has_table_privilege($1,'agar_program_participant','DELETE') or has_table_privilege($1,'agar_program_participant','TRUNCATE')) as writable`,[role,role+'_reader'])).rows[0];
  const journalAfter=(await pool.query('select * from drizzle.__drizzle_migrations order by id')).rows;
  const releaseJournal=JSON.parse(readFileSync(new URL('../drizzle/meta/_journal.json',import.meta.url),'utf8')).entries as {tag:string;when:number}[];
  expect((await pool.query('select to_jsonb(m) as row from main_information m order by id')).rows).toEqual(sourceBefore.map(({row})=>({row:{...row,company_description:null,logo_file_id:null}})));
  expect((await pool.query('select to_jsonb(p) as row from personnel p order by id')).rows).toEqual(personnelBefore.map(({row})=>({row:{...row,citizen_count:null}})));
  const policyAfter=(await pool.query<{row:StoredPolicy}>('select to_jsonb(p) as row from policy_rule p order by id')).rows;
  const historic=policyBefore.map(({row})=>row), current=policyAfter.map(({row})=>row);
  const transition=expectCurrentPolicyUpgrade(historic,current);
  // Historical and current keys/effects must be exact, independently of the UUID continuity check.
  const normalizePolicy=(role:string,dataClass:string,action:string,condition:string,effect:string)=>[role,dataClass,action,condition,effect].join('|');
  const storedKeys=(rows:StoredPolicy[])=>rows.map(p=>normalizePolicy(p.role,p.data_class,p.action,p.condition,p.effect)).sort();
  const expectedKeys=(rules:typeof RELEASE_POLICY_RULES)=>rules.map(p=>normalizePolicy(p.role,p.dataClass,p.action,p.condition,p.effect)).sort();
  expect(storedKeys(historic)).toEqual(expectedKeys(PRE_REQUESTS_POLICY_RULES));
  expect(storedKeys(current)).toEqual(expectedKeys(RELEASE_POLICY_RULES));
  expect(journalAfter.slice(0,journalBefore.length)).toEqual(journalBefore);
  expect(journalAfter.map(({hash,created_at})=>({hash,created_at}))).toEqual(releaseJournal.map(({tag,when})=>({
    hash:createHash('sha256').update(readFileSync(new URL(`../drizzle/${tag}.sql`,import.meta.url))).digest('hex'),created_at:String(when),
  })));
  writeNativeArtifact('migration40-boundary.json',JSON.stringify({
   boundary:'actual joined PostgreSQL journal',sourceBefore:sha(sourceBefore),policyBefore:sha(policyBefore),policyAfter:sha(policyAfter),
   historicalPolicies:historic.length,unchangedPolicies:transition.retained.length,currentPolicies:current.length,
   auditReadReplacement:{retired:transition.retired,introduced:transition.introduced},
   journalBefore:sha(journalBefore),journalAfter:sha(journalAfter),
  }));
  w=await createVerifiedFixtureWorkflow(pool);await w.verify(g);await w.green(g);
  for(const kind of ['operator','observer','director','expert','administrator']as const)await actor(kind);
  await applyAppRoleGrants(pool,role);
  const url=new URL(nativeContext().connectionString);url.username=role;url.password=password;app=new pg.Pool({connectionString:url.href,max:5});app.on('connect',client=>{const originalQuery=client.query.bind(client);client.query=((...args:unknown[])=>{wireQueries++;return (originalQuery as (...args:unknown[])=>unknown)(...args);}) as typeof client.query;});db=drizzle(app,{schema,casing:'snake_case'}) as Database;
  const audit=new AuditService(db);catalog=new CatalogService(db,{} as never,audit);
  const objectStorage={put:async(_bucket:string,key:string,body:Buffer)=>{storageCalls.put++;storage.set(key,body);},get:async(_bucket:string,key:string)=>{storageCalls.get++;if(storageBarrier)await storageBarrier();return Readable.from(storage.get(key)!);},remove:async(_bucket:string,key:string)=>{storageCalls.remove++;storage.delete(key);},copy:async()=>{}};
  delivery=new CatalogDeliveryService(db,audit,catalog,objectStorage,{S3_BUCKET_FILES:'private-fixture'} as never);pull=new CatalogPullService(db,audit,catalog,objectStorage,{S3_BUCKET_FILES:'private-fixture'} as never);files=new FilesService(db,w.boss,objectStorage,{S3_BUCKET_FILES:'private-fixture'} as never,audit);
  http=await startHttp({controllers:[ImbcNotesController,FilesController,CatalogController,CatalogDeliveryController,CatalogPullController,CatalogPullAdminController],actors,providers:[{provide:ImbcRecordsService,useValue:new ImbcRecordsService(app,audit)},{provide:FilesService,useValue:files},{provide:CatalogService,useValue:catalog},{provide:CatalogDeliveryService,useValue:delivery},{provide:CatalogPullService,useValue:pull}]});
 });
 afterAll(async()=>{await http?.close();await w?.close();await app?.end();await pool?.end();});
 it('OP-01 overview HTTP requires the dashboard grant and checks browser identity before showing totals',async()=>{
  const path='/api/v1/dashboard/overview';
  expect((await http.get(path)).status).toBe(401);
  expect((await http.get(path,'expert')).status).toBe(403);
  const request=(role:'operator'|'observer'|'administrator',bound:AuthUser)=>fetch(http.base+path,{headers:{
    cookie:'imbc-session='+role,[CATALOG_DOWNLOAD_CONTEXT_HEADER]:catalogDownloadContext(bound)}});
  const ok=await request('operator',actors.operator);expect(ok.status).toBe(200);expect(await ok.json()).toHaveProperty('agar');
  const wrong=await request('operator',actors.observer);expect(wrong.status).toBe(409);expect(await wrong.json()).not.toHaveProperty('total');
  const restricted=await request('observer',actors.observer);expect(restricted.status).toBe(200);
  // Delta v1.4: the administrator's overview shows the same published analytics.
  const admin=await request('administrator',actors.administrator);expect(admin.status).toBe(200);expect(await admin.json()).toHaveProperty('agar');
  const publicResult=catalogOverviewSchema.parse(await restricted.json());expect(publicResult.agar).toEqual({year:expect.any(Number),total:0,counts:{under_assessment:0,recommendations_issued:0,in_implementation:0,ceased:0}});expect(publicResult).not.toHaveProperty('tier3Manufacturers');
 });
 it('G01 all Main sites include the unused R2 and duplicate R1 does not multiply profiles',async()=>{
  expect(ids(await catalog.search(filter({region:'catalog_R2'}),'visible',actors.operator))).toEqual([g.profile]);
  const page=await catalog.search(filter(),'visible',actors.operator);expect(page.total).toBe(1);expect(page.items[0]!.regions).toEqual(['catalog_R2','submit_region']);
  const dash=await catalog.dashboard(filter(),actors.operator);expect(dash.total).toBe(1);expect(dash.byRegion).toEqual([{region:'catalog_R2',count:1},{region:'submit_region',count:1}]);
 });
 it('keeps roster and LPS foreign key names aligned with the database used for the next generated migration',async()=>{
  for(const [table,column,expected] of [[schema.agarProgramParticipant,'profile_id','agar_program_participant_profile_id_fkey'],[schema.lpsEntry,'manufacturer_profile_id','lps_entry_manufacturer_profile_fk']] as const){
   const config=getTableConfig(table);
   expect(config.foreignKeys.find(fk=>fk.reference().columns.some(c=>c.name===column))?.getName()).toBe(expected);
   const sqlFk=await pool.query("select conname from pg_constraint where conrelid=$1::regclass and contype='f' and conname=$2",[config.name,expected]);
   expect(sqlFk.rowCount).toBe(1);
  }
 });

 it('refuses a historical broad DML grant at execution even when the old migrator runs after the roster migration',async()=>{
  expect(migratedRosterAccess).toEqual({readable:true,approvedReader:true,provenance:false,writable:false});
  const client=await pool.connect();
  try{
   for(const verb of ['insert','update','delete','truncate'] as const){
    await client.query('begin');
    await client.query(`grant select,insert,update,delete,truncate on all tables in schema public to ${pg.escapeIdentifier(role)}`);
    await client.query('set local role '+pg.escapeIdentifier(role));
    const query={
     insert:"insert into agar_program_participant(program_year,profile_id,status) select 2012,id,'ceased' from manufacturer_profile where false",
     update:"update agar_program_participant set status='ceased' where false",delete:'delete from agar_program_participant where false',truncate:'truncate agar_program_participant',
    }[verb];
    await expect(client.query(query)).rejects.toMatchObject({code:'42501'});
    await client.query('rollback');
   }
  }finally{await client.query('rollback');client.release();}
  // A previous owner's explicit table-level SELECT can temporarily reveal provenance; the
  // supported rollback always reapplies today's ACLs before restarting the old runtime.
  try{
   await pool.query('grant select,insert,update,delete on agar_program_participant to '+pg.escapeIdentifier(role));
   expect((await pool.query("select has_column_privilege($1,'agar_program_participant','source_reference','SELECT') as exposed",[role])).rows[0].exposed).toBe(true);
  }finally{await applyAppRoleGrants(pool,role);}
  await expect(app.query('select source_reference from agar_program_participant')).rejects.toMatchObject({code:'42501'});
  await expect(app.query('select program_year,profile_id,status from agar_program_participant')).resolves.toBeDefined();
 });

 it('loads a CSV roster as database owner only: dry-run, unmatched/draft rows, atomic apply, corrections, no duplicate audit',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'agar-roster-')),input=join(dir,'roster.csv'),year=2004;
  const url=new URL(nativeContext().connectionString),database=decodeURIComponent(url.pathname.slice(1));
  const testPgEnv={...process.env,PGHOST:url.hostname,PGPORT:url.port,PGUSER:decodeURIComponent(url.username),PGPASSWORD:decodeURIComponent(url.password)};
  const tool=fileURLToPath(new URL('../src/database/agar-roster-import.ts',import.meta.url));
  function run(mode:'--check'|'--apply',expectedCode=0,asApp=false){
   const child=spawnSync(process.execPath,[tool,mode,'--database',database,input],{encoding:'utf8',env:{...testPgEnv,...(asApp?{PGUSER:role,PGPASSWORD:password}:{})}});
   expect(child.status).toBe(expectedCode);
   return JSON.parse(child.stdout);
  }
  const bins=(await pool.query<{id:string;bin:string}>('select id,bin from organizations where id=any($1::uuid[])',[[g.org,draft.org]])).rows;
  const bin=bins.find(v=>v.id===g.org)!.bin, draftBin=bins.find(v=>v.id===draft.org)!.bin;
  const header='bin,year,status,source\n';
  const line=(bin:string,status='under_assessment')=>`${bin},${year},${status},"Decision, 42"\n`;
  const records=async()=>Number((await pool.query('select count(*) n from agar_program_participant where program_year=$1',[year])).rows[0].n);
  const audit=async()=>Number((await pool.query("select count(*) n from audit_entries where action='agar.program_roster.imported' and object_id=$1",[year+':'+g.profile])).rows[0].n);
  try{
   for(const [csv,error] of [
    ['"bin,year,status,source"\n'+line(bin),'invalid_header'], [header,'no_rows'],
    [header+line(bin)+line(bin),'duplicate_bin_year'],[header+line(bin,'unknown'),'invalid_row'],
    [header+line('123'),'invalid_row'],[header+line(bin).replace(String(year),'1999'),'invalid_row'],
    [header+bin+','+year+',ceased,\n','invalid_row'],
   ] as const){
    writeFileSync(input,csv);expect(run('--apply',2)).toMatchObject({applied:false,error});
   }
   writeFileSync(input,'\uFEFFБИН,год,статус,источник\r\n'+line(bin));
   expect(run('--check')).toMatchObject({applied:false,inserted:1});
   writeFileSync(input,header+line(bin)+line(draftBin));
   for(const mode of ['--check','--apply'] as const){const result=run(mode,2);expect(result).toMatchObject({applied:false,unmatched:[{row:3,bin:draftBin,year}]});}
   expect(await records()).toBe(0);expect(await audit()).toBe(0);
   writeFileSync(input,header+line(bin));
   expect(run('--check')).toMatchObject({applied:false,inserted:1,updated:0,unchanged:0});
   expect(await records()).toBe(0);expect(await audit()).toBe(0);
   expect(run('--apply',2,true)).toMatchObject({applied:false});
   expect(run('--apply')).toMatchObject({applied:true,inserted:1,updated:0,unchanged:0});
   const first=(await pool.query('select updated_at,source_reference from agar_program_participant where program_year=$1 and profile_id=$2',[year,g.profile])).rows[0];
   expect(first.source_reference).toBe('Decision, 42');expect(await audit()).toBe(1);
   expect(run('--apply')).toMatchObject({applied:true,inserted:0,updated:0,unchanged:1});
   expect((await pool.query('select updated_at from agar_program_participant where program_year=$1 and profile_id=$2',[year,g.profile])).rows[0].updated_at).toEqual(first.updated_at);
   expect(await audit()).toBe(1);
   writeFileSync(input,header+line(bin,'in_implementation'));expect(run('--apply')).toMatchObject({inserted:0,updated:1});
   expect(await records()).toBe(1);expect(await audit()).toBe(2);
   const diff=(await pool.query("select diff from audit_entries where action='agar.program_roster.imported' and object_id=$1 and diff->>'operation'='updated'",[year+':'+g.profile])).rows[0].diff;
   expect(JSON.stringify(diff)).not.toContain('Decision, 42');
   const sourceSha256=createHash('sha256').update('Decision, 42').digest('hex');
   expect(diff).toMatchObject({before:{status:'under_assessment',sourceSha256},after:{status:'in_implementation',sourceSha256},
    inputSha256:createHash('sha256').update(readFileSync(input)).digest('hex'),databaseRole:decodeURIComponent(url.username),sessionRole:decodeURIComponent(url.username)});
  }finally{await pool.query('delete from agar_program_participant where program_year=$1 and profile_id=$2',[year,g.profile]);rmSync(dir,{recursive:true,force:true});}
 });
 it('distinguishes an unloaded requested AGAR year from an empty filter on a published roster',async()=>{
  const year=2006;
  await pool.query("insert into agar_program_participant(program_year,profile_id,status) values ($1::int,$2,'under_assessment'),($1::integer+1,$3,'ceased')",[year,g.profile,draft.profile]);
  try{
   expect((await catalog.overview(filter({agarYear:year-1}),actors.operator)).agar).toMatchObject({year:year-1,total:0});
   expect((await catalog.overview(filter({agarYear:year}),actors.operator)).agar).toMatchObject({year,total:1});
   expect(await catalog.search(filter({agarYear:year+1}),'visible',actors.operator,true)).toMatchObject({total:0,agarRoster:{year:year+1,loaded:false}});
   expect(await catalog.search(filter({agarYear:year,agarStatus:'ceased'}),'all',actors.director,true)).toMatchObject({total:0,agarRoster:{year,loaded:true}});
   expect(await catalog.search(filter(),'visible',actors.observer)).not.toHaveProperty('agarRoster');
   // OP-01: old open tabs still parse the strict v2 envelope; only capable clients request roster metadata.
   const url=http.base+'/api/v1/catalog/search?agarYear='+year;
   for(const [header,wants] of [['',false],['unknown',false],['1',true]] as const){
    const response=await fetch(url,{headers:{cookie:'imbc-session=operator',...(header?{'x-imbc-agar-roster':header}:{})}});
    expect(response.status).toBe(200);
    const page=await response.json();
    if(wants)expect(page).toHaveProperty('agarRoster',{year,loaded:true});else expect(page).not.toHaveProperty('agarRoster');
   }
  }finally{await pool.query('delete from agar_program_participant where program_year in ($1::int,$1::int+1) and profile_id in ($2,$3)',[year,g.profile,draft.profile]);}
 });
 it('OP-01 annual AGAR roster counts only current published profiles and drills into the same protected catalogue',async()=>{
  const year=(await pool.query("select extract(year from current_timestamp at time zone 'Asia/Almaty')::int as year")).rows[0].year;
  await pool.query("insert into agar_program_participant(program_year,profile_id,status,source_reference) values ($1,$2,'under_assessment','fixture-source'), ($1,$3,'ceased','fixture-hidden'), ($1-1,$2,'recommendations_issued','fixture-earlier')",[year,g.profile,draft.profile]);
  try {
   const operator=await catalog.overview(filter(),actors.operator);
   expect(operator.total).toBe(1);
   expect(operator.production.products).toBe(2);
   expect(operator.production.groups).toEqual([{group:'A',count:2}]);
   expect(operator.production.types).toMatchObject([{code:'submit_type',group:'A',count:1}]);
   expect(operator.tier3Manufacturers).toBe(0);
   expect(operator.agar).toEqual({year,total:1,counts:{under_assessment:1,recommendations_issued:0,in_implementation:0,ceased:0}});
   expect((await catalog.overview(filter({region:'unknown'}),actors.operator)).agar).toEqual(operator.agar);
   expect(ids(await catalog.search(filter({agarYear:year,agarStatus:'under_assessment'}),'visible',actors.operator))).toEqual([g.profile]);
   expect(ids(await catalog.search(filter({agarYear:year,agarStatus:'ceased'}),'visible',actors.operator))).toEqual([]);
   expect(ids(await catalog.search(filter({productTier3:true}),'visible',actors.operator))).toEqual([]);
   expect(ids(await catalog.search(filter({productTier3:false}),'visible',actors.operator))).toEqual([g.profile]);
   const credential=await pull.issue(actors.administrator,actors.operator.organizationId,null);
   try {
    const get=async(query:string)=>{const response=await fetch(http.base+'/api/v1/pull/catalog?'+query,{headers:{authorization:'Bearer '+credential.key}});
     expect(response.status).toBe(200);return catalogPullPageSchema.parse(await response.json());};
    expect((await get('register=published&agarYear='+year+'&agarStatus=under_assessment&productTier3=false')).items.map(x=>x.profileId)).toEqual([g.profile]);
    expect((await get('agarYear='+year+'&agarStatus=ceased')).items).toEqual([]);
    expect((await get('productTier3=true')).items).toEqual([]);
   } finally {await pull.revoke(actors.administrator,actors.operator.organizationId,String(credential.id));}
   const observer=await catalog.overview(filter(),actors.observer);
   expect(observer.agar).toEqual({year,total:1,counts:{under_assessment:1,recommendations_issued:0,in_implementation:0,ceased:0}});
   expect(observer).not.toHaveProperty('tier3Manufacturers');
   expect(ids(await catalog.search(filter({agarYear:year}),'visible',actors.observer))).toEqual([g.profile]);
   expect(ids(await catalog.search(filter({agarYear:year,agarStatus:'ceased'}),'visible',actors.observer))).toEqual([]);
   await expect(catalog.search(filter({productTier3:false}),'visible',actors.observer)).rejects.toMatchObject({status:403});
   await expect(app.query('select source_reference from agar_program_participant')).rejects.toMatchObject({code:'42501'});
   await expect(app.query('delete from agar_program_participant')).rejects.toMatchObject({code:'42501'});
  } finally {
   await pool.query('delete from agar_program_participant where profile_id in ($1,$2)',[g.profile,draft.profile]);
  }
 });
 it('C01 same certificate type/date must match one evidence row',async()=>{
  expect(ids(await catalog.search(filter({cert:'A-certificate',certValidUntil:'2030-01-01',certAnyStatus:true}),'visible',actors.operator))).toEqual([]);
  expect(ids(await catalog.search(filter({cert:'B-certificate',certValidUntil:'2030-01-01'}),'visible',actors.operator))).toEqual([g.profile]);
 });
 it('C02 preserves both A evidence rows and exact shared captured version',async()=>{
  const c=catalogPublicCompanySchema.parse(await catalog.company(g.profile,'operator',actors.operator)),a=c.verifiedSections.certificates.certificates.filter(c=>c.certificateType?.code==='A-certificate');
  expect(a).toHaveLength(2);expect(a.map(a=>a.expiresOn)).toEqual(['2026-01-02','2029-01-01']);expect(a.every(a=>a.file?.versionId&&a.verified)).toBe(true);
 });
 it('C03 absence declarations never count as held certificates',async()=>{expect(ids(await catalog.search(filter({cert:'ISO 9001',certAnyStatus:true}),'visible',actors.operator))).toEqual([]);});
 it('P01 has exact seven maps and rejects a stale map atomically',async()=>{
  expect((await pool.query('select count(*)::int n from catalog_projection_section where profile_id=$1',[g.profile])).rows[0].n).toBe(7);
  const before=(await pool.query('select * from catalog_projection_section where profile_id=$1 order by kind',[g.profile])).rows;
  const client=await pool.connect();try{await client.query('begin');await client.query('delete from catalog_projection_section where profile_id=$1 and kind=\'products\'',[g.profile]);await expect(client.query('commit')).rejects.toMatchObject({code:'23514'});await client.query('rollback');}finally{client.release();}
  expect((await pool.query('select * from catalog_projection_section where profile_id=$1 order by kind',[g.profile])).rows).toEqual(before);
 });
 it('P02 a genuine facet SQL failure rolls back writer/header/maps together',async()=>{
  const before=(await pool.query('select to_jsonb(c) as row from catalog_visible c where profile_id=$1',[g.profile])).rows;
  await pool.query("create function catalog_test_fail()returns trigger language plpgsql as $$begin raise exception 'controlled facet write failure' using errcode='23514';end$$;create trigger catalog_test_fail before insert on catalog_profile_facet for each row execute function catalog_test_fail()");
  try{await expect(rebuild()).rejects.toMatchObject({cause:{code:'23514'}});}finally{await pool.query('drop trigger catalog_test_fail on catalog_profile_facet;drop function catalog_test_fail()');}
  expect((await pool.query('select to_jsonb(c) as row from catalog_visible c where profile_id=$1',[g.profile])).rows).toEqual(before);
 });
 it('A01 staff all includes an incomplete draft, public roles do not, director dashboard stays public',async()=>{
  for(const actor of[actors.expert,actors.director]){const page=await catalog.search(filter(),'all',actor);expect(ids(page)).toContain(draft.profile);const c=catalogInternalCompanySchema.parse(await catalog.company(draft.profile,actor.role,actor));expect(c.published).toBeNull();expect(c.verifiedAt).toBeNull();expect(c.selectedSections.some(s=>s.basis==='working')).toBe(true);expect(c).not.toHaveProperty('tier');}
  expect(ids(await catalog.search(filter(),'visible',actors.observer))).not.toContain(draft.profile);
  const overview=await catalog.dashboard(filter(),actors.director);
  expect(overview.total).toBe(1);
  const selected=filter({register:'published'}), visible=await catalog.search(selected,'all',actors.director);
  expect(visible.total).toBe(overview.total);expect(ids(visible)).toEqual([g.profile]);
  for(const b of overview.byRegion) expect((await catalog.search(filter({register:'published',region:b.region}),'all',actors.director)).total).toBe(b.count);
  const preview=await delivery.preview(actors.director,selected);
  expect(preview.profileCount).toBe(visible.total);expect(preview.selectionBasis).toBe('visible_verified_products');
 });
 it('A01b Abai 13.11 #26: expert and director read the full unpublished profile; operator and observer get 404',async()=>{
  for(const role of['expert','director'] as const){
   const response=await http.get('/api/v1/catalog/companies/'+draft.profile,role);expect(response.status).toBe(200);
   const c=catalogInternalCompanySchema.parse(await response.json());expect(c.published).toBeNull();
   const main=c.selectedSections.find(s=>s.kind==='main_information')!;expect(main.basis).not.toBe('missing');expect(main.data).not.toBeNull();
  }
  for(const role of['operator','observer'] as const){
   const response=await http.get('/api/v1/catalog/companies/'+draft.profile,role);expect(response.status).toBe(404);
   expect(JSON.stringify(await response.json())).not.toContain('selectedSections');
   await expect(catalog.company(draft.profile,role,actors[role])).rejects.toMatchObject({status:404});
  }
 });
 it('A01c REV-04: IMBC roles filter the catalogue by profile status; operator and observer are refused',async()=>{
  const status=(await pool.query('select status from manufacturer_profile where id=$1',[draft.profile])).rows[0].status as string;
  const bucket=status==='submitted'||status==='under_review'?'under_review':status;
  for(const actor of[actors.expert,actors.director,actors.administrator]){
   const own=await catalog.search(filter({profileStatus:bucket}),'all',actor);expect(ids(own)).toContain(draft.profile);expect(ids(own)).not.toContain(g.profile);
   const verified=await catalog.search(filter({profileStatus:'verified,pending_changes'}),'all',actor);expect(ids(verified)).toContain(g.profile);expect(ids(verified)).not.toContain(draft.profile);
  }
  for(const actor of[actors.operator,actors.observer]){
   await expect(catalog.search(filter({profileStatus:'draft'}),'visible',actor)).rejects.toMatchObject({status:403});
   expect((await http.get('/api/v1/catalog/search?profileStatus=draft',actor.role)).status).toBe(403);
  }
  await expect(delivery.preview(actors.operator,filter({profileStatus:'verified'}))).rejects.toMatchObject({status:403});
  await expect(delivery.preview(actors.expert,filter({profileStatus:'verified'}))).resolves.toMatchObject({contractVersion:2});
 });
 it('A02 stale blocked actor is denied before reads and storage IO',async()=>{
  const before={...storageCalls};await pool.query("update user_accounts set state='blocked' where id=$1",[actors.operator.id]);
  try{await expect(catalog.search(filter(),'visible',actors.operator)).rejects.toMatchObject({status:403});await expect(delivery.export(actors.operator,filter(),'csv')).rejects.toMatchObject({status:403});}finally{await pool.query("update user_accounts set state='active' where id=$1",[actors.operator.id]);}
  expect(storageCalls).toEqual(before);
 });
 it('A04 observer deep schema/JSON omits focal and qualifiers but retains normal products and company phone',async()=>{
  const c=catalogObserverCompanySchema.parse(await catalog.company(g.profile,'observer',actors.observer)),raw=JSON.stringify(c);
  expect(raw).not.toContain('Focal person');expect(raw).not.toContain('focalPoint');expect(raw).not.toContain('tier3Products');expect(c.verifiedSections.products.lines).toHaveLength(2);expect(c.companyPhone).toBe('+7 777 111 2233');expect(Object.keys(c.verifiedSections)).toHaveLength(7);
 });
 it('OPR-03 «e-Ondiris» matches the e-Ondiris registry mark of the visible projection, both values split the same population',async()=>{
  const total=(await catalog.search(filter(),'visible',actors.operator)).total;
  const yes=await catalog.search(filter({eondiris:'yes'}),'visible',actors.operator),no=await catalog.search(filter({eondiris:'no'}),'visible',actors.operator);
  expect(ids(yes)).toEqual(ids(await catalog.search(filter({unifiedRegister:true}),'visible',actors.operator)));
  expect(ids(no)).toEqual(ids(await catalog.search(filter({unifiedRegister:false}),'visible',actors.operator)));
  expect(yes.total+no.total).toBe(total);
 });
 it('OPR-02 «Регион не указан» selects visible profiles without a site region, the same count the dashboard reports',async()=>{
  const d=await catalog.dashboard(filter(),actors.director),none=await catalog.search(filter({region:'none'}),'visible',actors.operator);
  expect(none.total).toBe(d.unknownRegionCount);
  const coded=d.byRegion[0]?.region;
  if(coded){const both=await catalog.search(filter({region:`none,${coded}`}),'visible',actors.operator),one=await catalog.search(filter({region:coded}),'visible',actors.operator);
   expect(both.total).toBe(one.total+none.total);}
 });
 it('Q02 page beyond last retains exact total and empty items',async()=>{const p=await catalog.search(filter({page:99}),'visible',actors.operator);expect(p.items).toEqual([]);expect(p.total).toBe(1);});
 it('D01 every region drilldown keeps the same distinct population under other filters',async()=>{const f=filter({group:'A'}),d=await catalog.dashboard(f,actors.director);for(const b of d.byRegion){const p=await catalog.search(filter({...f,region:b.region}),'visible',actors.operator);expect(p.total).toBe(b.count);}expect(d.byRegion.reduce((n,b)=>n+b.count,0)).toBe(2);expect(d.total).toBe(1);});
 it('QA-13/14 localizes the same verified product selection and repeats its primary company name for every product',async()=>{
  const lang='ru', column=(name:typeof CATALOG_EXPORT_COLUMNS[number])=>CATALOG_EXPORT_COLUMNS.indexOf(name)+1;
  const expectedUnit=(await pool.query("select t.name from dictionary_entry_translation t join product_line l on l.capacity_unit_id=t.dictionary_entry_id where l.id=$1 and t.language=$2",[g.rows.product_line!.id,lang])).rows[0].name;
  const csv=await delivery.export(actors.operator,filter(),'csv',undefined,lang);
  const text=(await readStream(csv.stream)).toString('utf8');await csv.settled;
  const xlsx=await delivery.export(actors.operator,filter(),'xlsx',undefined,lang);
  const book=new ExcelJS.Workbook();await book.xlsx.load(await readStream(xlsx.stream) as never);await xlsx.settled;
  const sheet=book.worksheets[0]!;
  expect(sheet.actualRowCount).toBe(3);expect(text.split('\r\n').filter(Boolean)).toHaveLength(3);
  expect(sheet.getCell(1,column('bin')).value).toBe('БИН');expect(text).toContain('"БИН"');expect(text).toContain(expectedUnit);
  for(let r=2;r<=3;r++){
   expect(sheet.getCell(r,column('company_legal_name')).value).toBeTruthy();
   expect(text).toContain(String(sheet.getCell(r,column('company_legal_name')).value));
   expect(String(sheet.getCell(r,column('production_capacity')).value)).toContain(expectedUnit);
  }
 });
 it('E01 standard35 product cardinality and supplied English blank preserve source capacity',async()=>{
  const receipt=await delivery.export(actors.operator,filter(),'csv'),csv=(await readStream(receipt.stream)).toString('utf8');await receipt.settled;
  expect(receipt.rowCount).toBe(2);expect(CATALOG_EXPORT_COLUMNS).toHaveLength(36);expect(csv.charCodeAt(0)).toBe(0xfeff);expect(csv.split('\r\n')).toHaveLength(4);expect(csv).toContain('9007199254740993');expect(csv).toContain("'=formula");
  const prepared=await delivery.preview(actors.director,filter());expect(prepared.rowCount).toBe(2);expect(prepared.selectionBasis).toBe('internal_matched_profiles_verified_products');
  const facts=await catalogPolicySnapshot(db,tx=>delivery.prepareExport(tx,actors.operator,filter(),'visible','same-product'));
  expect(facts.rows).toHaveLength(2);expect(facts.rows.map(r=>r[CATALOG_EXPORT_COLUMNS.indexOf('production_address')]).sort()).toEqual(['Factory street','catalog_R1dup'].sort());
  for(const row of facts.rows){for(const code of ['catalog_kpved_001','catalog_kpved_002','catalog_kpved_003'])expect(row[CATALOG_EXPORT_COLUMNS.indexOf('kpved_codes')]).toContain(code);expect(String(row[CATALOG_EXPORT_COLUMNS.indexOf('certificates')])).toContain('2030-01-01');expect(String(row[CATALOG_EXPORT_COLUMNS.indexOf('certificates')])).toContain('2029-01-01');expect(String(row[CATALOG_EXPORT_COLUMNS.indexOf('certificates')])).not.toContain('2026-01-02');}
 });
 it('E02 real XLSX uses TEXT codes, date cells and metadata version2',async()=>{
  const receipt=await delivery.export(actors.operator,filter(),'xlsx'),workbook=new ExcelJS.Workbook();await workbook.xlsx.load(await readStream(receipt.stream) as never);await receipt.settled;
  const sheet=workbook.getWorksheet('Manufacturers')!;expect(sheet.columnCount).toBe(36);expect(sheet.rowCount).toBe(3);expect(typeof sheet.getCell('A2').value).toBe('string');expect(sheet.getCell('AH2').value).toBeInstanceOf(Date);expect(workbook.getWorksheet('Metadata')!.getCell('B1').value).toBe('2');expect(receipt.contractVersion).toBe(2);
 });
 it.each(['=1','+1','-1','−1','@A','\n=1'])('E02 formula-leading %j becomes literal in both formats',async value=>{expect(literalSpreadsheetText(value)).toBe("'"+value);const csv=catalogCsv([[value]]).toString('utf8');expect(csv).toContain("'"+value);const workbook=new ExcelJS.Workbook();await workbook.xlsx.load(await catalogXlsx([[value]],{snapshotTime:new Date().toISOString(),filters:{}}) as never);expect(workbook.getWorksheet('Manufacturers')!.getCell('A2').value).toBe("'"+value);});
 it('E02 observer gets and audits a scoped PDF but export HTTP is denied',async()=>{
  const response=await http.get('/api/v1/catalog/companies/'+g.profile+'/pdf','observer');expect(response.status).toBe(200);const bytes=Buffer.from(await response.arrayBuffer());expect(bytes.subarray(0,4).toString()).toBe('%PDF');
  const denied=await http.send('POST','/api/v1/catalog/exports','observer',{format:'csv',filters:{}});expect(denied.status).toBe(403);
  writeFileSync(nativeArtifactPath('observer-company.pdf'),bytes,{flag:'wx',mode:0o600});
  const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');const task=getDocument({data:new Uint8Array(bytes),useSystemFonts:false});const pdf=await task.promise;let text='';
  try{for(let n=1;n<=pdf.numPages;n++){const page=await pdf.getPage(n),content=await page.getTextContent();expect(content.items.length).toBeGreaterThan(20);text+=content.items.flatMap(i=>'str'in i?[i.str]:[]).join(' ');}}finally{await task.destroy();}
  // OPR-13: prototype layout — header and footer on every page, the five sections in order, no focal point or Tier 3 for the observer.
  const flat=text.replace(/\s+/g,' ');expect(pdf.numPages).toBe(4);expect(flat.match(/Manufacturer profile/g)).toHaveLength(4);expect(flat.match(/IMBC/g)?.length).toBeGreaterThanOrEqual(4);expect(flat).toContain('Page 4 of 4');
  const order=['Company information','Production','Products','Documents','Contacts'].map(title=>flat.indexOf(title));expect(order.every(at=>at>=0)).toBe(true);expect([...order].sort((a,b)=>a-b)).toEqual(order);
  expect(text).not.toContain('Focal point');expect(text).not.toContain('Tier 3 products');expect(text).not.toContain('Focal person');expect(text).not.toContain('tier3Products');expect(text).not.toMatch(/\b[0-9a-f]{8,}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i);expect(text).toContain('Второе изделие');writeNativeArtifact('observer-pdf-extracted.txt',text);
  const audit=(await pool.query(`select organization_id,action,object_type,object_id,outcome,diff,at is not null as timestamped
    from audit_entries where user_id=$1 and object_type='manufacturer_profile' and object_id=$2
    and action in ('file.downloaded','company_page_opened') order by at,id`,[actors.observer.id,g.profile])).rows;
  expect(audit).toContainEqual({organization_id:actors.observer.organizationId,action:'file.downloaded',
    object_type:'manufacturer_profile',object_id:g.profile,outcome:'ok',diff:null,timestamped:true});
  expect(audit.filter(row=>row.action==='file.downloaded')).toHaveLength(1);
 });
 it('audits an operator PDF GET separately from the page read, but does not count HEAD or unavailable PDFs as downloads',async()=>{
  const actor=actors.operator,url='/api/v1/catalog/companies/'+g.profile,path=url+'/pdf';
  const counts=async()=>(await pool.query(`select
    count(*) filter(where action='file.downloaded')::int as downloads,
    count(*) filter(where action='company_page_opened')::int as visits
    from audit_entries where user_id=$1 and object_type='manufacturer_profile'`,[actor.id])).rows[0];
  const before=await counts();
  const head=await fetch(http.base+path,{method:'HEAD',headers:{cookie:'imbc-session=operator'}});
  expect(head.status).toBe(200);expect(head.headers.get('content-type')).toBe('application/pdf');expect(await head.text()).toBe('');
  expect((await http.get('/api/v1/catalog/companies/'+draft.profile+'/pdf','operator')).status).toBe(404);
  expect(await counts()).toEqual(before);
  const page=await http.get(url,'operator');expect(page.status).toBe(200);await page.json();
  expect(await counts()).toEqual({downloads:before.downloads,visits:before.visits+1});
  const pdf=await http.get(path,'operator');expect(pdf.status).toBe(200);expect(Buffer.from(await pdf.arrayBuffer()).subarray(0,4).toString()).toBe('%PDF');
  const after={downloads:before.downloads+1,visits:before.visits+1};
  expect(await counts()).toEqual(after);

  const policy=await pool.query("update policy_rule set effect='deny' where role='operator' and action='catalog.search' and effect='allow' returning id");
  try{
   expect(policy.rowCount).toBeGreaterThan(0);
   const denied=await http.get(path,'operator');expect(denied.status).toBe(403);expect(denied.headers.get('content-disposition')).toBeNull();
   expect(await counts()).toEqual(after);
   expect((await pool.query(`select 1 from audit_entries where user_id=$1 and action='catalog.search' and outcome='denied'
     and object_type='route' and object_id='/v1/catalog/companies/:profileId/pdf'`,[actor.id])).rowCount).toBe(1);
  }finally{
   if(policy.rows.length)await pool.query("update policy_rule set effect='allow' where id=any($1::uuid[])",[policy.rows.map(row=>row.id)]);
  }
 });
 it('E03 separate authenticated org pull ignores UI cookie, returns wider7 and revoke removes access',async()=>{
  const credential=await pull.issue(actors.administrator,actors.operator.organizationId,null,undefined,undefined,'198.51.100.3'),key=String(credential.key),url=http.base+'/api/v1/pull/catalog';
  // A Pull key can read the public catalog but never the portal's personal activity filter, even with a browser cookie.
  const privateSelection=await fetch(url+'?work=notes',{headers:{authorization:'Bearer '+key,cookie:'imbc-session=operator'}});
  expect(privateSelection.status).toBe(403);
  const response=await fetch(url,{headers:{authorization:'Bearer '+key,cookie:'imbc-session=administrator'}});expect(response.status).toBe(200);const body=catalogPullPageSchema.parse(await response.json());expect(body.total).toBe(1);expect(Object.keys(body.items[0]!.verifiedSections)).toHaveLength(7);expect(JSON.stringify(body)).not.toContain('selectedSections');
  await pull.revoke(actors.administrator,actors.operator.organizationId,String(credential.id),undefined,'198.51.100.4');expect((await fetch(url,{headers:{authorization:'Bearer '+key}})).status).toBe(401);
  const audit = (await pool.query(`select action,outcome,host(ip) ip,user_id,organization_id,c.actor_name,c.actor_role,c.organization_name,a.diff
    from audit_entries a left join audit_event_actor_context c on c.event_id=a.id where object_type='api_access' and object_id=$1 order by at`,[credential.id])).rows;
  expect(audit.map(({action,outcome})=>[action,outcome])).toEqual([
    ['pull_api.issued','ok'], ['pull_api.use','denied'], ['pull_api.use','ok'], ['pull_api.revoked','ok'], ['pull_api.use','denied'],
  ]);
  for(const row of audit) expect(row.organization_id).toBe(actors.operator.organizationId);
  expect(audit[0]).toMatchObject({user_id:actors.administrator.id,actor_role:'administrator', actor_name:expect.any(String),organization_name:expect.any(String),ip:'198.51.100.3'});
  expect(audit[3]).toMatchObject({user_id:actors.administrator.id,actor_role:'administrator',ip:'198.51.100.4'});
  expect(audit[4]).toMatchObject({user_id:null,ip:expect.any(String),diff:{route:'/v1/pull/catalog'}});
  expect(JSON.stringify(audit)).not.toContain(key);
 });
 it('ADM-03 publication filter is checked by the server and restricted to administrators', async () => {
  const unpublished = await http.get('/api/v1/catalog/search?register=unpublished','administrator');
  expect(unpublished.status).toBe(200);
  expect(await unpublished.json()).toMatchObject({ view:'internal',items:expect.arrayContaining([
    expect.objectContaining({profileId:draft.profile,published:false}),
  ]) });
  const published = await http.get('/api/v1/catalog/search?register=published','administrator');
  expect(published.status).toBe(200);
  expect(await published.json()).toMatchObject({ view:'public',items:expect.arrayContaining([
    expect.objectContaining({profileId:g.profile}),
  ]) });
  for(const actor of ['expert','operator','observer','director'] as const)
    expect((await http.get('/api/v1/catalog/search?register=unpublished',actor)).status).toBe(403);
 });
 it('P2-09 «Показать неактивные» выключен: профиль без статуса обновления во внутреннем реестре остаётся, unresponsive уходит', async () => {
  const before=(await pool.query<{update_status:string|null}>('select update_status from manufacturer_profile where id=$1',[draft.profile])).rows[0]!.update_status;
  await pool.query('update manufacturer_profile set update_status=null where id=$1',[draft.profile]);
  try{
   for(const actor of ['administrator','director'] as const){
    const off=await http.get('/api/v1/catalog/search?updateStatus=active,outdated&pageSize=100',actor);
    expect(off.status).toBe(200);
    expect(((await off.json()) as {items:{profileId:string}[]}).items.map(row=>row.profileId)).toContain(draft.profile);
    const gone=await http.get('/api/v1/catalog/search?updateStatus=unresponsive&pageSize=100',actor);
    expect(((await gone.json()) as {items:{profileId:string}[]}).items.map(row=>row.profileId)).not.toContain(draft.profile);
   }
  }finally{
   await pool.query('update manufacturer_profile set update_status=$2 where id=$1',[draft.profile,before]);
  }
 });
 it('N01 restricted runtime cannot inject raw map/card values',async()=>{await expect(app.query("update catalog_visible set card='{}' where profile_id=$1",[g.profile])).rejects.toMatchObject({code:'42501'});await expect(app.query('delete from catalog_projection_section where profile_id=$1',[g.profile])).rejects.toMatchObject({code:'42501'});});
 const waitFor=async(predicate:()=>Promise<boolean>)=>{for(let i=0;i<150;i++){if(await predicate())return;await new Promise(r=>setTimeout(r,10));}throw new Error('Causal barrier not reached');};
 const deferred=()=>{let resolve!:()=>void;const promise=new Promise<void>(r=>{resolve=r;});return {promise,resolve};};
 it('A02 policy writer committed before waited reader snapshot is freshly denied',async()=>{
  const writer=await pool.connect();let read:Promise<unknown>|undefined;
  try{await writer.query('begin');await writer.query("update policy_rule set effect='deny' where role='operator' and action='catalog.search'");
   read=catalog.search(filter(),'visible',actors.operator).then(()=>({allowed:true}),e=>({status:e.getStatus?.()}));
   await waitFor(async()=>!!(await pool.query("select 1 from pg_stat_activity where usename=$1 and wait_event='advisory'",[role])).rowCount);
   await writer.query('commit');expect(await read).toEqual({status:403});
  }finally{await writer.query('rollback');writer.release();await pool.query("update policy_rule set effect='allow' where role='operator' and action='catalog.search'");await read;}
 });
 it('A02 a policy writer waits for an authorized snapshot and next request denies',async()=>{
  const entered=deferred(),leave=deferred();const read=catalogPolicySnapshot(db,async tx=>{await authorizeCatalogReader(tx,actors.operator,'catalog.search');entered.resolve();await leave.promise;return (await policyForTransaction(tx)).can('operator','catalog.search');});
  await entered.promise;const writer=await pool.connect(),writerPid=(await writer.query('select pg_backend_pid() as id')).rows[0].id;let change:Promise<pg.QueryResult>|undefined;
  try{await writer.query('begin');change=writer.query("update policy_rule set effect='deny' where role='operator' and action='catalog.search'");
   await waitFor(async()=>!!(await pool.query("select 1 from pg_stat_activity where pid=$1 and wait_event='advisory'",[writerPid])).rowCount);
  }finally{leave.resolve();expect(await read).toBe('visible');await change;await writer.query('commit');writer.release();}
  try{await expect(catalog.search(filter(),'visible',actors.operator)).rejects.toMatchObject({status:403});}finally{await pool.query("update policy_rule set effect='allow' where role='operator' and action='catalog.search'");}
 });
 it('A02 policy snapshot SQL/error unwinds session locks and returns reusable connection',async()=>{
  await expect(catalogPolicySnapshot(db,async tx=>{await tx.execute((await import('drizzle-orm')).sql`select 1/0`);})).rejects.toMatchObject({cause:{code:'22012'}});
  expect((await pool.query("select count(*)::int n from pg_locks l join pg_stat_activity a on a.pid=l.pid where a.usename=$1 and l.locktype='advisory' and l.classid=19761118 and l.objid=40",[role])).rows[0].n).toBe(0);
  expect((await catalog.search(filter(),'visible',actors.operator)).total).toBe(1);
 });
 it('N01 current40 demo creates only drafts, preserves genuine graph and replay stable identities',async()=>{
  const before=(await pool.query('select to_jsonb(c) as row from catalog_visible c where profile_id=$1',[g.profile])).rows;
  await seedDemo(pool);const first=(await pool.query("select p.id,o.bin,p.status,p.verified_at from manufacturer_profile p join organizations o on o.id=p.organization_id where o.bin like '2401%' order by o.bin")).rows;
  expect(first.length).toBeGreaterThan(0);expect(first.every(p=>p.status==='draft'&&p.verified_at===null)).toBe(true);await seedDemo(pool);
  expect((await pool.query("select p.id,o.bin,p.status,p.verified_at from manufacturer_profile p join organizations o on o.id=p.organization_id where o.bin like '2401%' order by o.bin")).rows).toEqual(first);
  expect((await pool.query('select to_jsonb(c) as row from catalog_visible c where profile_id=$1',[g.profile])).rows).toEqual(before);
  expect((await catalog.search(filter(),'visible',actors.operator)).total).toBe(1);
 });
 it('G02 working Main region/address remains private and staff current graph reads it',async()=>{
  const core=new ProfileSectionsService(pool,new AuditService(w.db),submissionHandlers()),current=ownMainInformationSchema.parse(await core.read(g.actor,'main_information'));
  const data={...current.data.editable,website:'https://pending-change.local',sites:current.data.editable.sites.map((s,i)=>i===0?{...s,address:'PENDING SECRET ADDRESS'}:s)};
  await core.save(g.actor,'main_information',{editVersion:current.editVersion,data});
  const operator=catalogPublicCompanySchema.parse(await catalog.company(g.profile,'operator',actors.operator)),internal=catalogInternalCompanySchema.parse(await catalog.company(g.profile,'expert',actors.expert));
  expect(JSON.stringify(operator)).not.toContain('PENDING SECRET ADDRESS');expect(JSON.stringify(internal)).toContain('PENDING SECRET ADDRESS');
  const receipt=await delivery.export(actors.operator,filter(),'csv');expect(receipt.rowCount).toBe(2);expect((await readStream(receipt.stream)).toString()).not.toContain('PENDING SECRET ADDRESS');await receipt.settled;
 });

 it('C04 generic public file HTTP opens only capturedv1 while latestv2 is refused before IO',async()=>{
  const company=catalogPublicCompanySchema.parse(await catalog.company(g.profile,'operator',actors.operator));
  const file=company.verifiedSections.certificates.certificates.find(c=>!c.notHeld)!.file!;
  const v=(await pool.query('select * from file_version where id=$1',[file.versionId])).rows[0];
  await pool.query('insert into file_version(file_object_id,version_number,original_name,byte_size,declared_media_type,detected_media_type,checksum,storage_key,storage_verified_at,uploaded_by)values($1,2,$2,$3,$4,$5,$6,$7,current_timestamp,$8)',[file.fileId,'pending-latest.pdf',v.byte_size,v.declared_media_type,v.detected_media_type,v.checksum,randomUUID(),g.actor.id]);
  await files.describe({user:actors.operator,sessionId:randomUUID(),mfaPassed:true,responsibilityAccepted:true},file.fileId,1,null);
  const before=storageCalls.get,response=await http.get('/api/v1/files/'+file.fileId+'/content?version=1','operator');expect(response.status).toBe(200);const bytes=Buffer.from(await response.arrayBuffer());expect(bytes.length).toBe(Number(v.byte_size));expect(createHash('sha256').update(bytes).digest('hex')).toBe(v.checksum);expect(storageCalls.get).toBe(before+1);
  const rejected=await http.get('/api/v1/files/'+file.fileId+'/content?version=2','operator');expect(rejected.status).toBe(404);expect(storageCalls.get).toBe(before+1);
  const next=catalogPublicCompanySchema.parse(await catalog.company(g.profile,'operator',actors.operator));expect(next.verifiedSections.certificates.certificates.find(c=>c.identityId===company.verifiedSections.certificates.certificates.find(c=>!c.notHeld)!.identityId)!.file!.versionId).toBe(file.versionId);
 });
 it('C05 storage availability fact loss preserves certificate evidence/dates but denies file IO, then recovers',async()=>{
  const company=catalogPublicCompanySchema.parse(await catalog.company(g.profile,'operator',actors.operator)),certificate=company.verifiedSections.certificates.certificates.find(c=>!c.notHeld)!,file=certificate.file!;
  const old=(await pool.query('select storage_verified_at from file_version where id=$1',[file.versionId])).rows[0].storage_verified_at;
  await pool.query('update file_version set storage_verified_at=null where id=$1',[file.versionId]);
  try{const current=catalogPublicCompanySchema.parse(await catalog.company(g.profile,'operator',actors.operator)),c=current.verifiedSections.certificates.certificates.find(c=>c.identityId===certificate.identityId)!;
    expect(c.verified).toBe(true);expect(c.expiresOn).toBe(certificate.expiresOn);expect(c.file!.versionId).toBe(file.versionId);expect(c.file!.contentAvailable).toBe(false);expect(c.file!.canDownload).toBe(false);
    const before=storageCalls.get;expect((await http.get('/api/v1/files/'+file.fileId+'/content?version=1','observer')).status).toBe(409);expect(storageCalls.get).toBe(before);
  }finally{await pool.query('update file_version set storage_verified_at=$1 where id=$2',[old,file.versionId]);}
  expect((await http.get('/api/v1/files/'+file.fileId+'/content?version=1','observer')).status).toBe(200);
 });
 it('E02 one-off output has no stored receipt or private storage writes and keeps authority until stream consumption',async()=>{
  const receipts=(await pool.query('select count(*)::int n from export_files')).rows[0].n,before={...storageCalls},out=await delivery.export(actors.operator,filter(),'csv');
  expect(out.rowCount).toBe(2);expect(storageCalls).toEqual(before);expect((await pool.query('select count(*)::int n from export_files')).rows[0].n).toBe(receipts);
  expect((await pool.query("select count(*)::int n from pg_locks l join pg_stat_activity a on a.pid=l.pid where a.usename=$1 and l.locktype='advisory' and l.classid=19761118 and l.objid=40",[role])).rows[0].n).toBeGreaterThan(0);
  expect((await readStream(out.stream)).subarray(0,3).toString('hex')).toBe('efbbbf');await out.settled;
  expect((await pool.query("select count(*)::int n from pg_locks l join pg_stat_activity a on a.pid=l.pid where a.usename=$1 and l.locktype='advisory' and l.classid=19761118 and l.objid=40",[role])).rows[0].n).toBe(0);
 });

 it('E03 credential-only pull GET and HEAD verify exact captured bytes; latest and revoked key never reach storage',async()=>{
  const credential=await pull.issue(actors.administrator,actors.operator.organizationId,null),authorization='Bearer '+String(credential.key);
  const company=catalogPublicCompanySchema.parse(await pull.company(authorization,g.profile)),file=company.verifiedSections.certificates.certificates.find(c=>!c.notHeld)!.file!,before=storageCalls.get;
  const url=http.base+'/api/v1/pull/catalog/files/'+file.fileId+'/content?version=1';
  const get=await fetch(url,{headers:{authorization}});expect(get.status).toBe(200);const bytes=Buffer.from(await get.arrayBuffer());expect(bytes.subarray(0,4).toString()).toBe('%PDF');
  const head=await fetch(url,{method:'HEAD',headers:{authorization}});expect(head.status).toBe(200);expect((await head.arrayBuffer()).byteLength).toBe(0);expect(Number(head.headers.get('content-length'))).toBe(bytes.length);
  expect((await fetch(url.replace('version=1','version=2'),{headers:{authorization}})).status).toBe(404);expect(storageCalls.get).toBe(before+2);
  await pull.revoke(actors.administrator,actors.operator.organizationId,String(credential.id));expect((await fetch(url,{headers:{authorization}})).status).toBe(401);expect(storageCalls.get).toBe(before+2);
 });
 it('A02 actor disable waits while byte verification is held; next read denies before IO',async()=>{
  const company=catalogPublicCompanySchema.parse(await catalog.company(g.profile,'operator',actors.operator)),file=company.verifiedSections.certificates.certificates.find(c=>!c.notHeld)!.file!,entered=deferred(),leave=deferred();
  storageBarrier=async()=>{entered.resolve();await leave.promise;};
  const auth={user:actors.operator,sessionId:randomUUID(),mfaPassed:true,responsibilityAccepted:true},read=files.open(auth,file.fileId,1,null);await entered.promise;
  const writer=await pool.connect(),pid=(await writer.query('select pg_backend_pid() pid')).rows[0].pid;let change:Promise<pg.QueryResult>|undefined;
  try{await writer.query('begin');change=writer.query("update user_accounts set state='blocked' where id=$1",[actors.operator.id]);await waitFor(async()=>!!(await pool.query("select 1 from pg_stat_activity where pid=$1 and wait_event_type='Lock'",[pid])).rowCount);
   leave.resolve();const opened=await read;opened.stream.destroy();await change;await writer.query('commit');storageBarrier=undefined;
   const before=storageCalls.get;await expect(files.describe(auth,file.fileId,1,null)).rejects.toMatchObject({status:403});expect(storageCalls.get).toBe(before);
  }finally{leave.resolve();storageBarrier=undefined;await writer.query('rollback');writer.release();await pool.query("update user_accounts set state='active' where id=$1",[actors.operator.id]);}
 });
 it('E03 held credential read keeps revoke serialized and following request freshly denies',async()=>{
  const credential=await pull.issue(actors.administrator,actors.operator.organizationId,null),authorization='Bearer '+String(credential.key),entered=deferred(),leave=deferred(),original=catalog.publicCompany.bind(catalog);
  const held=vi.spyOn(catalog,'publicCompany').mockImplementation(async(...args)=>{entered.resolve();await leave.promise;return original(...args);});
  const read=pull.company(authorization,g.profile);await entered.promise;let revoked=false;const revoke=pull.revoke(actors.administrator,actors.operator.organizationId,String(credential.id)).then(r=>{revoked=true;return r;});
  try{await waitFor(async()=>!!(await pool.query("select 1 from pg_stat_activity where usename=$1 and wait_event_type='Lock' and cardinality(pg_blocking_pids(pid))>0",[role])).rowCount);expect(revoked).toBe(false);leave.resolve();catalogPublicCompanySchema.parse(await read);await revoke;}
  finally{leave.resolve();held.mockRestore();}
  await expect(pull.company(authorization,g.profile)).rejects.toMatchObject({status:401});
 });
 it('A02 aborted held private read releases reservation and authority locks only after getter settles',async()=>{
  const company=catalogPublicCompanySchema.parse(await catalog.company(g.profile,'operator',actors.operator)),file=company.verifiedSections.certificates.certificates.find(c=>!c.notHeld)!.file!,entered=deferred(),leave=deferred(),abort=new AbortController();
  storageBarrier=async()=>{entered.resolve();await leave.promise;};const auth={user:actors.operator,sessionId:randomUUID(),mfaPassed:true,responsibilityAccepted:true};
  const read=files.open(auth,file.fileId,1,null,abort.signal).then(()=>({ok:true}),e=>({status:e.getStatus?.()}));await entered.promise;abort.abort();
  expect((await pool.query("select count(*)::int n from pg_locks l join pg_stat_activity a on a.pid=l.pid where a.usename=$1 and l.locktype='advisory' and l.classid=19761118 and l.objid=40",[role])).rows[0].n).toBeGreaterThan(0);
  leave.resolve();expect(await read).toEqual({status:503});storageBarrier=undefined;
  expect((await pool.query("select count(*)::int n from pg_locks l join pg_stat_activity a on a.pid=l.pid where a.usename=$1 and l.locktype='advisory' and l.classid=19761118 and l.objid=40",[role])).rows[0].n).toBe(0);
  const recovered=await files.open(auth,file.fileId,1,null);recovered.stream.destroy();
 });
 for(const mutation of ['INSERT','UPDATE','DELETE','TRUNCATE'])it('A02 all policy '+mutation+' writers wait for an owned authority snapshot and rollback cleanly',async()=>{
  const entered=deferred(),leave=deferred(),read=catalogPolicySnapshot(db,async tx=>{const auth=await authorizeCatalogReader(tx,actors.operator,'catalog.search');entered.resolve();await leave.promise;return auth.scope;});await entered.promise;
  const writer=await pool.connect(),pid=(await writer.query('select pg_backend_pid() pid')).rows[0].pid;let change:Promise<pg.QueryResult>|undefined;
  const statements:Record<string,string>={INSERT:"insert into policy_rule(role,data_class,action,condition,effect)values('operator','a_register','catalog.focus.test','none','deny')",UPDATE:"update policy_rule set effect='deny' where role='operator' and action='catalog.search'",DELETE:"delete from policy_rule where role='operator' and action='catalog.search'",TRUNCATE:'truncate policy_rule'};
  try{await writer.query('begin');change=writer.query(statements[mutation]!);await waitFor(async()=>!!(await pool.query("select 1 from pg_stat_activity where pid=$1 and wait_event_type='Lock'",[pid])).rowCount);leave.resolve();expect(await read).toBe('visible');await change;await writer.query('rollback');}
  finally{leave.resolve();await writer.query('rollback');writer.release();}
  expect((await catalog.search(filter(),'visible',actors.operator)).total).toBe(1);
 });
 it('A03 pending Class C diligence text changes no public company or observer PDF bytes',async()=>{
  const before=catalogPublicCompanySchema.parse(await catalog.company(g.profile,'operator',actors.operator));
  const diligence=new DiligenceService(pool,new AuditService(w.db)),current=await diligence.read({actor:w.expert},g.profile),oldComment=current.record!.comment;
  await diligence.override({actor:w.expert},g.profile,{result:'green',comment:'CLASS C SENTINEL 19761118',reportFileId:null,expectedUpdatedAt:current.record!.updatedAt});
  try{const after=catalogPublicCompanySchema.parse(await catalog.company(g.profile,'operator',actors.operator));expect(after).toEqual(before);const pdf=await delivery.pdf(actors.observer,g.profile);const task=(await import('pdfjs-dist/legacy/build/pdf.mjs')).getDocument({data:new Uint8Array(pdf.body),disableFontFace:true});const document=await task.promise;let text='';try{for(let i=1;i<=document.numPages;i++){const page=await document.getPage(i);text+=(await page.getTextContent()).items.map(item=>'str' in item?item.str:'').join(' ');}}finally{await task.destroy();}expect(text).not.toContain('CLASS C SENTINEL');}
  finally{const changed=await diligence.read({actor:w.expert},g.profile);await diligence.override({actor:w.expert},g.profile,{result:'green',comment:oldComment,reportFileId:null,expectedUpdatedAt:changed.record!.updatedAt});}
 });
 it('Q01 verified date upper bound is half-open in Almaty and preserves last microsecond',async()=>{
  const original=(await pool.query('select verified_at from manufacturer_profile where id=$1',[g.profile])).rows[0].verified_at;
  try{await pool.query("update manufacturer_profile set verified_at='2026-11-18 18:59:59.999999+00' where id=$1",[g.profile]);await pool.query("update catalog_visible set verified_at='2026-11-18 18:59:59.999999+00' where profile_id=$1",[g.profile]);expect((await catalog.search(filter({verifiedFrom:'2026-11-18',verifiedTo:'2026-11-18'}),'visible',actors.operator)).total).toBe(1);
   await pool.query("update manufacturer_profile set verified_at='2026-11-18 19:00:00+00' where id=$1",[g.profile]);await pool.query("update catalog_visible set verified_at='2026-11-18 19:00:00+00' where profile_id=$1",[g.profile]);expect((await catalog.search(filter({verifiedTo:'2026-11-18'}),'visible',actors.operator)).total).toBe(0);expect((await catalog.search(filter({verifiedFrom:'2026-11-19'}),'visible',actors.operator)).total).toBe(1);
  }finally{await pool.query('update manufacturer_profile set verified_at=$1 where id=$2',[original,g.profile]);await pool.query('update catalog_visible set verified_at=$1 where profile_id=$2',[original,g.profile]);}
 });
 it('P03 update status and pending flag come from current profile even without materialized scalar refresh',async()=>{
  const previous=(await pool.query('select update_status,has_pending_changes from manufacturer_profile where id=$1',[g.profile])).rows[0];
  const projection=(await pool.query('select update_status,pending_changes from catalog_visible where profile_id=$1',[g.profile])).rows[0];
  const stale=previous.update_status==='unresponsive'?'active':'unresponsive';
  await pool.query('update catalog_visible set update_status=$1,pending_changes=false where profile_id=$2',[stale,g.profile]);
  await pool.query('update manufacturer_profile set has_pending_changes=true where id=$1',[g.profile]);
  try{const page=await catalog.search(filter({updateStatus:previous.update_status}),'visible',actors.operator);expect(page.total).toBe(1);expect(page.items[0]).toMatchObject({updateStatus:previous.update_status,pendingChanges:true});const company=catalogPublicCompanySchema.parse(await catalog.company(g.profile,'operator',actors.operator));expect(company.updateStatus).toBe(previous.update_status);expect(company.pendingChanges).toBe(true);const dash=await catalog.dashboard(filter({updateStatus:previous.update_status}),actors.director);expect(dash.updateStatus[previous.update_status as keyof typeof dash.updateStatus]).toBe(1);}
  finally{await pool.query('update manufacturer_profile set has_pending_changes=$1 where id=$2',[previous.has_pending_changes,g.profile]);await pool.query('update catalog_visible set update_status=$1,pending_changes=$2 where profile_id=$3',[projection.update_status,projection.pending_changes,g.profile]);}
 });
 it('E01 disabled staff profile.read refuses internal export preview before private selection',async()=>{
  await pool.query("update policy_rule set effect='deny' where role='director' and action='profile.read'");
  try{await expect(delivery.preview(actors.director,filter())).rejects.toMatchObject({status:403});}
  finally{await pool.query("update policy_rule set effect='allow' where role='director' and action='profile.read'");}
 });
 it('A02 current schema denies actorless search and dashboard even with public data present',async()=>{
  await expect(catalog.search(filter(),'visible')).rejects.toMatchObject({status:401});
  await expect(catalog.dashboard(filter())).rejects.toMatchObject({status:401});
  await expect(catalog.company(g.profile,'operator')).rejects.toMatchObject({status:401});
  await expect(catalog.company(g.profile,'operator',actors.observer)).rejects.toMatchObject({status:403});
 });
 it('E02 per-actor streaming capacity denies third request and recovers after cancellation',async()=>{
  const first=await delivery.export(actors.operator,filter(),'csv'),second=await delivery.export(actors.operator,filter(),'csv');
  try{await expect(delivery.export(actors.operator,filter(),'csv')).rejects.toMatchObject({status:503});}
  finally{first.stream.destroy();second.stream.destroy();await Promise.all([expect(first.settled).rejects.toMatchObject({status:503}),expect(second.settled).rejects.toMatchObject({status:503})]);}
  const recovered=await delivery.export(actors.operator,filter(),'csv');expect((await readStream(recovered.stream)).length).toBeGreaterThan(1);await recovered.settled;
 });

 it('E02 HTTP one-off streaming emits exact metadata without persisting an export',async()=>{
  const before=(await pool.query('select count(*)::int n from export_files')).rows[0].n,io={...storageCalls},response=await http.send('POST','/api/v1/catalog/exports','operator',{format:'csv',filters:{}});
  expect(response.status).toBe(201);expect(response.headers.get('x-export-contract-version')).toBe('2');expect(response.headers.get('x-export-row-count')).toBe('2');expect(response.headers.get('x-export-snapshot-time')).toMatch(/T/);
  const bytes=Buffer.from(await response.arrayBuffer());expect(bytes.subarray(0,3).toString('hex')).toBe('efbbbf');expect(storageCalls).toEqual(io);expect((await pool.query('select count(*)::int n from export_files')).rows[0].n).toBe(before);
 });
 it('A02 one-off streaming keeps policy and actor locks through response consumption; next export freshly denies',async()=>{
  const out=await delivery.export(actors.operator,filter(),'csv'),writer=await pool.connect(),pid=(await writer.query('select pg_backend_pid() pid')).rows[0].pid;let change:Promise<pg.QueryResult>|undefined;
  try{await writer.query('begin');change=writer.query("update policy_rule set effect='deny' where role='operator' and action='catalog.export'");await waitFor(async()=>!!(await pool.query("select 1 from pg_stat_activity where pid=$1 and wait_event_type='Lock'",[pid])).rowCount);
   expect((await readStream(out.stream)).length).toBeGreaterThan(0);await out.settled;await change;await writer.query('commit');await expect(delivery.export(actors.operator,filter(),'csv')).rejects.toMatchObject({status:403});
  }finally{out.stream.destroy();await writer.query('rollback');writer.release();await pool.query("update policy_rule set effect='allow' where role='operator' and action='catalog.export'");}
 });
 it('A02 aborted one-off stream releases authority and budget without receipt or orphan bytes',async()=>{
  const auditBefore=(await pool.query("select count(*)::int n from audit_entries where action='catalog.export' and user_id=$1",[actors.operator.id])).rows[0].n;
  const abort=new AbortController(),out=await delivery.export(actors.operator,filter(),'csv',abort.signal);abort.abort();await expect(out.settled).rejects.toMatchObject({status:503});
  expect((await pool.query("select count(*)::int n from audit_entries where action='catalog.export' and user_id=$1",[actors.operator.id])).rows[0].n).toBe(auditBefore);
  expect((await pool.query("select count(*)::int n from pg_locks l join pg_stat_activity a on a.pid=l.pid where a.usename=$1 and l.locktype='advisory' and l.classid=19761118 and l.objid=40",[role])).rows[0].n).toBe(0);
  const recovered=await delivery.export(actors.operator,filter(),'csv');await readStream(recovered.stream);await recovered.settled;
 });
 it('E02 legacy expiry purge skips business/active/foreign keys, handles partial failure and retries idempotently',async()=>{
  const exportBucket='dedicated-export-fixture',business=(await pool.query('select storage_key from file_version limit 1')).rows[0].storage_key,keys={ok:randomUUID(),fail:randomUUID(),foreign:randomUUID(),active:randomUUID()},receipts:string[]=[];
  const add=async(key:string,bucket:string,expired=true)=>{const id=randomUUID();receipts.push(id);await pool.query("insert into export_files(id,owner_id,format,filters,result,row_count,bucket,object_key,sha256,expires_at)values($1,$2,'csv','{}','success',2,$3,$4,$5,current_timestamp+($6::int*interval '1 day'))",[id,actors.operator.id,bucket,key,'0'.repeat(64),expired?-1:1]);return id;};
  const ok=await add(keys.ok,exportBucket),fail=await add(keys.fail,exportBucket),protectedId=await add(business,exportBucket),foreign=await add(keys.foreign,'private-fixture');await add(keys.active,exportBucket,false);await add(keys.active,exportBucket,true);
  const removed:string[]=[];let failOnce=true;const remove=async(bucket:string,key:string)=>{expect(bucket).toBe(exportBucket);if(key===keys.fail&&failOnce){failOnce=false;throw new Error('controlled delete failure');}removed.push(key);};
  try{expect(await purgeLegacyCatalogExports(db,exportBucket,'private-fixture',remove)).toEqual({purged:1,skipped:3,failed:1});expect(removed).toEqual([keys.ok]);expect((await pool.query('select object_key from export_files where id=$1',[ok])).rows[0].object_key).toBeNull();expect((await pool.query('select object_key from export_files where id=$1',[fail])).rows[0].object_key).toBe(keys.fail);
   expect(await purgeLegacyCatalogExports(db,exportBucket,'private-fixture',remove)).toEqual({purged:1,skipped:3,failed:0});expect(removed).toEqual([keys.ok,keys.fail]);expect((await pool.query('select object_key from export_files where id=any($1::uuid[]) order by id',[[protectedId,foreign]])).rows.every(r=>r.object_key!==null)).toBe(true);
   expect(await purgeLegacyCatalogExports(db,'private-fixture','private-fixture',remove)).toEqual({purged:0,skipped:0,failed:0});
  }finally{await pool.query('delete from export_files where id=any($1::uuid[])',[receipts]);}
 });

 it('G01 G03 Q01 two real verified producers prove region distinctness, stable nonblank TN and combined query semantics',async()=>{
  const q=await seedSubmissionProfile(pool),region2=(await pool.query("select id from dictionary_entry where code='catalog_R2'")).rows[0].id;
  await pool.query('update production_site set region_id=$1 where id=$2',[region2,q.rows.production_site!.id]);
  await pool.query("update main_information set legal_name='000123456789',name_en='ImaginaryPipes' where id=$1",[q.rows.main_information!.id]);
  await pool.query("update organizations set bin='000123456789',name='ТОО Киял Кубыр' where id=$1",[q.org]);
  for(const[identityId,rowId,name,tn]of[['00000000-0000-4000-8000-000000000001','ffffffff-ffff-4fff-8fff-fffffffffff0','Blank first',null],['00000000-0000-4000-8000-000000000002','ffffffff-ffff-4fff-8fff-fffffffffff1','Stable second','0012300000']]as const){
   await pool.query('insert into product_line_identity(id,profile_id,organization_id)values($1,$2,$3)',[identityId,q.profile,q.org]);
   await pool.query('insert into product_line(id,section_revision_id,organization_id,identity_id,source,name_en,name_ru,commodity_type_id,tn_ved_code,capacity_quantity,capacity_unit_id,production_site_identity_id,position_in_list)select $1,section_revision_id,organization_id,$2,\'e_ondiris\',$3,$3,commodity_type_id,$4,capacity_quantity,capacity_unit_id,production_site_identity_id,position_in_list from product_line where id=$5',[rowId,identityId,name,tn,q.rows.product_line!.id]);
  }
  try{await w.verify(q);}catch(error){writeNativeArtifact('q-producer-failure-response.json',JSON.stringify(error instanceof Error&&'getResponse' in error?(error as {getResponse:()=>unknown}).getResponse():{name:error instanceof Error?error.name:'unknown'}));throw error;}await w.green(q);
  const r2=await catalog.search(filter({region:'catalog_R2'}),'visible',actors.operator);expect(ids(r2).sort()).toEqual([g.profile,q.profile].sort());const r1=(await catalogPublicCompanySchema.parseAsync(await catalog.company(g.profile,'operator',actors.operator))).regions.find(r=>r!=='catalog_R2')!;
  expect(ids(await catalog.search(filter({region:r1}),'visible',actors.operator))).toEqual([g.profile]);const dashboard=await catalog.dashboard(filter(),actors.director);expect(dashboard.total).toBe(2);expect(dashboard.byRegion.find(b=>b.region==='catalog_R2')!.count).toBe(2);expect(dashboard.byRegion.find(b=>b.region===r1)!.count).toBe(1);
  const internalPage=catalogSearchReadSchema.parse(await catalog.search(filter({q:'000123'}),'all',actors.expert));expect(internalPage.view).toBe('internal');expect(internalPage.contractVersion).toBe(2);expect(internalPage.items).toHaveLength(1);
  // Delta v1.4: the register label «ТОО Киял Кубыр» is shown without its form; the short form is its own field.
  const names={nameRu:'Киял Кубыр',nameEn:'ImaginaryPipes',legalForm:'LLP'};
  expect(internalPage.items[0]).toMatchObject(names);
  expect(await catalog.company(q.profile,'expert',actors.expert)).toMatchObject(names);
  expect(await catalog.company(q.profile,'operator',actors.operator)).toMatchObject(names);
  const all=await catalog.search(filter(),'visible',actors.operator);
  expect(all.items.find(i=>i.profileId===q.profile)).toMatchObject({mainTnved:'0012300000',regions:['catalog_R2']});
  expect(all.items.find(i=>i.profileId===g.profile)).toMatchObject({regions:['catalog_R2',r1].sort()});expect((await catalog.search(filter({tnved:'001234'}),'visible',actors.operator)).items.find(i=>i.profileId===q.profile)!.mainTnved).toBe('0012300000');
  const credential=await pull.issue(actors.administrator,actors.operator.organizationId,null);
  try{
   const authorization='Bearer '+credential.key;
   expect(await pull.search(authorization,filter({q:'Қиял Құбыр'}))).toMatchObject({items:[names]});
   expect(await pull.company(authorization,q.profile)).toMatchObject({...names,legalFormShort:'ТОО'});
  }finally{await pull.revoke(actors.administrator,actors.operator.organizationId,String(credential.id));}
  for(const search of ['Қиял Құбыр','Киял Кубыр','ТОО Киял Кубыр','ImaginaryPipes','000123'])expect(ids(await catalog.search(filter({q:search}),'visible',actors.operator))).toEqual([q.profile]);
  expect(ids(await catalog.search(filter({q:'000123',region:['bad-region','catalog_R2'],group:['E','A'],tnved:'001',kpved:'001',cert:'CERT-type-does-not-exist'}),'visible',actors.operator))).toEqual([]);
  expect(ids(await catalog.search(filter({q:'000123',region:['bad-region','catalog_R2'],group:['E','A'],tnved:'001',headcountMin:0,headcountMax:0,updateStatus:['active','outdated']}),'visible',actors.operator))).toEqual([q.profile]);
  const diligence=new DiligenceService(pool,new AuditService(w.db));for(const result of ['red','amber','green']as const){const current=await diligence.read({actor:w.expert},q.profile);await diligence.override({actor:w.expert},q.profile,{result,comment:'Private transition sentinel',reportFileId:null,expectedUpdatedAt:current.record!.updatedAt});const page=await catalog.search(filter({q:'000123'}),'visible',actors.operator);expect(page.total).toBe(result==='red'?0:1);const internal=catalogInternalCompanySchema.parse(await catalog.company(q.profile,'expert',actors.expert));expect(internal.published!==null).toBe(result!=='red');}
 });
 it('P03 P04 E03 actual Survey publication keeps older valid report, no duplicate NOT11, and credential only reads the current public exception',async()=>{
  const audit=new AuditService(db),uploads=new SiteSurveyUploadService(app,files,audit),surveys=new SiteSurveyService(app,audit,new SiteSurveyPublicationService());
  const bytes=readFileSync(new URL('./fixtures/files/sample.pdf',import.meta.url));
  const upload=async(name:string)=>{const accepted=await acceptUpload({buffer:bytes,originalname:name,mimetype:'application/pdf'}as Express.Multer.File);return (await uploads.upload(w.expert,g.profile,accepted,null)).upload;};
  const older=await upload('Older public survey.pdf'),newer=await upload('Newer public survey.pdf');
  // OPR-10 (решение 06.12.2026): признак «записи обследования есть» совпадает с журналом site_survey_record.
  const hadRecords=(await pool.query('select count(*)::int n from site_survey_record where profile_id=$1',[g.profile])).rows[0].n>0;
  expect(catalogPublicCompanySchema.parse(await catalog.company(g.profile,'operator',actors.operator)).siteSurveyRecorded).toBe(hadRecords);
  const create=async(visit:string,fileId:string)=>surveys.create(w.expert,g.profile,{visitStartedOn:visit,visitEndedOn:null,result:'yes',reportFileId:fileId,expiresOn:null,comment:'PRIVATE SURVEY COMMENTS MUST NOT LEAK'},randomUUID());
  await create('2020-01-01',older.fileId);const latest=await create('2021-01-01',newer.fileId);
  expect(catalogPublicCompanySchema.parse(await catalog.company(g.profile,'operator',actors.operator)).siteSurvey!.report.fileId).toBe(newer.fileId);
  const before=(await pool.query('select generation::text as generation from site_survey_publication_state where profile_id=$1',[g.profile])).rows[0].generation;
  const outbox=(await pool.query('select count(*)::int n from site_survey_notice_outbox where profile_id=$1',[g.profile])).rows[0].n;
  const today=(await pool.query("select (current_timestamp at time zone 'Asia/Almaty')::date::text as day")).rows[0].day;
  await surveys.update(w.expert,g.profile,latest.id,{visitStartedOn:latest.visitStartedOn!,visitEndedOn:latest.visitEndedOn,result:latest.result,reportFileId:latest.reportFileId,expiresOn:today,comment:latest.comment,expectedUpdatedAt:latest.updatedAt});
  await rebuild();await rebuild();
  const company=catalogPublicCompanySchema.parse(await catalog.company(g.profile,'operator',actors.operator));expect(company.siteSurveyed).toBe(true);expect(company.siteSurvey!.report.fileId).toBe(older.fileId);expect(company.siteSurveyRecorded).toBe(true);expect(JSON.stringify(company)).not.toContain('PRIVATE SURVEY');
  expect((await pool.query('select generation::text as generation from site_survey_publication_state where profile_id=$1',[g.profile])).rows[0].generation).toBe(before);
  expect((await pool.query('select count(*)::int n from site_survey_notice_outbox where profile_id=$1',[g.profile])).rows[0].n).toBe(outbox);
  const credential=await pull.issue(actors.administrator,actors.operator.organizationId,null),authorization='Bearer '+String(credential.key);
  try{const allowed=await fetch(http.base+'/api/v1/pull/catalog/files/'+older.fileId+'/content',{headers:{authorization}});expect(allowed.status).toBe(200);expect(Buffer.from(await allowed.arrayBuffer())).toEqual(bytes);
   const calls=storageCalls.get,denied=await fetch(http.base+'/api/v1/pull/catalog/files/'+newer.fileId+'/content',{headers:{authorization}});expect(denied.status).toBe(404);expect(storageCalls.get).toBe(calls);
   const publicGet=await http.get('/api/v1/files/'+older.fileId+'/content','observer');expect(publicGet.status).toBe(200);expect(Buffer.from(await publicGet.arrayBuffer())).toEqual(bytes);
  }finally{await pull.revoke(actors.administrator,actors.operator.organizationId,String(credential.id));}
 });

 it('B01 one versus sixteen verified profiles use bounded export query batches',async()=>{
  await seedBatch();
  const single=await measureQueries(()=>delivery.preview(actors.operator,filter({q:batchBins[0]})));
  const batch=await measureQueries(()=>delivery.preview(actors.operator,filter({q:'98111811'})));
  expect(single.value.rowCount).toBe(1);expect(single.value.profileCount).toBe(1);
  expect(batch.value.rowCount).toBe(16);expect(batch.value.profileCount).toBe(16);
  writeNativeArtifact('export-query-growth.json',JSON.stringify({profiles:[1,16],queries:[single.queries,batch.queries],milliseconds:[single.milliseconds,batch.milliseconds],boundary:'actual restricted-role PG wire calls and canonical producer->SME->DD profiles; not hosted NFR load'}));
  expect(batch.queries).toBeLessThanOrEqual(single.queries+8);
 });
 it('B02 one versus sixteen verified profiles use bounded pull query batches',async()=>{
  await seedBatch();const credential=await pull.issue(actors.administrator,actors.operator.organizationId,null),authorization='Bearer '+String(credential.key);
  try{
   const single=await measureQueries(()=>pull.search(authorization,filter({q:batchBins[0]})));
   const batch=await measureQueries(()=>pull.search(authorization,filter({q:'98111811'})));
   expect(single.value.total).toBe(1);expect(single.value.items).toHaveLength(1);
   expect(batch.value.total).toBe(16);expect(batch.value.items).toHaveLength(16);
   expect(batch.value.items.map(p=>p.bin).sort()).toEqual([...batchBins].sort());
   writeNativeArtifact('pull-query-growth.json',JSON.stringify({profiles:[1,16],queries:[single.queries,batch.queries],milliseconds:[single.milliseconds,batch.milliseconds],boundary:'actual restricted-role PG wire calls under one authority snapshot; not hosted NFR load'}));
   expect(batch.queries).toBeLessThanOrEqual(single.queries+8);
  }finally{await pull.revoke(actors.administrator,actors.operator.organizationId,String(credential.id));}
 });
 it('B03 pull page and single company have equal seven-section DTOs and exact current survey pins',async()=>{
  const credential=await pull.issue(actors.administrator,actors.operator.organizationId,null),authorization='Bearer '+String(credential.key);
  try{
   const bin=(await pool.query('select bin from organizations where id=$1',[g.org])).rows[0].bin;
   const {items}=catalogPullPageSchema.parse(await pull.search(authorization,filter({q:bin})));
   expect(items).toHaveLength(1);expect(items[0]).toEqual(await pull.company(authorization,g.profile));
   expect(items[0]!.verifiedSections.products.lines).toHaveLength(2);
   expect(items[0]!.siteSurvey?.report.originalName).toBe('Older public survey.pdf');
   expect(JSON.stringify(items[0])).not.toContain('PRIVATE SURVEY');
  }finally{await pull.revoke(actors.administrator,actors.operator.organizationId,String(credential.id));}
 });

 // OPR-06: the public row carries the first verified product line, its commodity type and the line count, read only from the projection card.
 const expectedSummary=async()=>{const products=catalogPublicCompanySchema.parse(await catalog.company(g.profile,'operator',actors.operator)).verifiedSections.products,first=products.lines[0]!,type=products.selectedReferences.commodityTypes.find(c=>c.id===first.commodityTypeId);
  return{count:products.lines.length,first:{nameRu:first.nameRu,nameEn:first.nameEn,commodityType:type?{code:type.code,names:type.names}:null}};};
 it('P01 public search item carries the first verified product line and its count from the projection card',async()=>{
  const page=await catalog.search(filter(),'visible',actors.operator);catalogPublicPageSchema.parse(page);
  const item=page.items.find(i=>i.profileId===g.profile)!,expected=await expectedSummary();
  expect(expected.count).toBe(2);expect(expected.first.commodityType).not.toBeNull();
  expect(item).toHaveProperty('productSummary');expect((item as {productSummary?:unknown}).productSummary).toEqual(expected);
 });
 it('P02 a working products draft does not change the summary until it is verified',async()=>{
  const before=(await catalog.search(filter(),'visible',actors.operator)).items.find(i=>i.profileId===g.profile) as {productSummary?:unknown},
   core=new ProfileSectionsService(pool,new AuditService(w.db),submissionHandlers()),current=ownProductsSchema.parse(await core.read(g.actor,'products'));
  expect(before.productSummary).toBeDefined();
  const data={...current.data.editable,products:current.data.editable.products.map((p,i)=>i===0?{...p,nameRu:'PENDING PRODUCT DRAFT',nameEn:'PENDING PRODUCT DRAFT'}:p)};
  await core.save(g.actor,'products',{editVersion:current.editVersion,data});
  const after=(await catalog.search(filter(),'visible',actors.operator)).items.find(i=>i.profileId===g.profile) as {productSummary?:unknown};
  expect(after.productSummary).toEqual(before.productSummary);expect(JSON.stringify(after.productSummary)).not.toContain('PENDING PRODUCT DRAFT');
 });
 it('P03 internal staff search has no product summary',async()=>{
  const page=await catalog.search(filter(),'all',actors.expert);expect((page as {view?:string}).view).toBe('internal');expect(page.items.length).toBeGreaterThan(0);
  for(const item of page.items)expect(item).not.toHaveProperty('productSummary');
 });
 it('OP-02 group and type must identify one product in both director registers and their exports', async () => {
  const producer = await seedSubmissionProfile(pool);
  const bin = (await pool.query<{bin:string}>('select bin from organizations where id=$1',[producer.org])).rows[0]!.bin;
  const secondType = 'catalog_same_product_test_b';
  await pool.query("insert into dictionary_entry(dictionary_id,code) select id,'B' from dictionary where code='commodity_group' on conflict do nothing");
  const type = (await pool.query<{id:string}>(`insert into dictionary_entry(dictionary_id,code,parent_entry_id)
    select kind.id,$1,parent.id from dictionary kind cross join dictionary groups
    join dictionary_entry parent on parent.dictionary_id=groups.id and parent.code='B'
    where kind.code='commodity_type' and groups.code='commodity_group' returning id`,[secondType])).rows[0]!;
  const identity = (await pool.query<{id:string}>('insert into product_line_identity(profile_id,organization_id) values($1,$2) returning id',[producer.profile,producer.org])).rows[0]!;
  await pool.query(`insert into product_line(section_revision_id,organization_id,identity_id,name_en,name_ru,
    commodity_type_id,tn_ved_entry_id,tn_ved_code,capacity_quantity,capacity_unit_id,production_site_identity_id,position_in_list)
    select section_revision_id,organization_id,$1,'Synthetic second product','Тестовый второй товар',
      $2,tn_ved_entry_id,tn_ved_code,capacity_quantity,capacity_unit_id,production_site_identity_id,1
    from product_line where id=$3`,[identity.id,type.id,producer.rows.product_line!.id]);
  await w.verify(producer); await w.green(producer);
  const mixed=filter({q:bin,group:['A'],type:[secondType]});
  // OPR-04: callers omitting the rule retain legacy independent product facets.
  const defaultSelection=await db.select({id:schema.catalogVisible.profileId}).from(schema.catalogVisible)
    .where(and(...catalog.buildConditions(mixed,'public')));
  expect(defaultSelection.map(row=>row.id)).toEqual([producer.profile]);
  const credential=await pull.issue(actors.administrator,actors.operator.organizationId,null);
  try{
   const response=await fetch(http.base+'/api/v1/pull/catalog?'+new URLSearchParams({q:bin,group:'A',type:secondType}),{headers:{authorization:'Bearer '+credential.key}});
   expect(response.status).toBe(200);
   expect(catalogPullPageSchema.parse(await response.json()).items.map(x=>x.profileId)).toEqual([producer.profile]);
  }finally{await pull.revoke(actors.administrator,actors.operator.organizationId,String(credential.id));}
  const scheduled=await catalogPolicySnapshot(db,tx=>delivery.prepareExport(tx,actors.operator,mixed,'visible','independent',{rows:100,factBytes:1_000_000}));
  expect(scheduled.eligibleIds).toEqual([producer.profile]);
  expect((await catalog.overview(mixed,actors.operator)).total).toBe(0);
  for(const register of [undefined,'published'] as const) {
   for(const [group,expected] of [['A',false],['B',true]] as const) {
    const selected = filter({q:bin,group:[group],type:[secondType],register});
    const page = await catalog.search(selected,'all',actors.director);
    expect(ids(page)).toEqual(expected ? [producer.profile] : []);
    const preview = await delivery.preview(actors.director,selected);
    expect(preview).toMatchObject({profileCount:expected ? 1 : 0,rowCount:expected ? 2 : 0,
      selectionBasis:register ? 'visible_verified_products' : 'internal_matched_profiles_verified_products'});
    const output = await delivery.export(actors.director,selected,'csv');
    const body = await readStream(output.stream); await output.settled;
    expect(body.toString('utf8').includes(bin)).toBe(expected);
   }
  }
 });
 it('keeps the public citizenship census on the SME-accepted personnel revision, including the batch projection',async()=>{
  const producer=await seedSubmissionProfile(pool),core=new ProfileSectionsService(pool,new AuditService(w.db),submissionHandlers());
  const readOwn=async()=>ownPersonnelSchema.parse(await core.read(producer.actor,'personnel'));
  const saveCount=async(citizenCount:number)=>{const current=await readOwn();
   return ownPersonnelSchema.parse(await core.save(producer.actor,'personnel',{editVersion:current.editVersion,
    data:{...current.data.editable,managersCount:2,engineersCount:3,productionWorkersCount:5,nonresidentCount:4,citizenCount}}));};
  const v1=await saveCount(8);expect(v1.data.citizenSharePct).toBe(80);
  await w.verify(producer);await w.green(producer);
  const published=async()=>catalogPublicCompanySchema.parse(await catalog.company(producer.profile,'operator',actors.operator)).verifiedSections.personnel;
  expect(await published()).toMatchObject({citizenCount:8,citizenSharePct:80,nonresidentCount:4});
  const v2=await saveCount(0);expect(v2.revisionId).not.toBe(v1.revisionId);expect(v2.data.citizenSharePct).toBe(0);
  expect(await published()).toMatchObject({citizenCount:8,citizenSharePct:80});
  await w.verify(producer);expect(await published()).toMatchObject({citizenCount:0,citizenSharePct:0,nonresidentCount:4});
  const bin=(await pool.query('select bin from organizations where id=$1',[producer.org])).rows[0].bin;
  const credential=await pull.issue(actors.administrator,actors.operator.organizationId,null),authorization='Bearer '+String(credential.key);
  try {const result=catalogPullPageSchema.parse(await pull.search(authorization,filter({q:bin})));expect(result.items).toHaveLength(1);
   expect(result.items[0]!.verifiedSections.personnel).toEqual(await published());
  }finally{await pull.revoke(actors.administrator,actors.operator.organizationId,String(credential.id));}
 });

 it('IMBC-21: a real internal note remains available to staff but is absent from both public PDFs, the catalog and Pull API',async()=>{
  const producer=await seedSubmissionProfile(pool);await w.verify(producer);await w.green(producer);
  const company='/api/v1/catalog/companies/'+producer.profile,notes='/api/v1/profiles/'+producer.profile+'/imbc-notes';
  const marker='STAFFNOTE'+randomUUID().replaceAll('-','').toUpperCase();
  const created=await fetch(http.base+notes,{method:'POST',headers:{cookie:'imbc-session=expert',origin:'https://imbc.example.kz',
   'content-type':'application/json','idempotency-key':randomUUID()},body:JSON.stringify({body:marker})});
  expect(created.status).toBe(201);const {id}=await created.json() as {id:string};
  for(const role of ['expert','director'] as const){
   const response=await http.get(notes+'/'+id,role);expect(response.status).toBe(200);
   expect(await response.json()).toMatchObject({id,profileId:producer.profile,body:marker,authorId:actors.expert.id});
  }
  const bin=String((await pool.query('select bin from organizations where id=$1',[producer.org])).rows[0].bin);
  const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');
  for(const role of ['operator','observer'] as const){
   expect((await http.get(notes+'/'+id,role)).status).toBe(403);
   const page=await http.get(company,role);expect(page.status).toBe(200);const visible=await page.text();
   expect(visible).toContain(bin);expect(visible).not.toContain(marker);expect(visible).not.toContain(id);
   const response=await http.get(company+'/pdf',role);expect(response.status).toBe(200);
   const parsed=getDocument({data:new Uint8Array(await response.arrayBuffer()),useSystemFonts:false});
   try{const document=await parsed.promise;const parts:string[]=[];
    for(let n=1;n<=document.numPages;n++){const page=await document.getPage(n);const text=await page.getTextContent();
     parts.push(...text.items.flatMap(item=>'str' in item?[item.str]:[]));}
    const joined=parts.join('').replace(/\s+/g,'');expect(joined).toContain(bin);expect(joined).not.toContain(marker);expect(joined).not.toContain(id);
   }finally{await parsed.destroy();}
  }
  const credential=await pull.issue(actors.administrator,actors.operator.organizationId,null);
  try{const response=await fetch(http.base+'/api/v1/pull/catalog/'+producer.profile,{headers:{authorization:'Bearer '+credential.key}});
   expect(response.status).toBe(200);const visible=await response.text();
   expect(visible).toContain(bin);expect(visible).not.toContain(marker);expect(visible).not.toContain(id);
  }finally{await pull.revoke(actors.administrator,actors.operator.organizationId,String(credential.id));}
 });
 it('IMBC-11/REV-07: the manufacturer cabinet reports whether operators see the verified profile',async()=>{
  const portal=new ManufacturerPortalService(app,new AuditService(db));
  const fresh=await seedSubmissionProfile(pool);await w.verify(fresh);
  // Verified by the review but without a green or amber due-diligence result: not in the catalogue.
  expect(await portal.read(fresh.actor,null)).toMatchObject({lifecycle:'verified',published:true,visibleToOperators:false});
  await w.green(fresh);
  expect(await portal.read(fresh.actor,null)).toMatchObject({lifecycle:'verified',published:true,visibleToOperators:true});
 });
 it('projects gallery captions only for visible images from the selected verified production revision',async()=>{
   const fresh=await seedSubmissionProfile(pool);
   const photoA=(await pool.query<{id:string}>("INSERT INTO file_object(organization_id,purpose,data_class) VALUES($1,'production_photo','b_manufacturer') RETURNING id",[fresh.org])).rows[0]!.id;
   await pool.query("INSERT INTO file_version(file_object_id,version_number,original_name,byte_size,declared_media_type,detected_media_type,checksum,storage_key,storage_verified_at) VALUES($1,1,'gallery.png',1,'image/png','image/png','fixture',$2,now())",[photoA,randomUUID()]);
   await pool.query("UPDATE production_photo SET category='plan',caption='Private non-image label' WHERE id=$1",[fresh.rows.production_photo!.id]);
   await pool.query("INSERT INTO production_photo(production_id,organization_id,file_object_id,position_in_list,category,caption) VALUES($1,$2,$3,1,'outside','Accepted entrance')",[fresh.rows.production!.id,fresh.org,photoA]);
   await w.verify(fresh);await w.green(fresh);
   const expected=[{fileId:photoA,category:'outside',caption:'Accepted entrance'}];
   const batch=async()=>(await readCatalogCompanyBatch(w.db,[fresh.profile],{focal:false,tier3:false}))[0]!;
   expect((await batch()).verifiedSections.production.photoDetails).toEqual(expected);
   const owner=new ProfileSectionsService(pool,new AuditService(w.db),submissionHandlers());
   const src=await owner.read(fresh.actor,'production',null);
   const dto=src.data as {editable:{photoDetails?:Array<{fileId:string;category:string;caption:string|null}>}};
   await owner.save(fresh.actor,'production',{editVersion:src.editVersion,data:{...dto.editable,photoDetails:dto.editable.photoDetails?.map(p=>p.fileId===photoA?{...p,caption:'Unsubmitted workshop'}:p)}},null);
   expect((await batch()).verifiedSections.production.photoDetails).toEqual(expected);
   const section=(await pool.query<{id:string;revision:string}>("SELECT id,verified_revision_id AS revision FROM profile_section WHERE profile_id=$1 AND kind='production'",[fresh.profile])).rows[0]!;
   const projected=await readCatalogSection(w.db,{organizationId:fresh.org,profileId:fresh.profile,sectionId:section.id,revisionId:section.revision},'production',true);
   expect(projected).toMatchObject({photoDetails:expected});
 });

 it('OPR-04: ST-KZ matches the historical Other / CT-KZ certificate with a valid date on the same evidence',async()=>{
   const producer=await seedSubmissionProfile(pool);
   await pool.query("update certificate set custom_type_name='CT-KZ', expires_on='2035-01-01' where id=$1",[producer.rows.certificate!.id]);
   await w.verify(producer);await w.green(producer);
   for(const [scope,actor] of [['visible',actors.operator],['all',actors.expert]] as const){
     expect(ids(await catalog.search(filter({cert:'ST-KZ',certValidUntil:'2035-01-01'}),scope,actor))).toContain(producer.profile);
     expect(ids(await catalog.search(filter({cert:'СТ-KZ',certValidUntil:'2035-01-02'}),scope,actor))).not.toContain(producer.profile);
   }
 });

});
