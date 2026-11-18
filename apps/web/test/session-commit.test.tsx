import { StrictMode,useEffect } from 'react';
import { useQueryClient,type QueryClient } from '@tanstack/react-query';
import { act,render,screen,waitFor } from '@testing-library/react';
import { createMemoryRouter,RouterProvider } from 'react-router';
import { describe,expect,it } from 'vitest';
import { Providers } from '@/components/app/providers';
import { ApiError } from '@/lib/api';
import { createQueryClient } from '@/lib/query-client';
import { meKey,useMe,type Me } from '@/lib/session';
import en from '../messages/en.json';
import { renderRoute } from './support/render';
import { stubApi } from './support/api';
const a:Me={user:{id:'00000000-0000-4000-8000-000000000001',email:'a@fixture.local',fullName:null,organizationId:'00000000-0000-4000-8000-000000000002',organizationType:'operator',role:'operator',locale:'en'},gates:{mfa:true,responsibility:true},homePath:'/dashboard'};
const b:Me={...a,user:{...a.user,organizationId:'00000000-0000-4000-8000-000000000003',organizationType:'observer',role:'observer'}};
let client:QueryClient;
function Reader({name='reader'}:{name?:string}){const me=useMe();return <><span data-testid={name}>{me.status}:{me.data?.user.role??'none'}</span><button onClick={()=>void me.refetch()}>Refetch {name}</button></>;}
function Harness(){const current=useQueryClient();useEffect(()=>{client=current;},[current]);return <Reader/>;}
const start=()=>renderRoute('/probe',{locale:'en',routes:[{path:'/probe',Component:Harness}]});
const stateFacts=()=>{const s=client.getQueryState(meKey)!;return {data:s.data,status:s.status,error:s.error,dataUpdateCount:s.dataUpdateCount,errorUpdateCount:s.errorUpdateCount,dataUpdatedAt:s.dataUpdatedAt,errorUpdatedAt:s.errorUpdatedAt,fetchStatus:s.fetchStatus};};

describe('Me transport outcomes at the public query commit boundary',()=>{
 it.each([200,503])('fetchQuery with the installed reader returns real Me or original error for HTTP%i, never a private carrier',async status=>{
  let calls=0;stubApi({'GET /api/auth/me':()=>Response.json(++calls===1||status===200?a:{status:503,code:'busy',title:'Current transport failure'},{status:calls===1?200:status})});
  start();await screen.findByText('success:operator');let result:unknown,error:unknown;
  await act(async()=>{try{result=await client.fetchQuery({queryKey:meKey,staleTime:0});}catch(value){error=value;}});
  if(status===200){expect(result).toEqual(a);expect(error).toBeUndefined();expect(client.getQueryState(meKey)?.status).toBe('success');}
  else {expect(result).toBeUndefined();expect(error).toBeInstanceOf(ApiError);expect(error).toBe(client.getQueryState(meKey)?.error);expect((error as ApiError).status).toBe(503);expect((error as ApiError).code).toBe('busy');expect(client.getQueryState(meKey)?.status).toBe('error');}
  expect(client.getQueryData(meKey)).toEqual(a);
 });
 it('ordinary current503 refetch stays an error, retaining only old Me, and a real retry200 restores success',async()=>{
  let calls=0;stubApi({'GET /api/auth/me':()=>++calls===2?Response.json({status:503,code:'busy',title:'Current unavailable transport'},{status:503}):Response.json(a)});
  start();await screen.findByText('success:operator');await act(async()=>{await client.refetchQueries({queryKey:meKey});});await screen.findByText('error:operator');expect(client.getQueryState(meKey)?.error).toBeInstanceOf(ApiError);expect(client.getQueryData(meKey)).toEqual(a);
  await act(async()=>{await client.refetchQueries({queryKey:meKey});});await screen.findByText('success:operator');expect(calls).toBe(3);expect(client.getQueryState(meKey)?.error).toBeNull();
 });
 it('multiple observers share one pending request and both retain a newer independent actor through late success',async()=>{
  let calls=0,release:((value:Response)=>void)|undefined;stubApi({'GET /api/auth/me':()=>++calls===1?Response.json(a):new Promise<Response>(resolve=>{release=resolve;})});
  function Multiple(){const current=useQueryClient();useEffect(()=>{client=current;},[current]);return <><Reader name='first'/><Reader name='second'/></>;}
  const {user}=renderRoute('/probe',{locale:'en',routes:[{path:'/probe',Component:Multiple}]});await screen.findAllByText('success:operator');await user.click(screen.getByRole('button',{name:'Refetch first'}));await waitFor(()=>expect(release).toBeDefined());
  await act(async()=>{client.setQueryData(meKey,b);});const before=stateFacts();await act(async()=>{release!(Response.json(a));});expect(stateFacts()).toEqual(before);await waitFor(()=>{expect(screen.getByTestId('first').textContent).toBe('success:observer');expect(screen.getByTestId('second').textContent).toBe('success:observer');});expect(calls).toBe(2);
 });
 it('StrictMode cold-load has a real AbortSignal cancellation and a real fresh successful read',async()=>{
  let calls=0,aborts=0;stubApi({'GET /api/auth/me':(_url,init)=>new Promise<Response>((resolve,reject)=>{calls++;expect(init?.signal).toBeTruthy();const timer=setTimeout(()=>resolve(Response.json(a)),20);const cancel=()=>{aborts++;clearTimeout(timer);reject(new DOMException('Request cancelled','AbortError'));};if(init!.signal!.aborted)cancel();else init!.signal!.addEventListener('abort',cancel,{once:true});})});
  const current=createQueryClient();current.setDefaultOptions({queries:{retry:false}});const router=createMemoryRouter([{path:'/probe',Component:Harness}],{initialEntries:['/probe']});
  try{render(<StrictMode><Providers initialLocale='en' initialMessages={en} queryClient={current}><RouterProvider router={router}/></Providers></StrictMode>);await screen.findByText('success:operator');expect(calls).toBeGreaterThan(1);expect(aborts).toBeGreaterThan(0);expect(current.getQueryData(meKey)).toEqual(a);expect(current.getQueryState(meKey)?.status).toBe('success');}
  finally{router.dispose();current.clear();}
 });
 it.each([0,4,5,8,12].flatMap(depth=>['success','failure'].flatMap(outcome=>['identity','refusal'].map(publication=>({depth,outcome,publication})))))(
  '$outcome completion with depth$depth never publishes stale facts after fresh $publication',async({depth,outcome,publication})=>{
   let calls=0,published=false,before:ReturnType<typeof stateFacts>|undefined;const events:Array<{data:unknown,status:string,error:unknown}>=[],refusal=new ApiError(403,'forbidden','Current explicit authority refusal');
   stubApi({'GET /api/auth/me':()=>{if(++calls===1)return Response.json(a);const response=outcome==='success'?Response.json(a):Response.json({status:503,code:'busy',title:'Old transport failure'},{status:503}),read=response.json.bind(response);response.json=async()=>{const value=await read();const queue=(remaining:number)=>queueMicrotask(()=>{if(remaining)queue(remaining-1);else{published=true;if(publication==='identity')client.setQueryData(meKey,b);else{const q=client.getQueryCache().find({queryKey:meKey,exact:true})!;q.setState({status:'error',error:refusal,errorUpdateCount:q.state.errorUpdateCount+1,errorUpdatedAt:Date.now()});}before=stateFacts();}});queue(depth);return value;};return response;}});
   const{user}=start();await screen.findByText('success:operator');const stop=client.getQueryCache().subscribe(event=>{if(published&&event.type==='updated'&&event.query.queryKey[0]==='auth'&&event.query.queryKey[1]==='me')events.push({data:event.query.state.data,status:event.query.state.status,error:event.query.state.error});});
   try{await user.click(screen.getByRole('button',{name:'Refetch reader'}));await waitFor(()=>expect(before).toBeDefined());await act(async()=>{await Promise.resolve();await Promise.resolve();});expect(stateFacts()).toEqual(before);expect(events.every(value=>publication==='identity'?value.status==='success'&&JSON.stringify(value.data)===JSON.stringify(b):value.status==='error'&&value.error===refusal)).toBe(true);}
   finally{stop();}
  });
});
