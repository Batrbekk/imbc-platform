// Manual, isolated fixture; never imported by the application, migrations or deployment.
// Read from stdin by the guarded launcher inside the candidate API image (/app). No URL argument.
import 'reflect-metadata';
import {createHash} from 'node:crypto';
import pg from 'pg';
import {drizzle} from 'drizzle-orm/node-postgres';
import {eq} from 'drizzle-orm';
import {COMPANY_ISO_CODES} from '@imbc/contracts';
import {GetObjectCommand, HeadBucketCommand, HeadObjectCommand, PutObjectCommand} from '@aws-sdk/client-s3';
import * as schema from './dist/database/schema/index.js';
import {AuditService} from './dist/common/audit.service.js';
import {FilesService} from './dist/modules/files/files.service.js';
import {catalogManufacturerFileDecision} from './dist/modules/files/file-access.js';
import {createS3Client, S3ObjectStorage} from './dist/modules/files/object-storage.js';
import {profileCandidateRevisions,profileSubmissionRevisions} from './dist/modules/profiles/profile-candidate.js';
import {defineSectionHandler} from './dist/modules/profiles/section-handler.js';
import {ProfileReviewService,profileReviewEvidence} from './dist/modules/profiles/profile-review.service.js';
import {ProfileSubmitService} from './dist/modules/profiles/profile-submit.service.js';
import {DiligenceService} from './dist/modules/due-diligence/diligence.service.js';

const marker='portal-qa-synthetic-catalog-v1', project='imbc-staging-e8f1692';
const id=n=>'bd88b183-a11c-4ec7-9dd0-'+String(n).padStart(12,'0');
const configs=[
  {start:100,key:'alpha',label:'Alpha',region:'KZ-ALA',type:'qa_synthetic_alpha_v1',tn:'7308909809',bin:'999999990101'},
  {start:200,key:'beta',label:'Beta',region:'KZ-ATY',type:'qa_synthetic_beta_v1',tn:'8481805190',bin:'999999990201'},
].map(c=>({...c,org:id(c.start+1),profile:id(c.start+2),owner:id(c.start+3),operation:id(c.start+4),
  name:'Portal QA SYNTHETIC '+c.label,email:c.key+'@portal-qa.local'}));
const expertId=id(1), expertEmail='reviewer@portal-qa.local';
const filePlan=[['registration','document_file'],['charter','document_file'],['chart','organisation_chart'],['photo','production_photo']];
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const fail=code=>{throw Object.assign(new Error(code),{qaCode:code});};
const ensure=(ok,code)=>{if(!ok)fail(code);};
const one=(rows,code)=>{ensure(rows.length===1,code);return rows[0];};
const env=process.env;
let phase='environment',pool,s3,lease;
const checkURL=(string,scheme,host,port,path,user)=>{const u=new URL(string);
  return u.protocol===scheme&&u.hostname===host&&u.port===port&&u.pathname===path&&!u.search&&!u.hash&&(user===undefined||u.username===user);};
function pdf(label){
  const body='BT /F1 12 Tf 24 76 Td (PORTAL QA - SYNTHETIC '+label+') Tj ET\n';
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 150] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>','<< /Length '+body.length+' >>\nstream\n'+body+'endstream'];
  const offsets=[];let out='%PDF-1.4\n';for(const [i,o] of objects.entries()){offsets.push(out.length);out+=String(i+1)+' 0 obj\n'+o+'\nendobj\n';}
  return Buffer.from(out+'xref\n0 6\n0000000000 65535 f \n'+offsets.map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+
    'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+out.length+'\n%%EOF\n','ascii');
}
// Fixed inert 1×1 PNG from the reviewed NFR-07 portable fixture. No customer content.
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC','base64');
function filesFor(c){ return filePlan.map(([label,purpose],i)=>{
  const photo=label==='photo',body=photo?png:pdf(c.label+' '+label);return {label,purpose,object:id(c.start+10+i),version:id(c.start+20+i),key:id(c.start+30+i),
    body,hash:sha(body),mime:photo?'image/png':'application/pdf',name:'QA-synthetic-'+c.key+'-'+label+(photo?'.png':'.pdf')};
});}
async function stored(c,f,mayCreate,probe){
  const base={Bucket:env.S3_BUCKET_FILES,Key:f.key}; let meta;
  try{meta=await s3.send(new HeadObjectCommand(base));}catch(e){if(e.$metadata?.httpStatusCode!==404)throw e;}
  if(!meta){if(probe)return;ensure(mayCreate,'missing_private_bytes');
    await s3.send(new PutObjectCommand({...base,Body:f.body,ContentType:f.mime,IfNoneMatch:'*',Metadata:{fixture:marker,owner:c.org}}));
    meta=await s3.send(new HeadObjectCommand(base));}
  ensure(meta.Metadata?.fixture===marker&&meta.Metadata?.owner===c.org&&meta.ContentType===f.mime&&meta.ContentLength===f.body.length,'foreign_or_changed_object');
  const get=await s3.send(new GetObjectCommand(base)); const body=Buffer.from(await get.Body.transformToByteArray());
  ensure(body.equals(f.body)&&sha(body)===f.hash,'private_bytes_changed');
  const anonymous=await fetch(env.S3_ENDPOINT+'/'+env.S3_BUCKET_FILES+'/'+f.key,{redirect:'error',signal:AbortSignal.timeout(3000)});
  await anonymous.body?.cancel();ensure(anonymous.status===403,'bucket_allows_anonymous_read');
}
const query=async(q,v=[],db=pool)=>(await db.query(q,v)).rows;
const justOne=async(q,v=[],db=pool)=>one(await query(q,v,db),'expected_one');
async function lookup(dict,code,db){return (await justOne('select e.id from dictionary_entry e join dictionary d on d.id=e.dictionary_id where d.code=$1 and lower(e.code)=lower($2) and e.retired_at is null',[dict,code],db)).id;}
async function addDraft(c,db){
  const rows=async(q,p=[])=>query(q,p,db),row=async(q,p=[])=>justOne(q,p,db);
  await rows("insert into organizations(id,type,name,bin) values($1,'manufacturer',$2,$3)",[c.org,c.name,c.bin]);
  await rows('insert into manufacturer_profile(id,organization_id) values($1,$2)',[c.profile,c.org]);
  await rows("insert into user_accounts(id,organization_id,role,state,email,full_name,locale) values($1,$2,'manufacturer','active',$3,$4,'en')",[c.owner,c.org,c.email,c.name]);
  const sections=Object.fromEntries((await rows('select kind,working_revision_id from profile_section where profile_id=$1 and organization_id=$2',[c.profile,c.org])).map(s=>[s.kind,s.working_revision_id]));
  ensure(Object.keys(sections).length===7,'incomplete_section_model');
  const refs={};for(const [k,dict,code] of [['region','region',c.region],['role','contact_role','management'],['type','commodity_type',c.type],['tn','tn_ved',c.tn],['unit','unit','pieces']])
    refs[k]=await lookup(dict,code,db);
  for(const f of filesFor(c)){
    await rows("insert into file_object(id,organization_id,purpose,data_class) values ($1,$2,$3,'b_manufacturer')",[f.object,c.org,f.purpose]);
    await rows('insert into file_version(id,file_object_id,version_number,original_name,byte_size,declared_media_type,detected_media_type,checksum,storage_key,uploaded_by,uploaded_at,storage_verified_at) values($1,$2,1,$3,$4,$5,$5,$6,$7,$8,now(),now())',
      [f.version,f.object,f.name,f.body.length,f.mime,f.hash,f.key,c.owner]);
  }
  const [registration,charter,chart,photo]=filesFor(c);
  const {id:main}=await row('update main_information set company_phone=$3,contact_email=$4 where section_revision_id=$1 and organization_id=$2 returning id',[sections.main_information,c.org,'+7 000 000 0101',c.email]);
  const {id:site}=await row('insert into production_site_identity(profile_id,organization_id) values($1,$2) returning id',[c.profile,c.org]);
  await rows('insert into production_site(main_information_id,organization_id,identity_id,address,city,region_id) values($1,$2,$3,$4,$5,$6)',[main,c.org,site,'QA synthetic street','QA '+c.label,refs.region]);
  for(let i=1;i<=3;i++) await rows('insert into contact(section_revision_id,organization_id,full_name,position,email,phone,role_id,is_focal_point,position_in_list) values($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [sections.contacts,c.org,'QA '+c.label+' contact '+i,'Synthetic contact',c.key+'-'+i+'@portal-qa.local','+7 000 000 010'+i,refs.role,i===1,i-1]);
  const person=await row('insert into personnel(section_revision_id,organization_id,managers_count,engineers_count,production_workers_count,nonresident_count) values($1,$2,1,2,3,0) returning id',[sections.personnel,c.org]);
  await rows('insert into personnel_org_chart(personnel_id,organization_id,file_object_id) values($1,$2,$3)',[person.id,c.org,chart.object]);
  await rows('insert into products_section(section_revision_id,organization_id) values($1,$2)',[sections.products,c.org]);
  const prod=await row('insert into product_line_identity(profile_id,organization_id) values($1,$2) returning id',[c.profile,c.org]);
  await rows('insert into product_line(section_revision_id,organization_id,identity_id,name_en,name_ru,commodity_type_id,tn_ved_entry_id,tn_ved_code,capacity_quantity,capacity_unit_id,production_site_identity_id) values($1,$2,$3,$4,$5,$6,$7,$8,25,$9,$10)',
    [sections.products,c.org,prod.id,'QA synthetic product '+c.label,'QA тестовая позиция '+c.label,refs.type,refs.tn,c.tn,refs.unit,site]);
  const production=await row('insert into production(section_revision_id,organization_id) values($1,$2) returning id',[sections.production,c.org]);
  await rows('insert into production_photo(production_id,organization_id,file_object_id) values($1,$2,$3)',[production.id,c.org,photo.object]);
  for(const code of COMPANY_ISO_CODES){
    const {id:identity}=await row('insert into certificate_identity(profile_id,organization_id) values($1,$2) returning id',[c.profile,c.org]);
    await rows(`insert into certificate(section_revision_id,organization_id,identity_id,certificate_type_id,"group",not_held) values($1,$2,$3,$4,'company',true)`,[sections.certificates,c.org,identity,await lookup('certificate_type',code,db)]);
  }
  for(const [type,f,i] of [['registration_certificate',registration,0],['charter',charter,1]]){
    const {id:identity}=await row('insert into document_identity(profile_id,organization_id) values($1,$2) returning id',[c.profile,c.org]);
    await rows('insert into document(section_revision_id,organization_id,identity_id,document_type_id,file_object_id,position_in_list) values($1,$2,$3,$4,$5,$6)',
      [sections.documents,c.org,identity,await lookup('document_type',type,db),f.object,i]);
  }
}
const actor=(id,org,email,role,orgType)=>({id,organizationId:org,email,fullName:null,role,organizationType:orgType,locale:'en'});
async function ensureRegistered(c) {
  const versions=await query("select o.id object,v.id version,o.purpose,o.data_class,v.storage_key,v.checksum,v.byte_size,v.original_name,v.detected_media_type,v.declared_media_type,v.uploaded_by,v.version_number,(v.storage_verified_at is not null) verified from file_object o left join file_version v on v.file_object_id=o.id where o.organization_id=$1",[c.org]);
  ensure(versions.length===4,'unexpected_fixture_file_count');
  for(const f of filesFor(c)){const v=one(versions.filter(v=>v.object===f.object),'file_owner_mismatch');
    ensure(v.version===f.version&&v.purpose===f.purpose&&v.data_class==='b_manufacturer'&&v.storage_key===f.key&&v.checksum===f.hash&&Number(v.byte_size)===f.body.length&&v.detected_media_type===f.mime&&v.declared_media_type===f.mime&&v.original_name===f.name&&v.uploaded_by===c.owner&&v.version_number===1&&v.verified,'file_registration_mismatch');}
}
async function run(){
  const local=env.QA_SCOPE==='isolated-local'&&/^portalqa_[0-9a-f]{12}$/.test(env.QA_PROJECT??'');
  const staged=env.QA_SCOPE==='staging'&&env.QA_PROJECT===project&&/^[a-f0-9]{40}$/.test(env.QA_CHECKPOINT_REV??'');
  ensure((local||staged)&&['preflight','apply','verify'].includes(env.QA_ACTION)&&process.cwd()==='/app','unauthorized_scope');
  ensure(['postgres:','postgresql:'].some(scheme=>checkURL(env.DATABASE_URL,scheme,'postgres','5432','/imbc','imbc_app'))&&checkURL(env.S3_ENDPOINT,'http:','rustfs','9000','/', '')&&env.S3_BUCKET_FILES==='imbc-files'&&env.SMTP_URL==='smtp://mailpit:1025','endpoints_not_internal');
  const mayCreate=env.QA_ACTION==='apply',probe=env.QA_ACTION==='preflight';
  pool=new pg.Pool({connectionString:env.DATABASE_URL,max:4,connectionTimeoutMillis:3000,statement_timeout:30000});
  s3=createS3Client({endpoint:env.S3_ENDPOINT,region:env.S3_REGION,accessKeyId:env.S3_ACCESS_KEY,secretAccessKey:env.S3_SECRET_KEY});
  const db=drizzle(pool,{schema,casing:'snake_case'}), audit=new AuditService(db);
  lease=await pool.connect();ensure((await justOne('select pg_try_advisory_lock(20261129,617) locked',[],lease)).locked,'fixture_busy');
  phase='prerequisites';
  const guard=await justOne(`select current_user='imbc_app' app,current_database()='imbc' db,not exists(select 1 from user_accounts where email !~* '@[^@]+[.]local$') local,
    not has_table_privilege(current_user,'agar_program_participant','insert') restricted,
    (select count(*)=2 from dictionary_entry e join dictionary d on e.dictionary_id=d.id where d.code='document_type' and e.mandatory and e.retired_at is null) docs`);
  ensure(Object.values(guard).every(v=>v===true),'unexpected_database_or_requirements');
  const imbc=(await justOne("select id from organizations where type='imbc'")).id;
  for(const c of configs){if(!probe)await lookup('commodity_type',c.type,pool);await lookup('region',c.region,pool);await lookup('tn_ved',c.tn,pool);}
  const allAccounts=[{id:expertId,org:imbc,email:expertEmail,role:'expert'},...configs.map(c=>({id:c.owner,org:c.org,email:c.email,role:'manufacturer'}))];
  let accountCount=0, existing=0;
  for(const a of allAccounts){const rows=await query('select id,organization_id,email,role,state,idp_subject from user_accounts where id=$1 or lower(email)=lower($2)',[a.id,a.email]);
    if(rows.length){const x=one(rows,'account_collision');ensure(x.id===a.id&&x.organization_id===a.org&&x.email===a.email&&x.role===a.role&&['active','inactive'].includes(x.state)&&x.idp_subject===null,'account_collision');accountCount++;}}
  for(const c of configs){
    const orgs=await query('select id,type,name,bin from organizations where id=$1 or bin=$2 or lower(name)=lower($3)',[c.org,c.bin,c.name]);
    const ps=await query('select id,organization_id from manufacturer_profile where id=$1 or organization_id=$2',[c.profile,c.org]);
    if(orgs.length||ps.length){const o=one(orgs,'organization_collision'),p=one(ps,'profile_collision');
      ensure(o.id===c.org&&o.type==='manufacturer'&&o.name===c.name&&o.bin===c.bin&&p.id===c.profile&&p.organization_id===c.org,'profile_collision');existing++;
      await ensureRegistered(c);}
    for(const f of filesFor(c)){
      const owners=await query("select o.id,o.organization_id from file_object o left join file_version v on v.file_object_id=o.id where o.id=$1 or v.id=$2 or v.storage_key=$3",[f.object,f.version,f.key]);
      ensure(owners.length===(orgs.length?1:0)&&owners.every(x=>x.id===f.object&&x.organization_id===c.org),'file_collision');}
  }
  ensure((existing===0&&accountCount===0)||(existing===2&&accountCount===3),'partial_or_foreign_draft');
  ensure(existing===2||mayCreate||probe,'fixture_absent');
  phase='private_objects'; await s3.send(new HeadBucketCommand({Bucket:env.S3_BUCKET_FILES}));
  const browse=await fetch(env.S3_ENDPOINT+'/'+env.S3_BUCKET_FILES+'?list-type=2',{redirect:'error',signal:AbortSignal.timeout(3000)});
  await browse.body?.cancel();ensure(browse.status===403,'bucket_is_listable');
  // Inspect every reserved key before the first write. Conditional puts also close races between inspection and creation.
  for(const c of configs)for(const f of filesFor(c))await stored(c,f,false,!existing);
  if(probe)return {preflight:true,existingCompanies:existing,privateBucket:true,externalMessages:0};
  if(!existing)for(const c of configs)for(const f of filesFor(c))await stored(c,f,mayCreate,false);
  if(!existing){
    phase='drafts';await lease.query('BEGIN');try{
      await lease.query("insert into user_accounts(id,organization_id,email,role,state,full_name,locale) values($1,$2,$3,'expert','active','Portal QA SYNTHETIC reviewer','en')",[expertId,imbc,expertEmail]);
      for(const c of configs)await addDraft(c,lease);await lease.query('COMMIT');
    }catch(e){await lease.query('ROLLBACK');throw e;}
  }
  const queue={async send(name,job,opts){ensure(name==='notify'&&['NOT-04','NOT-05'].includes(job.rule)&&
      configs.some(c=>job.profileId===c.profile&&job.organizationId===c.org&&(!job.accountId||job.accountId===c.owner))&&
      job.related?.type==='review_assignment'&&opts?.db,'unexpected_fixture_notification');return job.related.id;}};
  const handlers=[];for(const [mod,klass] of [['main-information','MainInformation'],['contacts','Contacts'],['personnel','Personnel'],['documents','Documents'],['certificates','Certificates'],['products','Products'],['production','Production']]){
    const module=await import('./dist/modules/profiles/'+mod+'.handler.js');handlers.push(defineSectionHandler(new module[klass+'Handler']()));}
  const submit=new ProfileSubmitService(pool,audit,queue,handlers),review=new ProfileReviewService(pool,audit,queue),dd=new DiligenceService(pool,audit);
  const expert=actor(expertId,imbc,expertEmail,'expert','imbc');
  for (const c of configs){
    phase='canonical_publication_'+c.key;
    const owner=actor(c.owner,c.org,c.email,'manufacturer','manufacturer');
    const as=await query('select id,operation_key,expert_id,closed_at from review_assignment where profile_id=$1 and organization_id=$2',[c.profile,c.org]);
    ensure(as.length<=1&&as.every(a=>a.operation_key===c.operation&&(!a.expert_id||a.expert_id===expertId)),'foreign_review');
    let a=as[0];if(!a){
      ensure(mayCreate,'submission_missing');
      const map=await profileCandidateRevisions(db,{profileId:c.profile,organizationId:c.org});
      const revisions=await db.select().from(schema.sectionRevision).where(eq(schema.sectionRevision.organizationId,c.org));
      const sent=await submit.submit(owner,{operationKey:c.operation,accuracyConfirmed:true,expectedSections:map.map(r=>({kind:r.kind,revisionId:r.revisionId,editVersion:one(revisions.filter(v=>v.id===r.revisionId),'bad_revision').editVersion}))});
      a={id:sent.assignmentId,expert_id:null,closed_at:null};
    }
    if(!a.closed_at){
      ensure(mayCreate,'review_unfinished');
      if(!a.expert_id)await review.take(expert,a.id);
      const profile=one(await db.select().from(schema.manufacturerProfile).where(eq(schema.manufacturerProfile.id,c.profile)),'profile_missing');
      const map=await profileSubmissionRevisions(db,{assignmentId:a.id,profileId:c.profile,organizationId:c.org});
      const required=new Set(map.filter(r=>r.reviewRequired).map(r=>r.revisionId)),facts=await profileReviewEvidence(db,{profile,map});
      ensure(facts.every(f=>!f.outcome||f.outcome==='verified'),'unexpected_review_outcome');
      const pending=facts.filter(f=>required.has(f.revisionId)&&f.subject.kind!=='file'&&!f.outcome);
      for(const fact of [...pending.filter(f=>f.subject.kind!=='section'),...pending.filter(f=>f.subject.kind==='section')])
        await review.decide(expert,a.id,{subject:fact.subject,outcome:'verified',comment:null});
      await review.submitResult(expert,a.id);
    }
    let published=(await justOne('select catalog_projection_current($1) good',[c.profile])).good;
    if(!published){ensure(mayCreate,'projection_missing');const current=await dd.read({actor:expert},c.profile);
      ensure(!current.record||!current.record.result,'unrecognized_due_diligence');
      await dd.override({actor:expert},c.profile,{result:'green',comment:null,reportFileId:null,expectedUpdatedAt:current.record?.updatedAt??null});}
    const card=await justOne('select bin,commodity_types,region,catalog_projection_current(profile_id) good from catalog_visible where profile_id=$1 and organization_id=$2',[c.profile,c.org]);
    ensure(card.good&&card.bin===c.bin&&card.commodity_types.includes(c.type),'projection_changed');
    await ensureRegistered(c);
    // Shared public file policy must resolve the exact verified version; the private bucket never grants direct access.
    for(const f of filesFor(c)){
      const permission=await catalogManufacturerFileDecision(db,{id:f.object,organizationId:c.org,dataClass:'b_manufacturer',purpose:f.purpose});
      ensure(permission.allowed&&permission.versions.includes(f.version),'published_file_policy_mismatch');}
  }
  phase='access_and_retirement';const active=await query("select id from user_accounts where id=any($1::uuid[]) and state='active'",[allAccounts.map(x=>x.id)]);
  if(active.length){ensure(mayCreate&&active.length===3,'synthetic_account_state');const service=new FilesService(db,queue,new S3ObjectStorage(s3),env,audit);
    for(const c of configs){
      for(const f of filesFor(c)){
        const context={user:actor(c.owner,c.org,c.email,'manufacturer','manufacturer')};
        await service.describe(context,f.object,1,null);
        const opened=await service.open(context,f.object,1,null),chunks=[];
        for await(const bytes of opened.stream)chunks.push(bytes);
        ensure(Buffer.concat(chunks).equals(f.body),'authorized_download_mismatch');
      }
    }
    const [a,b]=configs;let denied=false;
    try{await service.describe({user:actor(a.owner,a.org,a.email,'manufacturer','manufacturer')},filesFor(b)[0].object,1,null);}
    catch(e){if(e.getStatus?.()!==403)throw e;denied=true;}ensure(denied,'foreign_file_was_readable');
    // The actors have no identity-provider subjects. Retire them before handoff so notification rules never choose them.
    const inactive=await query("update user_accounts set state='inactive' where id=any($1::uuid[]) and state='active' and idp_subject is null returning id",[allAccounts.map(x=>x.id)]);
    ensure(inactive.length===3,'retirement_failed');
  }
  return {companies:2,currentProjections:2,verifiedPrivateFiles:8,anonymousDenied:8,inactiveSyntheticActors:3,externalMessages:0};
}
try{console.log(JSON.stringify(await run()));}catch(e){const safe=v=>typeof v==='string'&&/^[a-zA-Z0-9_]{1,70}$/.test(v)?v:undefined;
  console.error(JSON.stringify({failed:phase,reason:safe(e.qaCode)||safe(e.code)||safe(e.cause?.code)||safe(e.name),constraint:safe(e.constraint)||safe(e.cause?.constraint),
    issues:Array.isArray(e.extra?.issues)?e.extra.issues.slice(0,8).map(x=>({code:safe(x.code),kind:safe(x.kind)})):undefined}));process.exitCode=1;
}finally{lease?.release();if(pool)await pool.end();s3?.destroy();}
