import { useEffect,useState } from 'react';
import { focusManager,useQueryClient,type QueryClient } from '@tanstack/react-query';
import { act,screen,waitFor } from '@testing-library/react';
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
describe('Shared Me stale completion cancellation',()=>{
  const changes=[['UID',newer({id:'00000000-0000-4000-8000-000000000004'})],['org',newer({organizationId:b.user.organizationId})],['orgType',newer({organizationType:'observer'})],['role',newer({role:'observer'})],['gates',newer({}, {mfa:false,responsibility:false})],['same actor',a]] as const;
  it.each(changes.flatMap(([name,value])=>['success','error'].map(outcome=>({name,value,outcome}))))('late $outcome after independent fresh $name preserves exact newer cache state',async({value,outcome})=>{
    let count=0,release:((value:Response)=>void)|undefined;
    stubApi({'GET /api/auth/me':()=>{count++;if(count===2)return new Promise<Response>(resolve=>{release=resolve;});return Response.json(count===1?a:value);}});
    const{user}=start();await screen.findByText('operator:'+a.user.organizationId);await user.click(screen.getByRole('button',{name:'Refetch'}));await waitFor(()=>expect(release).toBeDefined());await user.click(screen.getByRole('button',{name:'Independent probe'}));await waitFor(()=>expect(client.getQueryData(meKey)).toEqual(value));
    const before=client.getQueryState(meKey)!;expect(before.status).toBe('success');expect(before.fetchStatus).toBe('idle');expect(before.error).toBeNull();
    await act(async()=>release!(outcome==='success'?Response.json(a):Response.json({status:503,code:'busy',title:'busy'},{status:503})));
    const after=client.getQueryState(meKey)!;expect(after.data).toEqual(value);expect(after.status).toBe(before.status);expect(after.error).toBe(before.error);expect(after.dataUpdateCount).toBe(before.dataUpdateCount);expect(after.errorUpdateCount).toBe(before.errorUpdateCount);expect(after.dataUpdatedAt).toBe(before.dataUpdatedAt);
  });
  it.each(['success','error'])('late %s cannot clear an independently observed authority error or claim fresh200',async outcome=>{
    let count=0,release:((value:Response)=>void)|undefined;stubApi({'GET /api/auth/me':()=>{count++;if(count===2)return new Promise<Response>(resolve=>{release=resolve;});return count===1?Response.json(a):Response.json({status:403,code:'forbidden',title:'forbidden'},{status:403});}});
    const{user}=start();await screen.findByText('operator:'+a.user.organizationId);await user.click(screen.getByRole('button',{name:'Refetch'}));await waitFor(()=>expect(release).toBeDefined());await user.click(screen.getByRole('button',{name:'Independent probe'}));await waitFor(()=>expect(client.getQueryState(meKey)?.status).toBe('error'));const before=client.getQueryState(meKey)!;
    await act(async()=>release!(outcome==='success'?Response.json(a):Response.json({status:401,code:'unauthenticated',title:'unauthenticated'},{status:401})));
    const after=client.getQueryState(meKey)!;expect(after.status).toBe('error');expect(after.error).toBe(before.error);expect(after.error).toBeInstanceOf(ApiError);expect(after.dataUpdateCount).toBe(before.dataUpdateCount);expect(after.errorUpdateCount).toBe(before.errorUpdateCount);expect(after.fetchStatus).toBe('idle');
  });
  it.each(['Remove session','Clear logout'].flatMap(action=>['success','error'].map(outcome=>({action,outcome}))))('$action makes late $outcome inert',async({action,outcome})=>{
    let release:((value:Response)=>void)|undefined;stubApi({'GET /api/auth/me':()=>new Promise<Response>(resolve=>{release=resolve;})});const{user}=start();await waitFor(()=>expect(release).toBeDefined());await user.click(screen.getByRole('button',{name:action}));expect(client.getQueryState(meKey)).toBeUndefined();await act(async()=>release!(outcome==='success'?Response.json(a):Response.json({status:503,code:'busy',title:'busy'},{status:503})));expect(client.getQueryState(meKey)).toBeUndefined();
  });
  it('ordinary initial success, fresh error and explicit retry preserve their real status',async()=>{
    let count=0;stubApi({'GET /api/auth/me':()=>{count++;return count===2?Response.json({status:503,code:'busy',title:'busy'},{status:503}):Response.json(count===1?a:b);}});const{user}=start();await screen.findByText('operator:'+a.user.organizationId);await user.click(screen.getByRole('button',{name:'Refetch'}));await waitFor(()=>expect(client.getQueryState(meKey)?.status).toBe('error'));expect(client.getQueryState(meKey)?.error).toBeInstanceOf(ApiError);await user.click(screen.getByRole('button',{name:'Refetch'}));await waitFor(()=>expect(client.getQueryData(meKey)).toEqual(b));expect(client.getQueryState(meKey)?.status).toBe('success');expect(client.getQueryState(meKey)?.error).toBeNull();
  });
  it('actual stale focus Me cannot overwrite independent fresh B after its delayed success',async()=>{
    let count=0,release:((value:Response)=>void)|undefined;const calls=stubApi({'GET /api/auth/me':()=>{count++;if(count===2)return new Promise<Response>(resolve=>{release=resolve;});return Response.json(count===1?a:b);}});const{user}=start();await screen.findByText('operator:'+a.user.organizationId);const now=vi.spyOn(Date,'now').mockReturnValue(Date.now()+61000);await act(async()=>{focusManager.setFocused(false);focusManager.setFocused(true);});await waitFor(()=>expect(release).toBeDefined());await user.click(screen.getByRole('button',{name:'Independent probe'}));await waitFor(()=>expect(client.getQueryData(meKey)).toEqual(b));await act(async()=>release!(Response.json(a)));expect(client.getQueryData(meKey)).toEqual(b);expect(calls.mock.calls[1]![1]?.signal).toBeInstanceOf(AbortSignal);expect(calls.mock.calls[1]![1]?.signal?.aborted).toBe(true);now.mockRestore();
  });
});
