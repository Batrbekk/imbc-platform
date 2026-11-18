import { StrictMode,useEffect } from 'react';
import { useQueryClient,type QueryClient } from '@tanstack/react-query';
import { act,screen,waitFor } from '@testing-library/react';
import { describe,expect,it } from 'vitest';
import { api } from '@/lib/api';
import { meKey,type Me } from '@/lib/session';
import { OperatorLpsPage } from '@/routes/app/lps-operator';
import en from '../messages/en.json';
import { renderRoute } from './support/render';
import { stubApi,type ApiReply } from './support/api';
const id='00000000-0000-4000-8000-000000000001',refId='00000000-0000-4000-8000-000000000002',ref={id:refId,code:'A',names:{en:'Permitted group',ru:null,kk:null}};
const row={id,company:{id:refId,name:'Permitted company'},scopeDescription:'Permitted scope',status:ref,commodityGroups:[ref],regions:[],plannedLaunch:null,lastUpdatedOn:null};
const list={items:[row],total:1,offset:0,limit:50},dashboard={totalEntries:1,totalCompanies:1,statuses:[{reference:ref,count:1}],commodityGroups:[{reference:ref,count:1}],regions:[{reference:null,count:1}]};
const a:Me={user:{id,email:'fixture@lps.local',fullName:null,organizationId:refId,organizationType:'operator',role:'operator',locale:'en'},gates:{mfa:true,responsibility:true},homePath:'/dashboard'};
const error=(status:number)=>Response.json({status,code:status===503?'busy':'forbidden',title:'Actual read response'},{status});
function mount(extra:Record<string,ApiReply>={},strict=false){
 let client:QueryClient;const calls=stubApi({'GET /api/auth/me':{body:a},'GET /api/v1/lps/operator/entries':{body:list},'GET /api/v1/lps/operator/dashboard':{body:dashboard},[`GET /api/v1/lps/operator/entries/${id}`]:{body:row},...extra});
 function Harness(){const current=useQueryClient();useEffect(()=>{client=current;},[current]);return <><button onClick={()=>void api<Me>('/auth/me').then(value=>current.setQueryData(meKey,value))}>Observe independent identity</button><OperatorLpsPage/></>;}
 const rendered=renderRoute('/lps/operator',{locale:'en',routes:[{path:'/lps/operator',Component:()=>strict?<StrictMode><Harness/></StrictMode>:<Harness/>}]});
 return {...rendered,calls,get client(){return client!;}};
}
const privateHidden=()=>{expect(screen.queryByRole('table',{hidden:true})).toBeNull();expect(screen.queryByRole('dialog',{hidden:true})).toBeNull();expect(screen.queryByText(row.company.name)).toBeNull();expect(screen.queryByText(row.scopeDescription)).toBeNull();};
describe('Astra early terminal while another direct proof remains pending',()=>{
 it.each([['entries',403],['dashboard',403],['dashboard',503]] as const)('settled %s:%s is handled while the other proof is held',async(settledKind,settledStatus)=>{
  type Pending={kind:'entries'|'dashboard';signal:AbortSignal|null|undefined;resolve:(value:Response)=>void};
  let phase:'normal'|'failed'|'recover'='normal';const pending:Pending[]=[];
  const get=(kind:'entries'|'dashboard')=>(_url:unknown,init?:RequestInit)=>{
   if(phase==='recover')return new Promise<Response>(resolve=>pending.push({kind,signal:init?.signal,resolve}));
   return phase==='failed'&&kind==='entries'?error(503):Response.json(kind==='entries'?list:dashboard);
  };
  const m=mount({'GET /api/v1/lps/operator/entries':get('entries'),'GET /api/v1/lps/operator/dashboard':get('dashboard')});
  await screen.findByRole('table');phase='failed';await act(async()=>{await m.client.refetchQueries({predicate:q=>q.queryKey[0]==='lps-operator'&&q.queryKey[2]==='entries'});});await screen.findByText(en.lpsOperator.busy);
  phase='recover';await m.user.click(screen.getByRole('button',{name:en.lpsOperator.retry}));
  await waitFor(()=>expect(pending.length).toBeGreaterThanOrEqual(4));
  const direct=pending.filter(x=>x.signal&&pending.some(y=>y!==x&&y.signal===x.signal&&y.kind!==x.kind));
  expect(direct).toHaveLength(2);expect(direct[0]!.signal?.aborted).toBe(false);
  await act(async()=>{for(const p of pending.filter(x=>!direct.includes(x)))p.resolve(Response.json(p.kind==='entries'?list:dashboard));});
  try{
   await act(async()=>{direct.find(x=>x.kind===settledKind)!.resolve(error(settledStatus));});
   if(settledStatus===403){await screen.findByText(en.lpsOperator.forbidden);privateHidden();}
   else{await screen.findByRole('table');expect(screen.queryByText(en.lpsOperator.forbidden)).toBeNull();}
  }finally{await act(async()=>{direct.find(x=>x.kind!==settledKind)!.resolve(error(503));});}
 });
});
