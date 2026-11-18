import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { Providers } from "@/components/app/providers";
import { createQueryClient } from "@/lib/query-client";
import en from "../messages/en.json";
import { StrictMode,useEffect,useState } from 'react';
import { focusManager,useQueryClient,type QueryClient } from '@tanstack/react-query';
import { act,render,screen,waitFor } from '@testing-library/react';
import { afterEach,describe,expect,it,vi } from 'vitest';
import { api,ApiError } from '@/lib/api';
import { meKey,useMe,type Me } from '@/lib/session';
import { renderRoute } from './support/render';
import { stubApi } from './support/api';
const a:Me={user:{id:'00000000-0000-4000-8000-000000000001',organizationId:'00000000-0000-4000-8000-000000000002',organizationType:'operator',role:'operator',fullName:null,email:'a@fixture.local',locale:'en'},gates:{mfa:true,responsibility:true},homePath:'/dashboard'};
const newer=(patch:Partial<Me['user']>,gates=a.gates):Me=>({...a,user:{...a.user,...patch},gates});
const b=newer({role:'observer',organizationType:'observer',organizationId:'00000000-0000-4000-8000-000000000003'});
let client:QueryClient;
function Reader(){const me=useMe();return <><span data-testid="identity">{me.data?.user.role??'none'}:{me.data?.user.organizationId??'none'}</span><span data-testid="status">{me.status}</span><button onClick={()=>void me.refetch()}>Refetch</button></>;}
function Harness(){const activeClient=useQueryClient();useEffect(()=>{client=activeClient;},[activeClient]);const[show,setShow]=useState(true);return <>{show&&<Reader/>}<button onClick={()=>void api<Me>('/auth/me').then(value=>client.setQueryData(meKey,value),error=>{const query=client.getQueryCache().find({queryKey:meKey,exact:true});if(query)query.setState({error,status:'error',errorUpdateCount:query.state.errorUpdateCount+1,errorUpdatedAt:Date.now()});})}>Independent probe</button><button onClick={()=>{setShow(false);client.removeQueries({queryKey:meKey});}}>Remove session</button><button onClick={()=>{setShow(false);client.clear();}}>Clear logout</button></>;}
const start=()=>renderRoute('/probe',{locale:'en',routes:[{path:'/probe',Component:Harness}]});
afterEach(()=>focusManager.setFocused(undefined));

const ownRouters:ReturnType<typeof createMemoryRouter>[]=[];
afterEach(()=>{for(const r of ownRouters)r.dispose();ownRouters.length=0;vi.restoreAllMocks();});
function strictStart(){
 const queryClient=createQueryClient();queryClient.setDefaultOptions({queries:{retry:false}});
 const router=createMemoryRouter([{path:"/probe",Component:Harness}],{initialEntries:["/probe"]});ownRouters.push(router);
 const user=userEvent.setup();
 render(<StrictMode><Providers initialLocale="en" initialMessages={en} queryClient={queryClient}><RouterProvider router={router}/></Providers></StrictMode>);
 return {user,queryClient};
}
const stateFacts=()=>{const s=client.getQueryState(meKey)!;return {data:s.data,status:s.status,error:s.error,dataUpdateCount:s.dataUpdateCount,errorUpdateCount:s.errorUpdateCount,dataUpdatedAt:s.dataUpdatedAt,errorUpdatedAt:s.errorUpdatedAt,fetchStatus:s.fetchStatus};};
describe("Astra shared Me current query lifetime",()=>{
 it("root StrictMode with real abort transport loads, shows actual503 and recovers freshB",async()=>{
  let aborted=0,phase="a";
  stubApi({"GET /api/auth/me":(_url,init)=>phase==="error"?Response.json({status:503,code:"busy",title:"busy"},{status:503}):new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>resolve(Response.json(phase==="a"?a:b)),15);
   const abort=()=>{aborted++;clearTimeout(timer);reject(new DOMException("Aborted","AbortError"));};
   if(init?.signal?.aborted)abort();else init?.signal?.addEventListener("abort",abort,{once:true});
  })});
  const{user}=strictStart();await screen.findByText("operator:"+a.user.organizationId);expect(aborted).toBeGreaterThan(0);
  phase="error";await user.click(screen.getByRole("button",{name:"Refetch"}));await waitFor(()=>expect(client.getQueryState(meKey)?.status).toBe("error"));expect(client.getQueryState(meKey)?.error).toBeInstanceOf(ApiError);
  phase="b";await user.click(screen.getByRole("button",{name:"Refetch"}));await waitFor(()=>expect(client.getQueryData(meKey)).toEqual(b));expect(client.getQueryState(meKey)?.status).toBe("success");
 });
 it("replacement refetch generation survives late resolution of its cancelled predecessor",async()=>{
  let count=0;const releases:Array<(r:Response)=>void>=[];
  const mock=stubApi({"GET /api/auth/me":()=>++count===1?Response.json(a):new Promise(resolve=>releases.push(resolve))});
  const{user}=start();await screen.findByText("operator:"+a.user.organizationId);
  await user.click(screen.getByRole("button",{name:"Refetch"}));await waitFor(()=>expect(releases.length).toBe(1));
  await user.click(screen.getByRole("button",{name:"Refetch"}));await waitFor(()=>expect(releases.length).toBe(2));
  await act(async()=>releases[1](Response.json(b)));await waitFor(()=>expect(client.getQueryData(meKey)).toEqual(b));const before=stateFacts();
  await act(async()=>releases[0](Response.json(a)));expect(stateFacts()).toEqual(before);expect(mock.mock.calls[1][1]?.signal?.aborted).toBe(true);
 });
 it("removing then recreating the same cache key leaves new Query object untouched by old completion",async()=>{
  let release!:(r:Response)=>void,count=0;
  stubApi({"GET /api/auth/me":()=>++count===1?new Promise(resolve=>{release=resolve;}):Response.json(b)});
  function Recreate(){const c=useQueryClient();useEffect(()=>{client=c;},[c]);const[show,setShow]=useState(true);return <>{show&&<Reader/>}<button onClick={()=>{setShow(false);c.removeQueries({queryKey:meKey});}}>Remove</button><button onClick={()=>setShow(true)}>Return</button></>;}
  const{user}=renderRoute('/probe',{locale:'en',routes:[{path:'/probe',Component:Recreate}]});await waitFor(()=>expect(release).toBeTypeOf("function"));
  const old=client.getQueryCache().find({queryKey:meKey});await user.click(screen.getByRole('button',{name:'Remove'}));await user.click(screen.getByRole('button',{name:'Return'}));
  await screen.findByText("observer:"+b.user.organizationId);expect(client.getQueryCache().find({queryKey:meKey})).not.toBe(old);const before=stateFacts();
  await act(async()=>release(Response.json(a)));expect(stateFacts()).toEqual(before);
 });
 it.each([0,1,2,3,4,5,6])("publication after %i response microtasks preserves exact independently committed state",async depth=>{
  let count=0,before:ReturnType<typeof stateFacts>|undefined;
  stubApi({"GET /api/auth/me":()=>{count++;if(count===1)return Response.json(a);const response=Response.json(a),read=response.json.bind(response);
   response.json=async()=>{const value=await read();const publish=(remaining:number)=>queueMicrotask(()=>{if(remaining)publish(remaining-1);else{client.setQueryData(meKey,b);before=stateFacts();}});publish(depth);return value;};return response;
  }});
  const{user}=start();await screen.findByText("operator:"+a.user.organizationId);await user.click(screen.getByRole('button',{name:'Refetch'}));
  await waitFor(()=>expect(before).toBeDefined());await act(async()=>{await Promise.resolve();await Promise.resolve();});
  expect(client.getQueryData(meKey)).toEqual(b);expect(stateFacts()).toEqual(before);
 });
 it("unmounting one of two readers does not abort the shared read still used by another",async()=>{
  let release!:(r:Response)=>void,signal:AbortSignal|undefined;
  const calls=stubApi({"GET /api/auth/me":(_url,init)=>{signal=init?.signal??undefined;return new Promise(resolve=>{release=resolve;});}});
  function Two(){const c=useQueryClient();useEffect(()=>{client=c;},[c]);const[left,setLeft]=useState(true);return <>{left&&<Reader/>}<Reader/><button onClick={()=>setLeft(false)}>Hide left</button></>;}
  const{user}=renderRoute('/probe',{locale:'en',routes:[{path:'/probe',Component:Two}]});await waitFor(()=>expect(release).toBeTypeOf('function'));await user.click(screen.getByRole('button',{name:'Hide left'}));expect(signal?.aborted).toBe(false);
  await act(async()=>release(Response.json(b)));await screen.findByText("observer:"+b.user.organizationId);expect(calls.mock.calls).toHaveLength(1);expect(client.getQueryState(meKey)?.status).toBe('success');
 });
});
