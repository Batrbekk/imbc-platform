import { useEffect } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { act, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { OperatorLpsPage } from '@/routes/app/lps-operator';
import { renderRoute } from './support/render';
import { stubApi } from './support/api';
import en from '../messages/en.json';
const id='00000000-0000-4000-8000-000000000001',rid='00000000-0000-4000-8000-000000000002';
const ref={id:rid,code:'A',names:{en:'Permitted G label',ru:null,kk:null}};
const row={id,company:{id:rid,name:'Permitted cached company'},scopeDescription:'Permitted cached scope',status:ref,commodityGroups:[ref],regions:[],plannedLaunch:null,lastUpdatedOn:null};
const list={items:[row],total:1,offset:0,limit:50};
const dashboard={totalEntries:1,totalCompanies:1,statuses:[{reference:ref,count:1}],commodityGroups:[{reference:ref,count:1}],regions:[{reference:null,count:1}]};
const me={user:{id,email:'probe@lps.local',fullName:null,role:'operator',organizationId:rid,organizationType:'operator',locale:'en'},gates:{mfa:true,responsibility:true},homePath:'/dashboard'};
describe('Astra operator terminal scope memory',()=>{
  it.each([403,404])('confirmed detail %i then transient503 cannot republish prior G facts without scope200',async terminal=>{
    let status=200,client:QueryClient|undefined;
    stubApi({'GET /api/auth/me':{body:me},'GET /api/v1/lps/operator/entries':{body:list},'GET /api/v1/lps/operator/dashboard':{body:dashboard},[`GET /api/v1/lps/operator/entries/${id}`]:()=>status===200?Response.json(row):Response.json({status,code:status===503?'busy':'forbidden',title:'read refusal'},{status})});
    function Harness(){const c=useQueryClient();useEffect(()=>{client=c;},[c]);return <OperatorLpsPage/>;}
    const {user}=renderRoute('/lps/operator',{routes:[{path:'/lps/operator',Component:Harness}],locale:'en'});
    await user.click(within(await screen.findByRole('table')).getByRole('button',{name:en.lpsOperator.openDetails.replace('{company}',row.company.name)}));
    await within(await screen.findByRole('dialog')).findByText(row.scopeDescription);
    const refetch=()=>client!.refetchQueries({predicate:q=>q.queryKey[0]==='lps-operator'&&q.queryKey[2]==='detail'});
    status=terminal;await act(async()=>{await refetch();});await screen.findByText(en.lpsOperator.forbidden);expect(screen.queryByRole('table',{hidden:true})).toBeNull();
    status=503;await act(async()=>{await refetch();});await waitFor(()=>expect(client!.getQueryCache().findAll({predicate:q=>q.queryKey[0]==='lps-operator'&&q.queryKey[2]==='detail'})[0]?.state.error).toMatchObject({status:503}));
    expect(screen.queryByRole('table',{hidden:true})).toBeNull();expect(screen.queryByText(row.company.name)).toBeNull();expect(screen.queryByText(row.scopeDescription)).toBeNull();
  });
  it('ordinary detail503 keeps allowed table and explicit Retry reauthorizes a new scope',async()=>{
    let status=503;
    stubApi({'GET /api/auth/me':{body:me},'GET /api/v1/lps/operator/entries':{body:list},'GET /api/v1/lps/operator/dashboard':{body:dashboard},[`GET /api/v1/lps/operator/entries/${id}`]:()=>status===200?Response.json(row):Response.json({status,code:'busy',title:'busy'},{status})});
    const {user}=renderRoute('/lps/operator',{routes:[{path:'/lps/operator',Component:OperatorLpsPage}],locale:'en'});
    await user.click(within(await screen.findByRole('table')).getByRole('button',{name:en.lpsOperator.openDetails.replace('{company}',row.company.name)}));await screen.findByText(en.lpsOperator.busy);expect(screen.getByRole('table',{hidden:true})).toBeTruthy();
    status=200;await user.click(screen.getByRole('button',{name:en.lpsOperator.retry}));await screen.findByRole('table');expect(screen.queryByText(en.lpsOperator.forbidden)).toBeNull();
  });
});
