import { useEffect,useState } from 'react';
import { focusManager,useQueryClient,type QueryClient } from '@tanstack/react-query';
import { act,screen,waitFor } from '@testing-library/react';
import { afterEach,describe,expect,it } from 'vitest';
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

describe("Astra Me resolved-request commit gap",()=>{
 it.each([1,2,3].flatMap(repeat=>["identity","refusal"].map(kind=>({repeat,kind}))))("repeat$repeat preserves observed $kind through old resolved commit",async({kind})=>{
  let count=0,published=false,before:ReturnType<QueryClient["getQueryState"]>|undefined;
  const observed:Array<{role:string|undefined;status:string}>=[];
  const freshError=new ApiError(403,"forbidden","Current independent refusal");
  stubApi({"GET /api/auth/me":()=>{count++;if(count===1)return Response.json(a);const response=Response.json(a),read=response.json.bind(response);
   response.json=async()=>{const value=await read();const publish=(remaining:number)=>queueMicrotask(()=>{if(remaining)publish(remaining-1);else{
    published=true;
    if(kind==="identity")client.setQueryData(meKey,b);
    else {const q=client.getQueryCache().find({queryKey:meKey,exact:true})!;q.setState({error:freshError,status:"error",errorUpdateCount:q.state.errorUpdateCount+1,errorUpdatedAt:Date.now()});}
    before=client.getQueryState(meKey);
   }});publish(4);return value;};return response;
  }});
  const{user}=start();await screen.findByText("operator:"+a.user.organizationId);
  const unsubscribe=client.getQueryCache().subscribe(event=>{if(published&&event.type==="updated"&&event.query.queryKey[0]==="auth"&&event.query.queryKey[1]==="me")observed.push({role:(event.query.state.data as Me|undefined)?.user.role,status:event.query.state.status});});
  try{
   await user.click(screen.getByRole('button',{name:'Refetch'}));await waitFor(()=>expect(before).toBeDefined());await act(async()=>{await Promise.resolve();await Promise.resolve();});
   const after=client.getQueryState(meKey)!;
   expect(after.data).toEqual(before!.data);expect(after.status).toBe(before!.status);expect(after.error).toBe(before!.error);expect(after.dataUpdateCount).toBe(before!.dataUpdateCount);expect(after.errorUpdateCount).toBe(before!.errorUpdateCount);
   expect(observed.every(value=>kind==="identity"?value.role==="observer":value.status==="error")).toBe(true);
  }finally{unsubscribe();}
 });
});
