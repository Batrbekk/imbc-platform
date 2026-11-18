import { useEffect } from 'react';
import { useQueryClient,type QueryClient } from '@tanstack/react-query';
import { act,screen,waitFor,within } from '@testing-library/react';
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
const a:Me={user:{id,email:'fixture@lps.local',fullName:null,organizationId:refId,organizationType:'operator',role:'operator',locale:'en'},gates:{mfa:true,responsibility:true},homePath:'/dashboard'},b:Me={...a,user:{...a.user,organizationId:'00000000-0000-4000-8000-000000000003',role:'observer',organizationType:'observer'}};
const error=(status:number)=>Response.json({status,code:status===503?'busy':'forbidden',title:'Actual read response'},{status});
function mount(extra:Record<string,ApiReply>={}){
 let client:QueryClient;const calls=stubApi({'GET /api/auth/me':{body:a},'GET /api/v1/lps/operator/entries':{body:list},'GET /api/v1/lps/operator/dashboard':{body:dashboard},[`GET /api/v1/lps/operator/entries/${id}`]:{body:row},...extra});
 function Harness(){const current=useQueryClient();useEffect(()=>{client=current;},[current]);return <><button onClick={()=>void api<Me>('/auth/me').then(value=>current.setQueryData(meKey,value))}>Observe independent identity</button><OperatorLpsPage/></>;}
 const rendered=renderRoute('/lps/operator',{locale:'en',routes:[{path:'/lps/operator',Component:Harness}]});
 return {...rendered,calls,get client(){return client!;}};
}
const open=async(user:ReturnType<typeof renderRoute>['user'])=>{await user.click(within(await screen.findByRole('table')).getByRole('button',{name:en.lpsOperator.openDetails.replace('{company}',row.company.name)}));await within(await screen.findByRole('dialog')).findByText(row.scopeDescription);};
const refetchDetail=(client:QueryClient)=>client.refetchQueries({predicate:q=>q.queryKey[0]==='lps-operator'&&q.queryKey[2]==='detail'});
const privateHidden=()=>{expect(screen.queryByRole('table',{hidden:true})).toBeNull();expect(screen.queryByRole('dialog',{hidden:true})).toBeNull();expect(screen.queryByText(row.company.name)).toBeNull();expect(screen.queryByText(row.scopeDescription)).toBeNull();};
describe('Operator explicit scope recovery and refusal memory',()=>{
 it('batched detail403 then503 remembers the actual denial without any intervening Me/G200',async()=>{
  let status=200;const m=mount({[`GET /api/v1/lps/operator/entries/${id}`]:()=>status===200?Response.json(row):error(status)});await open(m.user);
  await act(async()=>{status=403;await refetchDetail(m.client);status=503;await refetchDetail(m.client);});await screen.findByText(en.lpsOperator.forbidden);privateHidden();expect(m.calls.mock.calls.filter(([url])=>String(url)==='/api/auth/me')).toHaveLength(1);
 });
 it('Me200 and list/facets200 cannot clear a retained detail refusal while its fresh detail response is pending',async()=>{
  let status=200,release:((value:Response)=>void)|undefined;const m=mount({[`GET /api/v1/lps/operator/entries/${id}`]:()=>status===200?Response.json(row):status===403?error(403):new Promise<Response>(resolve=>{release=resolve;})});await open(m.user);status=403;await act(async()=>{await refetchDetail(m.client);});await screen.findByText(en.lpsOperator.forbidden);
  status=202;await m.user.click(screen.getByRole('button',{name:en.lpsOperator.retry}));await waitFor(()=>expect(release).toBeDefined());expect(m.client.getQueryState(meKey)?.status).toBe('success');privateHidden();
  status=200;await act(async()=>{release!(Response.json(row));});await screen.findByRole('table');expect(screen.queryByText(en.lpsOperator.forbidden)).toBeNull();
 });
 it('a denied facets action keeps the barrier after Me/list/detail200, until an explicit fully successful retry',async()=>{
  let detail=200,facets=200;const m=mount({[`GET /api/v1/lps/operator/entries/${id}`]:()=>detail===200?Response.json(row):error(detail),'GET /api/v1/lps/operator/dashboard':()=>facets===200?Response.json(dashboard):error(facets)});await open(m.user);detail=403;await act(async()=>{await refetchDetail(m.client);});await screen.findByText(en.lpsOperator.forbidden);
  detail=200;facets=403;await m.user.click(screen.getByRole('button',{name:en.lpsOperator.retry}));await screen.findByRole('button',{name:en.lpsOperator.retry});privateHidden();facets=200;await m.user.click(screen.getByRole('button',{name:en.lpsOperator.retry}));await screen.findByRole('table');
 });
 it('an independent new actor while recovery Me is pending prevents all old-context G probes and cache replacement',async()=>{
  let detail=200,authCount=0,release:((value:Response)=>void)|undefined;const m=mount({'GET /api/auth/me':()=>++authCount===1?Response.json(a):authCount===2?new Promise<Response>(resolve=>{release=resolve;}):Response.json(b),[`GET /api/v1/lps/operator/entries/${id}`]:()=>detail===200?Response.json(row):error(detail)});await open(m.user);detail=403;await act(async()=>{await refetchDetail(m.client);});await screen.findByText(en.lpsOperator.forbidden);
  await m.user.click(screen.getByRole('button',{name:en.lpsOperator.retry}));await waitFor(()=>expect(release).toBeDefined());await m.user.click(screen.getByRole('button',{name:'Observe independent identity'}));await waitFor(()=>expect(m.client.getQueryData(meKey)).toEqual(b));const atB=m.calls.mock.calls.filter(([url])=>String(url).includes('/v1/lps')).length;
  await act(async()=>{release!(Response.json(a));});await screen.findByText(en.lpsOperator.forbidden);privateHidden();expect(m.client.getQueryData(meKey)).toEqual(b);expect(m.calls.mock.calls.filter(([url])=>String(url).includes('/v1/lps'))).toHaveLength(atB);
 });
 it('a filter URL change while recovery G is pending makes the old completion inert, preserving refusal until a new explicit intent',async()=>{
  let detail=200,release:((value:Response)=>void)|undefined;const m=mount({[`GET /api/v1/lps/operator/entries/${id}`]:()=>detail===200?Response.json(row):detail===403?error(403):new Promise<Response>(resolve=>{release=resolve;})});await open(m.user);detail=403;await act(async()=>{await refetchDetail(m.client);});await screen.findByText(en.lpsOperator.forbidden);detail=202;
  await m.user.click(screen.getByRole('button',{name:en.lpsOperator.retry}));await waitFor(()=>expect(release).toBeDefined());await act(async()=>{await m.router.navigate('/lps/operator?q=New');});detail=200;await act(async()=>{release!(Response.json(row));});await screen.findByText(en.lpsOperator.forbidden);privateHidden();expect(new URLSearchParams(m.router.state.location.search).get('q')).toBe('New');
  await m.user.click(screen.getByRole('button',{name:en.lpsOperator.retry}));await screen.findByRole('table');expect(new URLSearchParams(m.router.state.location.search).get('q')).toBe('New');
 });
});
