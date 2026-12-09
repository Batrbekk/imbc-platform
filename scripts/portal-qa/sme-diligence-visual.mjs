// SME-04: evaluate only the original presentation helpers against a synthetic report. No prototype dataset or external connection.
import {chromium} from 'playwright';import fs from 'node:fs/promises';import path from 'node:path';
const [out,dist]=process.argv.slice(2);if(!out||!dist||!path.isAbsolute(out)||!path.isAbsolute(dist)||(await fs.readdir(out)).length)throw Error('Supply an empty absolute output directory and web dist');
const ref=path.resolve('design-reference/imbc-portal'),R='http://127.0.0.1:48331',C='http://127.0.0.1:48332',id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const controls=process.argv[4]==='controls';
const s=await fs.readFile(path.join(ref,'js/roles/sme.js'),'utf8');
function take(a,b){const x=s.indexOf(a),y=s.indexOf(b,x+a.length);if(x<0||y<x)throw Error('original has changed');return s.slice(x,y)}
const sample={id:id(5),profileId:id(3),bin:'000000000000',companyName:'Fixture Works',expertName:'Fixture specialist',initiator:'imbc',state:'succeeded',risk:'green',reportId:id(5),checkedAt:'2026-11-28',startedAt:'2026-11-28T08:00:00Z',failure:null};
const report={id:sample.id,checkedAt:sample.checkedAt,risk:'green',overview:{companyName:sample.companyName,bin:sample.bin,taxRegime:null},registries:[],taxPayments:[],contracts:null};
const source='window.drawJournal=()=>{const ui=window.FinalUI;ui.role="sme";RBAC.activate("sme");const t=k=>I18N.t("sme."+k),e=ui.esc,mobile=matchMedia("(max-width:768px)"),R={reports:()=>[window.fixtureReport],risk:()=>"low"},pendingDD=()=>[];ui.state.smeChecks={q:"",from:"",to:"",filters:{},sort:"newest",tab:"all",page:1,size:10};'+
 take('  const sectionTitle =','  const profile =')+take('  const filteredByDate =','  const newModel =')+take('  function kpis(','  function list(')+take('  const filter = (','  function requests()')+
 'document.getElementById("view-final").innerHTML=diligence();I18N.localize(document.body)};';
const css=[...(await fs.readFile(ref+'/index.html','utf8')).matchAll(/<link\b[^>]*rel="stylesheet"[^>]*>/g)].map(x=>x[0]).join('\n');
// Use the original editor and its real panel geometry, not just a field rendered in the page body.
const fields='window.ddFieldExamples=()=>{const ui=window.FinalUI,t=k=>I18N.t("sme."+k),e=ui.esc,mobile=matchMedia("(max-width:768px)"),R={company:()=>null},D={companies:[{id:window.fixtureReport.companyId,name:window.fixtureReport.name,bin:window.fixtureReport.bin}]},btn=(k,a,v="",opts={})=>ui.btn(t(k),a,v,opts);'+take('  const field =','  function showReport(')+'showDD();};';
const scripts=['js/rbac.js','js/i18n.js','js/locales/sme.js','js/ui.js','journal-reference.js'];
const mime={js:'application/javascript',css:'text/css',woff2:'font/woff2',ttf:'font/ttf',svg:'image/svg+xml',html:'text/html',woff:'font/woff'};
const send=async(r,file)=>r.fulfill({contentType:mime[path.extname(file).slice(1)]||'application/octet-stream',body:await fs.readFile(file)});
const browser=await chromium.launch({channel:'chrome',headless:true}),summary=[];
try{for(const locale of ['ru','kk','en'])for(const width of (controls?[375,768,1152,1440]:[375,768,1440])){
 const pair={role:'expert',locale,width},ctx=await browser.newContext({locale,timezoneId:'Asia/Almaty',viewport:{width,height:width>768?900:830},deviceScaleFactor:1,reducedMotion:'reduce',serviceWorkers:'block'});
 await ctx.addCookies([{name:'NEXT_LOCALE',value:locale,url:C}]);await ctx.addInitScript(({R,locale,sample})=>{if(location.origin===R){localStorage.setItem('imbc-portal-language',locale);window.fixtureReport={id:sample.id,companyId:sample.profileId,name:sample.companyName,bin:sample.bin,at:sample.checkedAt,source:'imbcSource',responsible:sample.expertName,report:{}}}},{R,locale,sample});
 await ctx.route('**/*',async route=>{const u=new URL(route.request().url()),p=decodeURIComponent(u.pathname).slice(1);
 if(u.origin===R){
  if(p==='index.html')return route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="'+locale+'"><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta charset="utf-8">'+css+'</head><body><main class="shell-content flex-1 w-full max-w-[1440px] mx-auto px-4 sm:px-8 py-6" id="main-content"><section id="view-final"></section></main><div id="final-overlay"></div><div id="final-popover"></div>'+scripts.map(v=>'<script src="/'+v+'"></script>').join('')+'</body></html>'});
  if(p==='journal-reference.js')return route.fulfill({contentType:'application/javascript',body:source+fields});
  if(scripts.includes(p)||/^(styles|assets|vendor)\/[\w./@+-]+\.(css|woff2?|ttf)$/.test(p))return send(route,path.join(ref,p));return route.abort()}
 if(u.origin!==C)return route.abort();
 if(p.startsWith('api/')){if(route.request().method()!=='GET')throw Error('Visual proof must not mutate a run');const value=p==='api/auth/me'?{user:{id:id(1),organizationId:id(2),role:'expert',organizationType:'imbc',locale,fullName:'Fixture specialist',email:'demo@fixture.local'},gates:{mfa:true,responsibility:true},homePath:'/imbc/overview'}:
 p==='api/v1/portal-diligence/journal'?{items:[sample],total:1,offset:0,limit:Number(u.searchParams.get('limit')),summary:{reports:1,lowRisk:1,otherRisk:0,pendingRequests:0}}:p==='api/v1/portal-diligence/journal/'+sample.id?{...sample,threadId:null,basis:'Fixture check',report}:p==='api/v1/portal-diligence/journal/companies'?{items:[{profileId:sample.profileId,bin:sample.bin,name:sample.companyName}]}:{items:[],total:0};return route.fulfill({json:value})}
 return send(route,path.join(dist,p.startsWith('assets/')||p.startsWith('fonts/')||/\.(svg|woff2?)$/.test(p)?p:'index.html'))});
 for(const side of ['reference','candidate']){
 const page=await ctx.newPage();const jsErrors=[];page.on('pageerror',e=>jsErrors.push(e.name+': '+e.message));page.setDefaultTimeout(9000);
 await page.goto(side==='candidate'?C+'/imbc/due-diligence':R+'/index.html');if(side==='reference')await page.evaluate(()=>window.drawJournal());const root=page.locator('[data-screen="SME-04"]');
 await root.getByText(sample.companyName,{exact:true}).first().waitFor();await page.evaluate(()=>document.fonts.ready);
 const geometry=await root.evaluate(el=>{const rect=x=>{const b=x.getBoundingClientRect();return{x:b.x,y:b.y+scrollY,width:b.width,height:b.height}};return{documentWidth:document.documentElement.scrollWidth,page:rect(el),parts:Object.fromEntries(['.page-header','.sme-kpis','.sme-kpi','.section-title','.filter-panel','.data-table','.mobile-card-list','.mobile-row-card','.mobile-card-header','.mobile-card-fields'].map(k=>[k,el.querySelector(k)]).filter(([,v])=>v).map(([k,v])=>[k,rect(v)]))}});
 if(geometry.documentWidth>width)throw Error('unexpected horizontal overflow '+locale+' '+width);
 const file=side+'-expert-'+locale+'-'+width+'.png';await page.screenshot({path:path.join(out,file),fullPage:true,animations:'disabled'});pair[side]={geometry,file};
 if(controls && width>768){
   if(side==='reference')await page.evaluate(()=>window.ddFieldExamples());else await root.locator('.page-header button').click();
   const f=page.locator('#sme-company').locator('xpath=ancestor::*[contains(concat(" ",normalize-space(@class)," ")," form-field ")][1]');
   await f.screenshot({path:path.join(out,'company-'+file),animations:'disabled'});
   await page.locator('#sme-dd-form input[type=radio]').nth(1).check();
   const bin=page.locator('#sme-bin');await bin.locator('xpath=ancestor::*[contains(concat(" ",normalize-space(@class)," ")," form-field ")][1]').screenshot({path:path.join(out,'bin-'+file),animations:'disabled'});
   pair[side].field=await bin.evaluate(el=>{const s=getComputedStyle(el);return {height:el.getBoundingClientRect().height,font:s.fontSize,padding:s.paddingInlineStart,radius:s.borderRadius}});
 }
 if(!controls && side==='candidate'){
   if((await root.locator('table').count())!==(width>768?1:0))throw Error('mobile table');
   const create=root.locator('.page-header button');if(width>768){await create.click();await page.locator('#sme-dd-form').waitFor();await page.locator('#sme-basis').fill('Fixture draft');await page.setViewportSize({width:375,height:830});await page.locator('#sme-dd-form').waitFor({state:'detached'});await page.setViewportSize({width,height:900});if(await page.locator('#sme-basis').inputValue()!=='Fixture draft')throw Error('draft lost on rotation');await page.goto(C+'/imbc/due-diligence')}else if(await create.count())throw Error('mobile start action');
   await page.locator('[data-fa=sme-dd-menu]').first().click();await page.getByRole('menuitem').first().click();await page.locator('[data-panel-kind=diligence-report]').waitFor();const tabs=page.getByRole('tab');if(await tabs.count()!==4)throw Error('four report tabs unavailable');await tabs.nth(3).click();if(jsErrors.length)throw Error('browser errors '+jsErrors.join(';'));
 }
 await page.close()}
 summary.push(pair);await ctx.close();await fs.writeFile(path.join(out,'geometry.json'),JSON.stringify(summary,null,2));console.log(locale,width)
}}finally{await browser.close()}
