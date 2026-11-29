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
 expect(within(box).getByText('Latest operation completed')).toBeTruthy();
 expect(screen.getByText('No critical events in your audit scope.')).toBeTruthy();
 expect(api.mock.calls.some(([p])=>String(p).includes('/api/v1/admin/portal/overview'))).toBe(true);
 expect(api.mock.calls.some(([p])=>String(p).includes('adata.'))).toBe(false);
 });
});
