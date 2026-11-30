// Local built UI only: verifies actual file bytes in Chromium with production CSP and exact version URLs.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createRequire} from 'node:module';
import {chromium} from 'playwright';
const web=path.resolve('apps/web'),dist=path.join(web,'dist'), origin='http://127.0.0.1:46365';
const {zipSync,strToU8}=createRequire(path.join(web,'package.json'))('fflate');
const id=(n)=>'20000000-0000-4000-8000-'+String(n).padStart(12,'0');
function pdf(){
 const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>'];
 for(const color of ['1 0 0','0 0 1']){const stream=color+' rg 10 10 120 100 re f\n';objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << >> /Contents ${objects.length+2} 0 R >>`,`<< /Length ${stream.length} >>\nstream\n${stream}endstream`);}
 let data='%PDF-1.4\n',xref='0000000000 65535 f \n';
 for(const [i,obj] of objects.entries()){xref+=String(data.length).padStart(10,'0')+' 00000 n \n';data+=(i+1)+' 0 obj\n'+obj+'\nendobj\n';}
 const start=data.length,n=objects.length+1;return Buffer.from(data+'xref\n0 '+n+'\n'+xref+'trailer\n<< /Root 1 0 R /Size '+n+' >>\nstartxref\n'+start+'\n%%EOF','ascii');
}
const word='application/vnd.openxmlformats-officedocument.wordprocessingml.document',excel='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const sheet=zipSync(Object.fromEntries(Object.entries({
 'xl/workbook.xml':'<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Training" r:id="r1"/></sheets></workbook>',
 'xl/_rels/workbook.xml.rels':'<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
 'xl/worksheets/sheet1.xml':'<worksheet><sheetData><row><c r="A1" t="inlineStr"><is><t>Training completed</t></is></c></row></sheetData></worksheet>'
}).map(([name,value])=>[name,strToU8(value)])));
const samples=[
 ['chart.png','image/png',await fs.readFile('apps/api/test/fixtures/files/sample.png')],
 ['training.pdf','application/pdf',pdf()],
 ['manager.docx',word,await fs.readFile('apps/api/test/fixtures/files/sample.docx')],
 ['training.xlsx',excel,sheet],['unavailable.pdf','application/pdf',Buffer.from('fixture')]];
const date='2026-11-12T10:00:00.000Z',files=samples.map(([originalName,mediaType,data],i)=>({fileId:id(100+i),versionId:id(130+i),versionNumber:i+2,originalName,mediaType,byteSize:data.length,contentAvailable:i<4,canDownload:i<4,uploadedAt:date}));
const kinds=['main_information','contacts','personnel','products','production','certificates','documents'],metas=kinds.map((kind,i)=>({kind,available:true,profileStatus:'draft',revisionId:id(9+i),revisionState:'working',revisionOrigin:'manufacturer',editVersion:1,savedAt:null,readOnly:false,hasWorkingChanges:false,completeness:{percent:0,missing:[]}}));
const receipt={formats:[],readVersions:[]},unexpected=[];
const browser=await chromium.launch({headless:true,...(process.env.PORTAL_CHROME?{executablePath:process.env.PORTAL_CHROME}:{})});
try{
 const context=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:'block'});await context.addCookies([{name:'NEXT_LOCALE',value:'en',url:origin}]);
 await context.route('**/*',async(route)=>{const u=new URL(route.request().url());
  if(u.origin!==origin||route.request().method()!=='GET')return route.abort();
  const asset=u.pathname.slice(1), n=files.findIndex(f=>u.pathname==='/api/v1/files/'+f.fileId+'/content');
  if(n>=0){const f=files[n];if(!f.canDownload||u.searchParams.get('version')!==String(f.versionNumber)){unexpected.push('unavailable-version');return route.fulfill({status:403});}
   receipt.readVersions.push(f.versionNumber);return route.fulfill({headers:{'content-type':f.mediaType,'content-disposition':'attachment; filename="fixture"','x-content-type-options':'nosniff'},body:Buffer.from(samples[n][2])});}
  if(u.pathname.startsWith('/api/')){const values={
   '/api/auth/me':{user:{id:id(1),email:'owner@example.local',fullName:null,role:'manufacturer',organizationId:id(2),organizationType:'manufacturer',locale:'en'},gates:{mfa:true,responsibility:true},homePath:'/profile',otpDelivery:'email'},
   '/api/v1/profiles/own':{profileId:id(3),organizationName:'Synthetic Works',bin:'241200000061',status:'draft',hasPendingChanges:false,updateStatus:null,tier:null,completenessPct:0,registeredAt:date,verifiedAt:null},
   '/api/v1/profiles/own/sections':{profileId:id(3),profileStatus:'draft',hasPendingChanges:false,readOnly:false,completenessPct:0,sections:metas},
   '/api/v1/profiles/own/sections/personnel':{...metas[2],data:{editable:{managersCount:4,engineersCount:4,productionWorkersCount:6,nonresidentCount:1,citizenCount:13,organisationChartIds:[files[0].fileId],cvFileIds:files.slice(1).map(f=>f.fileId)},totalHeadcount:14,citizenSharePct:93,organisationCharts:files.slice(0,1),cvs:files.slice(1)}},
   '/api/v1/profiles/own/submission':{profileId:id(3),profileStatus:'draft',activeAssignmentId:null,hasUnsubmittedChanges:false},
   '/api/v1/profiles/own/portal':{accountId:id(1),organizationId:id(2),profileId:id(3),organizationName:'Synthetic Works',bin:'241200000061',lifecycle:'draft',published:false,visibleToOperators:false,canEdit:true,returnedSections:[],menu:['overview','profile'],overallCompleteness:0},
   '/api/v1/notifications':{items:[],total:0,unread:0},'/api/v1/inquiries/badge':{count:0}
  };return route.fulfill({status:values[u.pathname]?200:404,json:values[u.pathname]??{}});}
  const file=asset.startsWith('assets/')?asset:'index.html',ext=file.split('.').at(-1);
  const mime={js:'text/javascript',mjs:'application/octet-stream',css:'text/css',svg:'image/svg+xml',woff2:'font/woff2',html:'text/html',png:'image/png'};
  const headers={'content-type':mime[ext]??'application/octet-stream','x-content-type-options':'nosniff'};
  if(ext==='html')headers['content-security-policy']="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'";
  return route.fulfill({headers,body:await fs.readFile(path.join(dist,file))});
 });
 const page=await context.newPage();page.on('pageerror',()=>unexpected.push('page-error'));await page.goto(origin+'/profile/personnel');
 const row=(i)=>page.locator('li.mfr-staff-file').filter({hasText:files[i].originalName});
 await row(0).waitFor();assert.equal(await row(4).getByRole('button',{name:'View',exact:true}).count(),0);assert.deepEqual(receipt.readVersions,[]);
 for(let i=0;i<4;i++){
  await row(i).getByRole('button',{name:'View',exact:true}).click();const dialog=page.getByRole('dialog',{name:files[i].originalName});
  if(i===0)await dialog.locator('img').evaluate(async(img)=>{await img.decode();if(!img.naturalWidth)throw Error('image empty');});
  if(i===1){const pixels=(canvas)=>[...canvas.getContext("2d").getImageData(Math.floor(canvas.width/4),Math.floor(canvas.height*0.75),1,1).data].slice(0,3);
    const first=dialog.locator('canvas[data-rendered-page="1"]');await first.waitFor();assert.deepEqual(await first.evaluate(pixels),[255,0,0]);
    await dialog.getByRole('button',{name:'Next page'}).click();const second=dialog.locator('canvas[data-rendered-page="2"]');await second.waitFor();assert.deepEqual(await second.evaluate(pixels),[0,0,255]);}
  if(i===2)await dialog.locator('.mfr-office-preview').getByText('IMBC',{exact:true}).waitFor();
  if(i===3)await dialog.locator('.mfr-office-preview').getByText('Training completed',{exact:true}).waitFor();
  receipt.formats.push(files[i].originalName.split('.').at(-1));await dialog.getByRole('button',{name:'Close',exact:true}).click();
 }
 assert.deepEqual(unexpected,[]);assert.deepEqual(receipt.readVersions,[2,3,4,5]);console.log(JSON.stringify(receipt));await context.close();
}finally{await browser.close();}
