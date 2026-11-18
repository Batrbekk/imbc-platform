import { useEffect,useState } from 'react';
import { focusManager,useQueryClient,type QueryClient } from '@tanstack/react-query';
import { act,screen,waitFor } from '@testing-library/react';
import { afterEach,describe,expect,it } from 'vitest';
import { api } from '@/lib/api';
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

const stateFacts=()=>{const s=client.getQueryState(meKey)!;return {data:s.data,status:s.status,error:s.error,dataUpdateCount:s.dataUpdateCount,errorUpdateCount:s.errorUpdateCount,dataUpdatedAt:s.dataUpdatedAt,errorUpdatedAt:s.errorUpdatedAt,fetchStatus:s.fetchStatus};};
describe("Astra old error commit gap",()=>{
 it.each([0,1,2,3,4,5,6,7,8])("old503 result after %i response microtasks cannot replace fresh identity publication",async depth=>{
  let count=0,before:ReturnType<typeof stateFacts>|undefined;
  stubApi({"GET /api/auth/me":()=>{count++;if(count===1)return Response.json(a);const response=Response.json({status:503,code:"busy",title:"Old server error"},{status:503}),read=response.json.bind(response);
   response.json=async()=>{const value=await read();const publish=(remaining:number)=>queueMicrotask(()=>{if(remaining)publish(remaining-1);else{client.setQueryData(meKey,b);before=stateFacts();}});publish(depth);return value;};return response;
  }});
  const{user}=start();await screen.findByText("operator:"+a.user.organizationId);await user.click(screen.getByRole('button',{name:'Refetch'}));
  await waitFor(()=>expect(before).toBeDefined());await act(async()=>{await Promise.resolve();await Promise.resolve();});
  expect(client.getQueryData(meKey)).toEqual(b);expect(stateFacts()).toEqual(before);
 });

});
