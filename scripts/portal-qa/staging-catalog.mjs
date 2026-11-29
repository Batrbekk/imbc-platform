// Manual, read-only OP-01/02 smoke **after** the dedicated staging fixture was applied.
// All browser reads are real. Output only fixed labels, counters and booleans; no bodies, URLs, screenshots or traces.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {accessSync,constants,lstatSync,writeFileSync} from 'node:fs';

const id=n=>'bd88b183-a11c-4ec7-9dd0-'+String(n).padStart(12,'0');
const pngHash='c47dd9465c00e9a0c8b85e9ea58d3034a0d23b9cf926113602f3460752a4eb96';
const rows=[
  [100,'Alpha','999999990101','A','KZ-ALA','under_assessment',[
    '28abc820e2ad4f19d1ead379da5eb847957ce9278e93b99b9fc7cf3cf8a0320a','33e38df2cc170e59d8cf9a66e954066a72b9525229d2a23f49928964d5ec1f08','07afe6677f587758ed7b7ea830a7bf52cf96e1b2038e11eaa0559ee5a2ef6262']],
  [200,'Beta','999999990201','B','KZ-ATY','in_implementation',[
    'f26b7cf77f1747762c5b0ff388760c7bea9fd4b737e2e84bb80f3cd08183b726','d859685c8f3ede2627e47c208ccac8d6b5223cfec119f150e06e9f3a093f63a6','5d1b9f3f40abe49aa1cff7d41f407d1b7a47ae0942e10a4c76c4bf18053d9286']],
].map(([n,label,bin,group,region,status,hashes])=>({
  id:id(n+2),name:'Portal QA SYNTHETIC '+label,bin,group,region,status,type:'qa_synthetic_'+label.toLowerCase()+'_v1',files:
    ['registration','charter','chart','photo'].map((kind,i)=>({id:id(n+10+i),version:id(n+20+i),hash:i===3?pngHash:hashes[i],
      kind,name:'QA-synthetic-'+label.toLowerCase()+'-'+kind+(i===3?'.png':'.pdf'),mime:i===3?'image/png':'application/pdf'})),
}));
const proof={passed:false,operatorSession:false,comparedDashboard:false,agarDrills:0,groupDrills:0,exactProfiles:0,verifiedFiles:0,logout:false};
let step='scope',helper,session;
const filePath=f=>'/api/v1/files/'+f.id+'/content?version=1';
const receive=(p,path,match={})=>p.waitForResponse(r=>{
  const u=new URL(r.url());return u.origin===helper.base&&u.pathname===path&&r.request().method()==='GET'&&Object.entries(match).every(([k,v])=>u.searchParams.get(k)===v);
});
async function go(p,action,path,params={}){
  const [res]=await Promise.all([receive(p,path,params),action()]);assert.equal(res.status(),200);return res.json();
}
const search='/api/v1/catalog/search',overview='/api/v1/dashboard/overview';
async function dashboard(p){return go(p,()=>p.goto(helper.base+'/dashboard'),overview,{lang:'en'});}
async function leaveCard(s){
  // A downward scroll hides and inerts the desktop account bar until the user scrolls up.
  await s.page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
  await s.page.locator('#portal-header[data-compact="false"] #shell-account-btn').waitFor();
  await helper.signOut(s);
}
function exactHit(list,c){
  const exact=list.items.filter(i=>[i.nameRu,i.nameEn].includes(c.name));
  assert(exact.length===1&&exact[0].profileId===c.id&&exact[0].bin===c.bin);
}
async function number(p,selector,n){
  assert(Number.isSafeInteger(n)&&n>=0);
  await p.waitForFunction(([sel,value])=>{const s=document.querySelector(sel)?.textContent?.trim();return !!s&&/^\d[\d,\s]*$/.test(s)&&Number(s.replace(/[,\s]/g,''))===value;},[selector,n]);
}
async function download(p,f,ref){
  assert(ref&&ref.fileId===f.id&&ref.versionId===f.version&&ref.versionNumber===1&&ref.originalName===f.name&&ref.mediaType===f.mime&&ref.canDownload&&ref.contentAvailable);
  const path=filePath(f);let scope=p;
  if(f.kind==='photo'){
    await p.locator('button[data-fa="profile-gallery"][data-fv="0"]').click();
    scope=p.locator('.profile-gallery-view');
    assert.equal(await scope.locator('img').getAttribute('src'),path);
    await p.waitForFunction(()=>{const im=document.querySelector('.profile-gallery-view img');return im?.complete&&im.naturalWidth===1&&im.naturalHeight===1;});
  }
  const link=scope.locator('a[data-fa="profile-document-download"][href="'+path+'"]').first();
  await link.waitFor();
  const [d]=await Promise.all([p.waitForEvent('download'),link.click()]);
  try{
    assert.equal(d.url(),helper.base+path);assert.equal(d.suggestedFilename(),f.name);assert.equal(await d.failure(),null);
    const stream=await d.createReadStream();assert(stream);
    const digest=createHash('sha256');let size=0;
    for await(const chunk of stream){size+=chunk.length;assert(size<=2048);digest.update(chunk);}
    assert(size>0&&size===ref.byteSize&&digest.digest('hex')===f.hash);
    proof.verifiedFiles++;
  }finally{await d.delete();}
  if(f.kind==='photo'){
    await p.getByRole('dialog').locator('button[data-fa="panel-close"]').click();
    await scope.waitFor({state:'detached'});
  }
}
async function run(){
  const host=(v,path)=>{const u=new URL(v);assert(u.protocol==='http:'&&['localhost','127.0.0.1'].includes(u.hostname)&&!u.username&&!u.password&&path.test(u.pathname)&&!u.search&&!u.hash);return u;};
  assert.equal(process.env.PORTAL_QA_PROJECT,'imbc-staging-e8f1692');
  const app=host(process.env.PORTAL_BASE,/^\/$/),mail=host(process.env.PORTAL_MAIL,/^\/dev-mail\/?$/);
  assert(app.hostname===mail.hostname&&app.port==='18080'&&mail.port==='18025');
  const env=lstatSync(process.env.PORTAL_ENV_FILE);assert(env.isFile()&&!(env.mode&0o077));
  assert(!process.env.DEBUG&&!process.env.PWDEBUG);process.umask(0o077);
  process.env.PORTAL_CHROME||='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  accessSync(process.env.PORTAL_CHROME,constants.X_OK);
  helper=await import('./browser.mjs');
  step='existing-operator';session=await helper.signIn('operator','en',{existingOnly:true});proof.operatorSession=true;
  const p=session.page;
  const allowedFiles=new Set(rows.flatMap(c=>c.files.map(filePath)));
  await p.route('**/api/**',route=>{
    const req=route.request(),u=new URL(req.url());const method=req.method();
    const allowed=u.origin===helper.base&&(['GET','HEAD'].includes(method)
      ? (!u.pathname.startsWith('/api/v1/files/')||allowedFiles.has(u.pathname+u.search))&&
        (!u.pathname.startsWith('/api/v1/catalog/companies/')||rows.some(c=>u.pathname==='/api/v1/catalog/companies/'+c.id))
      : method==='POST'&&u.pathname==='/api/auth/logout');
    return allowed?route.fallback():route.abort();
  });
  step='overview';const all=await dashboard(p);
  assert(all.agar?.year===2026&&all.total>=2&&all.production.products>=2);
  const counts=all.agar.counts;assert(Object.values(counts).every(v=>Number.isSafeInteger(v)&&v>=0));
  assert(all.agar.total>=2&&Object.values(counts).reduce((a,b)=>a+b,0)===all.agar.total);
  await number(p,'#kpi-manufacturers',all.total);await number(p,'#kpi-listings',all.production.products);
  await number(p,'#kpi-types',all.production.types.length);await number(p,'#kpi-audited',all.siteSurveyed);
  await number(p,'#op01-agar [data-agar-kpi="all"] strong',all.agar.total);
  for(const c of rows){assert(counts[c.status]>=1&&all.production.types.some(t=>t.code===c.type&&t.group===c.group&&t.count>=1));
    await number(p,'#op01-agar [data-agar-kpi="'+c.status+'"] strong',counts[c.status]);}
  const unfiltered=await go(p,()=>p.locator('#op01-catalogue-btn').click(),search);
  assert.equal(unfiltered.total,all.total);proof.comparedDashboard=true;
  for(const c of rows){
    step='agar-drill';const current=await dashboard(p);
    const members=await go(p,()=>p.locator('#op01-agar a[data-agar-kpi="'+c.status+'"]').click(),search,{agarYear:'2026',agarStatus:c.status});
    assert.equal(members.total,current.agar.counts[c.status]);assert(members.total>=1);
    const member=await go(p,()=>p.getByRole('searchbox').fill(c.name),search,{agarYear:'2026',agarStatus:c.status,q:c.name});
    exactHit(member,c);proof.agarDrills++;
    step='group-drill';await dashboard(p);
    const filtered=await go(p,()=>p.locator('button[data-overview-group="'+c.group+'"]').click(),overview,{group:c.group});
    assert(filtered.total>=1&&filtered.production.types.some(t=>t.code===c.type));await number(p,'#kpi-manufacturers',filtered.total);
    const listing=await go(p,()=>p.locator('#op01-catalogue-btn').click(),search,{group:c.group});assert.equal(listing.total,filtered.total);proof.groupDrills++;
    step='exact-profile';const found=await go(p,()=>p.getByRole('searchbox').fill(c.name),search,{q:c.name,group:c.group});
    exactHit(found,c);
    const card=await go(p,()=>p.locator('a[href="/companies/'+c.id+'"]').first().click(),'/api/v1/catalog/companies/'+c.id);
    assert(card.profileId===c.id&&card.view==='public'&&card.bin===c.bin&&card.regions.includes(c.region));
    await p.locator('[data-profile-main-header]').getByRole('heading',{name:c.name,exact:true}).waitFor();
    const s=card.verifiedSections,refs=[...s.documents.documents.map(d=>d.file),...s.personnel.organisationCharts,...s.production.photos];
    assert(refs.length===4&&c.files.every(f=>refs.some(r=>r?.fileId===f.id)));proof.exactProfiles++;
    step='file-reads';for(const f of c.files)await download(p,f,refs.find(r=>r?.fileId===f.id));
  }
  step='logout';await leaveCard(session);session=null;proof.logout=true;proof.passed=true;
}
try{await run();}catch(err){
  proof.failedAt=step;
  const boundary=String(err?.stack??'').match(/\/(staging-catalog|browser)\.mjs:(\d+):\d+/);
  if(boundary)proof.check=boundary[1]+':'+boundary[2];
  process.exitCode=1;
}
finally{
  if(session){
    try{await session.page.keyboard.press('Escape');await leaveCard(session);proof.logout=true;}
    catch{await session.context.close().catch(()=>{});}
  }
  if(helper)await helper.browser.close().catch(()=>{proof.failedAt='scope close';proof.passed=false;process.exitCode=1;});
  const json=JSON.stringify(proof)+'\n';console.log(json.trim());
  if(process.env.PORTAL_RECEIPT)try{writeFileSync(process.env.PORTAL_RECEIPT,json,{mode:0o600,flag:'wx'});}
    catch{console.error('Could not create a new private receipt');process.exitCode=1;}
}
