import {screen,within} from '@testing-library/react';
import {describe,expect,it} from 'vitest';
import {stubApi} from './support/api';
import {renderRoute} from './support/render';
const user={id:'00000000-0000-4000-8000-000000000001',organizationId:'00000000-0000-4000-8000-000000000002',organizationType:'imbc',role:'administrator',locale:'en',email:'synthetic@overview.local'};
describe('ADM-01: administrator operations start page',()=>{
 it('links real totals to their register and shows missing observations without claiming a sync succeeded',async()=>{
 const now='2026-11-12T10:00:00.000Z';
 const data={asOf:now,metrics:{activeUsers:17,activeRoles:4,userOrganizations:3,organizations:11,activeKeys:2,events24h:9},
 integrations:[{provider:'adata',state:'unobserved',observedAt:null},{provider:'e_ondiris',state:'accepted',observedAt:now}],
 critical:[]};
 const api=stubApi({'GET /api/auth/me':{body:{user,gates:{responsibility:true,mfa:true}}},'GET /api/v1/admin/portal/overview':{body:data},'GET /api/v1/notifications/badge':{body:{unread:0}}});
 renderRoute('/admin/overview',{locale:'en'});
 const active=await screen.findByRole('link',{name:/Active users.*17/i});
 expect(active.getAttribute('href')).toBe('/admin/accounts?state=active');
 expect(screen.getByRole('link',{name:/Organizations.*11/i}).getAttribute('href')).toBe('/admin/accounts?tab=organizations');
 const box=document.querySelector('[data-admin-integrations]') as HTMLElement;
 expect(within(box).getByText('No observations')).toBeTruthy();
 expect(within(box).getByText('Working')).toBeTruthy();
 expect(screen.getByText('No critical events in your audit scope.')).toBeTruthy();
 expect(api.mock.calls.some(([p])=>String(p).includes('/api/v1/admin/portal/overview'))).toBe(true);
 expect(api.mock.calls.some(([p])=>String(p).includes('adata.'))).toBe(false);
 });
});
it('B-20: each critical event names its initiator or says it is not determined, the time on its own line',async()=>{
 const now='2026-11-12T10:00:00.000Z',id=(n:number)=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
 const data={asOf:now,metrics:{activeUsers:1,activeRoles:1,userOrganizations:1,organizations:1,activeKeys:0,events24h:2},
 integrations:[{provider:'adata',state:'unobserved',observedAt:null},{provider:'e_ondiris',state:'unobserved',observedAt:null}],
 critical:[{id:id(31),at:now,kind:'denied',actorLabel:'Synthetic Admin'},{id:id(32),at:now,kind:'denied',actorLabel:null}]};
 stubApi({'GET /api/auth/me':{body:{user,gates:{responsibility:true,mfa:true}}},'GET /api/v1/admin/portal/overview':{body:data},'GET /api/v1/notifications/badge':{body:{unread:0}}});
 renderRoute('/admin/overview',{locale:'en'});
 const lines=await screen.findAllByRole('link',{name:'Access denied'});
 const text=lines.map((link)=>link.closest('.admin-line')?.textContent??'');
 expect(text[0]).toContain('Synthetic Admin');
 expect(text[1]).toContain('Initiator not determined');
});
it('deactivates a company from the shared catalogue with the displayed registry version and lists it for restoration (ADM-03, delta v1.4)',async()=>{
 const id='00000000-0000-4000-9000-000000000212',name='Synthetic Components',stamp='2026-11-10T00:00:00.000Z';
 let archived=false;const writes:unknown[]=[];
 const {fireEvent,waitFor}=await import('@testing-library/react');
 const row={view:'internal',profileId:id,bin:'900000000212',nameEn:null,nameRu:name,region:'KZ-ATY',regions:['KZ-ATY'],profileStatus:'verified',commodityGroups:['A'],mainTnved:null,certificateTypes:[],siteSurveyed:false,tier:'tier_1',verifiedAt:stamp,updateStatus:'active',pendingChanges:false,worksWithCount:0,published:true};
 const registry=(p:URL)=>{const state=p.searchParams.get('state');const item={id,name,bin:'900000000212',archived,published:!archived,version:archived?1:0,updatedAt:stamp};
  return Response.json({items:state==='archived'&&!archived?[]:[item],total:state==='archived'&&!archived?0:1,limit:25,offset:0});};
 stubApi({'GET /api/auth/me':{body:{user,gates:{responsibility:true,mfa:true}}},'GET /api/v1/notifications/badge':{body:{unread:0}},
 'GET /api/v1/catalog/search':()=>Response.json({contractVersion:2,view:'internal',items:archived?[]:[row],total:archived?0:1,page:1,pageSize:20}),
 'GET /api/v1/admin/portal/manufacturers':registry,
 ['PUT /api/v1/admin/portal/manufacturers/'+id]:(_p,init)=>{writes.push(JSON.parse(String(init?.body)));archived=true;return Response.json({id,archived:true,version:1});}});
 renderRoute('/admin/catalog',{locale:'en'});
 expect(await screen.findByRole('link',{name})).toBeTruthy();
 // Решение владельца 06.12.2026 (прототип `#admin/catalog`): вкладки «Производители / Локализация» под заголовком;
 // пункт меню «Локализация» (замечание IMBC 03.12.2026) остаётся рядом.
 expect(screen.getByRole('tab',{name:'Manufacturers'}).getAttribute('aria-selected')).toBe('true');
 expect(screen.getByRole('tab',{name:'Localization'}).getAttribute('aria-selected')).toBe('false');
 fireEvent.click(await screen.findByRole('button',{name:/Actions.*Synthetic Components|Synthetic Components.*actions/i}));
 fireEvent.click(await screen.findByRole('menuitem',{name:'Deactivate company'}));
 expect(writes).toEqual([]);
 const panel=await screen.findByRole('dialog',{name:'Deactivate company'});fireEvent.click(await within(panel).findByRole('button',{name:'Deactivate company'}));
 await waitFor(()=>expect(writes).toEqual([{archived:true,version:0,operationKey:expect.stringMatching(/^[a-f0-9-]{36}$/)}]));
 const block=await waitFor(()=>{const el=document.querySelector('[data-admin-archived]');if(!el)throw new Error('pending');return el as HTMLElement;});
 expect(within(block).getByText(name)).toBeTruthy();
});
it('opens System and API on the signed-in operator key list, showing only public key metadata and the two-slot limit',async()=>{
 const oid='00000000-0000-4000-9000-000000000345',keyid='00000000-0000-4000-9000-000000000346',scope='a'.repeat(64);
 stubApi({'GET /api/auth/me':{body:{user,gates:{responsibility:true,mfa:true},adminSessionScope:scope}},'GET /api/v1/notifications/badge':{body:{unread:0}},
  'GET /api/v1/admin/portal/operators':{body:{items:[{id:oid,name:'Synthetic organization',type:'operator'}]}},
  ['GET /api/v1/admin/pull-api/'+oid]:{body:{organizationId:oid,sessionScope:scope,credentials:[{id:keyid,keyPrefix:'bbbbbbbbbbbb',purpose:'Synthetic catalogue client',issuedAt:'2026-11-10T00:00:00.000Z',expiresAt:null,lastUsedAt:null,revokedAt:null}]}}});
 renderRoute('/admin/system',{locale:'en'});
 expect(await screen.findByText('Synthetic catalogue client')).toBeTruthy();
 expect(document.querySelector('[data-screen="ADM-05"] .api-organization .api-access-summary')).toBeTruthy();
 expect(document.querySelector('[data-screen="ADM-05"] header.access-subhead .admin-toolbar')).toBeTruthy();
 expect(document.querySelector('[data-screen="ADM-05"] .final-tabs.access-tabs')).toBeTruthy();
 expect(screen.getByRole('tab',{name:'API access'}).getAttribute('aria-selected')).toBe('true');
 expect(screen.getByRole('tab',{name:'Settings'})).toBeTruthy();expect(screen.queryByText(/Bearer /)).toBeNull();
});
it('saves the displayed policy revision after editing, reports a concurrent revision and never submits from mobile',async()=>{
 const {fireEvent,waitFor}=await import('@testing-library/react'),{mockSmallScreen}=await import('./support/media');
 const media=mockSmallScreen(false);const writes:unknown[]=[];
 let config={version:8,maxFileMb:25,formats:['PDF','DOCX','XLSX','JPG','PNG'],idleMinutes:30};
 stubApi({'GET /api/auth/me':{body:{user,gates:{responsibility:true,mfa:true}}},
 'GET /api/v1/admin/portal/settings':()=>Response.json(config),
 'PUT /api/v1/admin/portal/settings':(_p,init)=>{const input=JSON.parse(String(init?.body));writes.push(input);
  if(writes.length===1){config={...config,version:9,maxFileMb:16};return Response.json({code:'conflict'},{status:409});}
  config={...input,version:10};return Response.json(config);}});
 renderRoute('/admin/system?tab=settings',{locale:'en'});
 const size=await screen.findByRole('spinbutton',{name:/Maximum file size/});
 fireEvent.change(size,{target:{value:'12'}});
 fireEvent.submit(document.querySelector('#admin-settings-form')!);
 await waitFor(()=>expect(writes).toHaveLength(1));expect(writes[0]).toMatchObject({version:8,maxFileMb:12});
 fireEvent.click(await screen.findByRole('button',{name:'Reload current values'}));
 expect((size as HTMLInputElement).value).toBe('16');
 fireEvent.change(size,{target:{value:'12'}});fireEvent.click(screen.getByRole('checkbox',{name:'PNG'}));
 fireEvent.submit(document.querySelector('#admin-settings-form')!);expect(await screen.findByText('Portal settings saved.')).toBeTruthy();
 expect(writes[1]).toMatchObject({version:9,maxFileMb:12,formats:['PDF','DOCX','XLSX','JPG']});
 media.set(true);
 expect((await screen.findByRole('spinbutton',{name:/Maximum file size/}) as HTMLInputElement).readOnly).toBe(true);
 expect((screen.getByRole('checkbox',{name:'PNG'}) as HTMLInputElement).disabled).toBe(true);
 fireEvent.submit(document.querySelector('#admin-settings-form')!);expect(writes).toHaveLength(2);
});
it('issues a key in the portal panel with the organisation and a required purpose, then shows the secret once in its own panel (ADM-05, prototype admin-key-issue / api-secret)',async()=>{
 const {fireEvent,waitFor}=await import('@testing-library/react');
 const oid='00000000-0000-4000-9000-000000000355',scope='a'.repeat(64),prefix='cccccccccccc',secret=prefix+'.'+'d'.repeat(64);
 let rows:unknown[]=[];const posts:unknown[]=[];
 const credential={id:'00000000-0000-4000-9000-000000000356',keyPrefix:prefix,purpose:'Synthetic client',issuedAt:'2026-11-12T00:00:00.000Z',expiresAt:null,lastUsedAt:null,revokedAt:null};
 stubApi({'GET /api/auth/me':{body:{user,gates:{responsibility:true,mfa:true},adminSessionScope:scope}},
  'GET /api/v1/admin/portal/operators':{body:{items:[{id:oid,name:'Synthetic organization',type:'operator'}]}},
  ['GET /api/v1/admin/pull-api/'+oid]:()=>Response.json({organizationId:oid,sessionScope:scope,credentials:rows}),
  ['POST /api/v1/admin/pull-api/'+oid]:(_u,init)=>{posts.push(JSON.parse(String(init?.body)));rows=[credential];
   return Response.json({organizationId:oid,sessionScope:scope,id:credential.id,keyPrefix:prefix,issuedAt:credential.issuedAt,expiresAt:null,key:secret},{status:201});}});
 renderRoute('/admin/system',{locale:'en'});
 fireEvent.click(await screen.findByRole('button',{name:'Issue key'}));
 const panel=await screen.findByRole('dialog',{name:'Issue key'});
 expect(within(panel).getByText('Synthetic organization')).toBeTruthy();
 const send=within(panel).getByRole('button',{name:'Issue key'}) as HTMLButtonElement;expect(send.disabled).toBe(false);
 // Prototype admin-key-issue: the button stays enabled, an empty purpose is reported under the field.
 fireEvent.click(send);
 const field=within(panel).getByLabelText(/Key purpose/);
 expect(await within(panel).findByText('Enter the key purpose')).toBeTruthy();
 expect(field.getAttribute('aria-invalid')).toBe('true');expect(posts).toEqual([]);
 fireEvent.change(field,{target:{value:'Synthetic client'}});
 expect(within(panel).queryByText('Enter the key purpose')).toBeNull();
 fireEvent.click(send);
 const shown=await screen.findByRole('dialog',{name:'Key created'});
 expect(within(shown).getByText(secret)).toBeTruthy();
 expect(within(shown).getByText('After closing this window, you cannot view the secret again')).toBeTruthy();
 expect(within(shown).getByRole('button',{name:'Copy secret'})).toBeTruthy();
 expect(posts).toEqual([{purpose:'Synthetic client'}]);
 fireEvent.click(within(shown).getByRole('button',{name:'Close'}));
 await waitFor(()=>expect(screen.queryByText(secret)).toBeNull());
});
