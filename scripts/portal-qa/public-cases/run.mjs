import assert from 'node:assert/strict';
import { lstatSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { publicOrigin,publicSessions,checkPublicRevision } from './session.mjs';
import { matchesMatrixGet,publicCabinetPlan,publicRoles } from './cabinet-matrix.mjs';
import { assertRoleMenu,expectedRoleMenu } from '../cabinet-navigation.mjs';
import { helpPublication,subscriptionCsv } from './operator-admin.mjs';
import { publicEnquiry } from './enquiry.mjs';
import { publicManufacturerProvision } from './provision-manufacturer.mjs';
import { publicObserverInvitation } from './invite-observer.mjs';
import * as directorUi from '../lps-director.mjs';
import { runDirectorOperator } from '../lps-director-flow.mjs';
async function publicDirectorProject(ctx){assert(ctx.base===publicOrigin&&ctx.writeCases.has('director-project'));await ctx.verifyTarget();return runDirectorOperator(ctx,directorUi);}
import { runOwnedManufacturerCases,caseNames as manufacturerCases } from '../producer-cases/index.mjs';
const exec = promisify(execFile);
const passed='прошёл', failed='упал', untested='не проверен';
export function result(phase, ok, reason) {return {status:ok===true?passed:ok===false?failed:untested,...(reason?{reason}:{}),phase};}
export function producerResult(k,v) {
  if(!v)return false;
  switch(k){
  case 'manufacturer-profile-review':return v.publishedMarkerSeenByOperator===true&&v.acceptedByExpert===true&&v.remarkSeenByOwner===true&&v.unpublishedWhileReturned===true&&v.distinctSubmissions===true;
  case 'anonymous-manufacturer-inquiry':return v.created===true&&v.ownerAnonymityInDtoAndDom===true&&v.manufacturerReplied===true&&v.operatorAndExpertSawReply===true;
  case 'confirmed-cooperation':return v.operatorRegistered===true&&v.pendingCount===0&&v.expertValidated===true&&v.confirmedCount===1&&v.denominator===3;
  case 'manufacturer-survey':return v.manufacturerSubmittedSelectedSite===true&&v.expertFoundSameUnassignedTask===true&&v.manufacturerCanReadOwnRequestAfterReload===true;
  default:return false;
  }
}
const dictionary=(locale)=>JSON.parse(readFileSync(new URL('../../../apps/web/messages/'+locale+'.json',import.meta.url),'utf8'));
function privatePath(path){const s=lstatSync(path);assert(path.startsWith('/')&&s.isFile()&&s.uid===process.getuid()&&!(s.mode & 0o077));return path;}
const denied={manufacturer:'/api/v1/admin/accounts',director:'/api/v1/admin/accounts',observer:'/api/v1/admin/accounts',expert:'/api/v1/admin/accounts',operator:'/api/v1/admin/accounts',administrator:'/api/v1/sme/tasks'};
export async function runPublic({revision,accounts,fixed,operator,writeCases,out,fixtures,provision}){
  assert(/^[a-f0-9]{40}$/.test(revision));const root=out.slice(0,out.lastIndexOf('/'));const st=lstatSync(root);
  assert(out.startsWith('/')&&st.isDirectory()&&st.uid===process.getuid()&&!(st.mode&0o077),'Result requires a private output directory');
  const runId=randomUUID(),report={revision,origin:publicOrigin,runId,started:new Date().toISOString(),mode:fixed?'fixed':'mail',login:{},routes:{},cases:{}};
  const cases={'operator-enquiry':publicEnquiry,'director-project':publicDirectorProject,'observer-invitation':publicObserverInvitation,'help-publication':helpPublication,'subscription-csv':subscriptionCsv};
  for(const name of [...Object.keys(cases),...manufacturerCases])report.cases[name]=result('public',null,'Не запускался');
  const save=()=>{const tmp=out+'.'+randomUUID();writeFileSync(tmp,JSON.stringify(report,null,2)+'\n',{mode:0o600,flag:'wx'});renameSync(tmp,out);};save();
  const invoke=async(kind,fields={})=>{let response;try{response=await exec(privatePath(operator),[kind,revision,...Object.values(fields)],{timeout:45000,maxBuffer:131072});}catch{throw new Error('protected_operator_probe_failed');}return JSON.parse(response.stdout);};
  const verifyOperatorReceipt=async()=>{const r=await invoke('attest');assert(r.sha===revision && r.edge===true && r.ready===true && r.mailOnlyLocal===true && r.externalRelay===false && r.adata===false,'Wrong deployment or delivery policy');};
  // All sensitive values are held in process memory. No HAR, tracing, browser profile export or error bodies.
  await verifyOperatorReceipt();await checkPublicRevision(revision);
  const readMailbox=email=>invoke('mailbox',{email}),browser=await chromium.launch({headless:true,executablePath:process.env.PORTAL_CHROME||undefined,args:['--disable-background-networking','--disable-quic']});
  try{
    const ctx=publicSessions({chrome:browser,accounts,revision,fixed,readMailbox,verifyOperatorReceipt});
    Object.assign(ctx,{revision,runId,writeCases,fixtures,dictionary,readMailbox,accountIds:Object.fromEntries(accounts.map(r=>[r.role,r.id])),
      verifyManufacturerIsolation:async()=>{await verifyOperatorReceipt();return true;},assertQaWrite:ctx.verifyTarget,scopedApiRequest:async(page,url,options)=>{assert(new URL(url).origin===publicOrigin);await ctx.verifyTarget();return page.request.fetch(url,{...options,maxRedirects:0});},
      invitedSubject:async fields=>(await invoke('invited-subject',fields)).subject,
      newOwnedContext:async()=>{await ctx.verifyTarget();const c=await browser.newContext({serviceWorkers:'block'});await c.route('**/*',r=>new URL(r.request().url()).origin===publicOrigin?r.continue():r.abort());return c;}});
    let identityReady=true;
    for(const role of publicRoles){
      let session,step='вход',expanded=false;
      report.routes[role]={};
      try{
        session=await ctx.signIn(role,'en');expanded=Boolean(session.me.manufacturerExtendedAccess??session.me.manufacturerProfilePublished);
        report.login[role]=result('public',true);report.login[role].method=session.kind;
        const plan=publicCabinetPlan(role,expanded),nav=expectedRoleMenu(role,expanded);
        for(const row of plan)report.routes[role][row.path]=result('public',null,'Не запускался');
        const p=session.page;
        for(const row of plan){
          try{
            await checkPublicRevision(revision);
            const match=(r,path,params)=>{const u=new URL(r.url());return u.origin===publicOrigin && r.request().method()==='GET' && matchesMatrixGet(u,path,params);};
            const [html,...apis]=await Promise.all([p.goto(publicOrigin+row.path),p.waitForResponse(r=>match(r,row.api,row.params)),...(row.also??[]).map(path=>p.waitForResponse(r=>match(r,path)))]);
            assert.equal(html.status(),200);for(const r of apis)assert.equal(r.status(),200);
            const actual=new URL(p.url()),target=new URL(row.path,publicOrigin);assert.equal(actual.pathname,target.pathname);
            for(const [k,v] of target.searchParams)assert.equal(actual.searchParams.get(k),v);
            await p.locator(row.selector).first().waitFor({state:'visible'});await assertRoleMenu(p,nav,actual.pathname);
            report.routes[role][row.path]={...result('public',true),documentStatus:200,apiStatus:200};
          }catch(e){report.routes[role][row.path]=result('public',false,e.name==='TimeoutError'?'Не появился ожидаемый ответ API или элемент экрана':'Не совпали адрес, права, данные API или меню');}
          save();
        }
        step='проверка запрета';const d=await session.page.request.get(publicOrigin+denied[role],{maxRedirects:0});assert.equal(d.status(),403);report.login[role].negativeStatus=403;
        if(role==='administrator'){const own=await session.page.request.get(publicOrigin+'/api/v1/profiles/own',{maxRedirects:0});assert.equal(own.status(),404);report.login[role].absentOwnProfileStatus=404;}
        step='выход';await ctx.signOut(session);session=null;report.login[role].logoutStatus=401;
      }catch(e){
        if(!session && step==='вход')for(const row of publicCabinetPlan(role,false))report.routes[role][row.path]=result('public',null,'Вход не пройден');
        report.login[role]=result('public',false,step);identityReady=false;
      }finally{await session?.context.close();save();}
    }
    if(identityReady){
      for(const n of manufacturerCases)if(writeCases.has(n))report.cases[n]=result('public',null,'Нет зарегистрированной, принадлежащей этому прогону тестовой компании');
      ctx.recordProducerCase=async(k,status,detail)=>{
        assert(manufacturerCases.includes(k)&&['passed','failed','untested'].includes(status));
        if(status==='passed'){const good=producerResult(k,detail);report.cases[k]=result('public',good,good?undefined:'Не получено подтверждение сценария');}
        else report.cases[k]=result('public',status==='failed'?false:null,typeof detail==='string'&&/^[a-z_]{3,90}$/.test(detail)?detail:'Не подтверждено');
        save();
      };
      if(manufacturerCases.some(n=>writeCases.has(n))){
        try{
          const lifecycle=provision??publicManufacturerProvision(ctx);
          let own;
          await runOwnedManufacturerCases(ctx,{open:async c=>own=await lifecycle.open(c),close:(c,f)=>lifecycle.close(c,f)});
          if(own&&report.cases['manufacturer-profile-review']?.status===passed)ctx.fixtures={...ctx.fixtures,catalogExport:{bin:own.bin,companyName:own.company}};
        }
        catch{report.fixtureError='Прогон производителя прерван; успешный результат не присвоен';}
      }
      for(const [name,fn] of Object.entries(cases))if(writeCases.has(name)){
        try{const evidence=await fn(ctx);report.cases[name]=result('public',!!evidence.passed,evidence.passed?undefined:(evidence.phase??'Не выполнены требования сценария'));}
        catch{report.cases[name]=result('public',false,'Проверка интерфейса, ответа сервера или прав не прошла');}save();
      }
    }else for(const n of Object.keys(report.cases))report.cases[n]=result('public',null,'Вход, права и выход шести ролей не подтверждены');
    await ctx.verifyTarget();report.finished=new Date().toISOString();save();return report;
  }finally{await browser.close();}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const opt=JSON.parse(readFileSync(privatePath(process.argv[2]),'utf8'));
  try{
    const r=await runPublic({...opt,writeCases:new Set(opt.writeCases),accounts:JSON.parse(readFileSync(privatePath(opt.accountsFile),'utf8'))});
    const rows=[...Object.values(r.login),...Object.values(r.routes).flatMap(Object.values),...Object.values(r.cases)];
    const counts=Object.fromEntries([passed,failed,untested].map(s=>[s,rows.filter(v=>v.status===s).length]));console.log(JSON.stringify(counts));if(counts[failed]||counts[untested])process.exitCode=1;
  }catch(e){console.error(e.message==='protected_operator_probe_failed'?e.message:'public_acceptance_incomplete');process.exitCode=1;}
}
