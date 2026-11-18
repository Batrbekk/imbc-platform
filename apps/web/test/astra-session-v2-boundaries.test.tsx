import {useEffect} from 'react';
import {CancelledError,useQueryClient,type QueryClient} from '@tanstack/react-query';
import {act,screen,waitFor} from '@testing-library/react';
import {describe,it,expect} from 'vitest';
import {useMe,meKey,type Me} from '@/lib/session';
import {ApiError} from '@/lib/api';
import {renderRoute} from './support/render';
import {stubApi} from './support/api';
const a:Me={user:{id:'00000000-0000-4000-8000-000000000001',email:'a@probe.local',fullName:null,role:'operator',organizationId:'00000000-0000-4000-8000-000000000002',organizationType:'operator',locale:'en'},gates:{mfa:true,responsibility:true},homePath:'/dashboard'};
const b:Me={...a,user:{...a.user,organizationId:'00000000-0000-4000-8000-000000000003'}};
let client:QueryClient,current:ReturnType<typeof useMe>;
function Reader(){const c=useQueryClient(),m=useMe();useEffect(()=>{client=c;current=m;},[c,m]);return <p>{m.status}:{m.data?.user.organizationId??'none'}</p>;}
const start=()=>renderRoute('/probe',{locale:'en',routes:[{path:'/probe',Component:Reader}]});
const facts=()=>{const s=client.getQueryState(meKey)!;return {data:s.data,error:s.error,status:s.status,dataCount:s.dataUpdateCount,errorCount:s.errorUpdateCount,dataAt:s.dataUpdatedAt,errorAt:s.errorUpdatedAt};};
describe('Astra shared Me v2 public boundaries',()=>{
 it.each([401,403,503])('cold%i/refetch returns original errors without caching carriers, then legitimate fresh actor succeeds',async status=>{
  let fail=true;
  stubApi({'GET /api/auth/me':()=>fail?Response.json({status,code:'probe_refusal',title:'Current failure'},{status}):Response.json(b)});
  start();await screen.findByText('error:none');expect(current.error).toBeInstanceOf(ApiError);expect(client.getQueryData(meKey)).toBeUndefined();
  let error:unknown;await act(async()=>{try{await current.refetch({throwOnError:true});}catch(value){error=value;}});
  expect(error).toBeInstanceOf(ApiError);expect(error).toBe(client.getQueryState(meKey)?.error);expect(client.getQueryData(meKey)).toBeUndefined();
  let result:Awaited<ReturnType<typeof current.refetch>>|undefined;
  await act(async()=>{result=await current.refetch({throwOnError:false});});expect(result!.isError).toBe(true);expect(result!.data).toBeUndefined();expect(result!.error).toBeInstanceOf(ApiError);expect(client.getQueryData(meKey)).toBeUndefined();
  fail=false;await act(async()=>{result=await current.refetch();});expect(result!.data).toEqual(b);expect(result!.error).toBeNull();expect(client.getQueryData(meKey)).toEqual(b);await screen.findByText('success:'+b.user.organizationId);
 });
 it.each(['mfa','responsibility','aba'].flatMap(kind=>[200,503].map(status=>({kind,status}))))('resolved old$status cannot replace fresh $kind counters, timestamps or event stream',async({kind,status})=>{
  let calls=0,published=false,before:ReturnType<typeof facts>|undefined;const observed:ReturnType<typeof facts>[]=[],expected=kind==='aba'?a:{...a,gates:{...a.gates,[kind]:false}};
  stubApi({'GET /api/auth/me':()=>{if(++calls===1)return Response.json(a);const res=status===200?Response.json(a):Response.json({status,code:'old_failure',title:'Old failure'},{status}),read=res.json.bind(res);res.json=async()=>{const value=await read();const queue=(left:number)=>queueMicrotask(()=>{if(left)queue(left-1);else{if(kind==='aba')client.setQueryData(meKey,b,{updatedAt:123456780});published=true;client.setQueryData(meKey,expected,{updatedAt:123456789});before=facts();}});queue(status===200?4:5);return value;};return res;}});
  start();await screen.findByText('success:'+a.user.organizationId);const stop=client.getQueryCache().subscribe(e=>{if(published&&e.type==='updated'&&e.query.queryKey[0]==='auth'&&e.query.queryKey[1]==='me')observed.push(facts());});
  try{await act(async()=>{await current.refetch();});await waitFor(()=>expect(before).toBeDefined());expect(facts()).toEqual(before);const tail=observed;expect(tail.every(v=>v.status==='success'&&JSON.stringify(v.data)===JSON.stringify(expected))).toBe(true);expect(client.getQueryData(meKey)).toEqual(expected);}
  finally{stop();}
 });
 it.each([200,503])('fetchQuery HTTP%i returns only a correctly ordered public outcome, never a private carrier',async status=>{
  let calls=0,published=false,oldErrorBeforeB:unknown;
  stubApi({'GET /api/auth/me':()=>{if(++calls===1)return Response.json(a);const res=status===200?Response.json(a):Response.json({status,code:'old_failure',title:'Old failure'},{status}),read=res.json.bind(res);res.json=async()=>{const value=await read();const queue=(left:number)=>queueMicrotask(()=>{if(left)queue(left-1);else{published=true;client.setQueryData(meKey,b);}});queue(status===200?4:5);return value;};return res;}});
  start();await screen.findByText('success:'+a.user.organizationId);let result:unknown,error:unknown;const stop=client.getQueryCache().subscribe(e=>{if(!published&&e.type==='updated'&&e.query.queryKey[0]==='auth'&&e.query.state.status==='error')oldErrorBeforeB=e.query.state.error;});
  await act(async()=>{try{result=await client.fetchQuery({queryKey:meKey,staleTime:0});}catch(value){error=value;}});
  stop();expect(published).toBe(true);expect(result).toBeUndefined();if(oldErrorBeforeB){expect(error).toBe(oldErrorBeforeB);expect(error).toBeInstanceOf(ApiError);}else expect(error).toBeInstanceOf(CancelledError);expect(client.getQueryData(meKey)).toEqual(b);expect(client.getQueryState(meKey)?.status).toBe('success');
 });
});
