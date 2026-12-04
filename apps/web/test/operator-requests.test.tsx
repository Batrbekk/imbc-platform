import { roleHome, type Role } from "@imbc/contracts";
import { act, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { meKey, type Me } from "@/lib/session";
import { renderRoute } from "./support/render";
import { stubApi, type ApiReply } from "./support/api";
import en from "../messages/en.json";
import ru from "../messages/ru.json";
import kk from "../messages/kk.json";
// IMBC-18 / NOT-32: the request register that remained the IMBC General Director's page is gone — the director reads
// the SME mailbox (test/portal-inquiries.test.tsx). The historical reconciliation surface of the same section stays.
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  A = id(9001),
  O = id(9002),
  R = id(9004),
  T = "2026-11-18T00:00:00.000001Z",
  texts = { en: en.operatorRequests, ru: ru.operatorRequests, kk: kk.operatorRequests };
const me = (role: Role = "operator", org = O): Me => ({
  user: {
    id: A,
    organizationId: org,
    organizationType: role === "operator" ? "operator" : role === "manufacturer" ? "manufacturer" : role === "observer" ? "observer" : "imbc",
    role,
    email: "request-actor@fixture.local",
    fullName: "Private requester",
    locale: "en",
  },
  gates: { mfa: true, responsibility: true },
  homePath: "/dashboard",
});
const problem = (status: number, code: string) => Response.json({ status, code, title: code }, { status });
const fixture = (role: Role, overrides: Record<string, ApiReply> = {}) =>
  stubApi({ "GET /api/auth/me": { body: me(role) }, ...overrides });
afterEach(() => vi.restoreAllMocks());

describe('historical request reconciliation is a staff-only, read-only surface',()=>{
  it('P1-02: the IMBC General Director gets no reconciliation and the API is not asked',async()=>{
    const mock=fixture('director',{});const{router}=renderRoute('/imbc/requests/reconciliation',{locale:'en'});await waitFor(()=>expect(router.state.location.pathname).toBe(roleHome('director')));expect(mock.mock.calls.some(([u])=>String(u).includes('request-reconciliation'))).toBe(false);
  });
  const original={id:R,subject:'Historical unresolved subject',message:'Captured historical text',created_at:T,reply:'Captured historical answer'},read={items:[{sourceTable:'imbc_requests',sourceId:R,sourceHash:'a'.repeat(64),sourceRevision:'073fe16c097293c17474002438a35b0e6116c1f1',issueCodes:['timestamp_invalid'],imbcRequestId:null,operatorRequestId:null,original}],total:1,offset:0,limit:25};
  it.each(['en','ru','kk']as const)('preserves captured history and explains issue in %s',async locale=>{
    // P1-02 (05.12.2026): the director has no earlier register; the SME keeps the reconciliation.
    const mock=fixture('expert',{'GET /api/v1/imbc/request-reconciliation':{body:read}});renderRoute('/imbc/requests/reconciliation',{locale});await screen.findByText('Captured historical text');expect(screen.getByText(texts[locale].issues.timestamp_invalid)).toBeTruthy();expect(screen.queryByRole('textbox')).toBeNull();expect(mock.mock.calls.every(([,i])=>!i?.method||i.method==='GET')).toBe(true);
  });
  it('a terminal history refusal remains hidden through a later transient response',async()=>{
    let failure=0;fixture('expert',{'GET /api/v1/imbc/request-reconciliation':()=>failure===0?Response.json(read):problem(failure,failure===403?'forbidden':'busy')});const{user,queryClient}=renderRoute('/imbc/requests/reconciliation',{locale:'en'});await screen.findByText('Captured historical text');failure=403;await act(async()=>{await queryClient.refetchQueries({queryKey:['request-reconciliation']});});await screen.findByText(en.operatorRequests.errors.forbidden);failure=503;await user.click(screen.getByRole('button',{name:en.operatorRequests.reload}));expect(screen.queryByText('Captured historical text')).toBeNull();expect(screen.getByText(en.operatorRequests.errors.forbidden)).toBeTruthy();
  });
});

it('a same-actor Me refresh during a history read fences old proof as transient, never a fabricated terminal refusal',async()=>{
  const read={items:[],total:0,offset:0,limit:25};let release:(r:Response)=>void=()=>{};let first=true;
  fixture('expert',{'GET /api/v1/imbc/request-reconciliation':()=>{if(!first)return Response.json(read);first=false;return new Promise<Response>(resolve=>{release=resolve;});}});
  const{queryClient,user}=renderRoute('/imbc/requests/reconciliation',{locale:'en'});
  await screen.findByText(en.operatorRequests.loading);
  await waitFor(()=>expect(first).toBe(false));
  await act(async()=>{await queryClient.refetchQueries({queryKey:meKey,exact:true});release(Response.json(read));});
  await screen.findByText(en.operatorRequests.errors.busy);expect(screen.queryByText(en.operatorRequests.errors.forbidden)).toBeNull();
  await user.click(screen.getByRole('button',{name:en.operatorRequests.reload}));await screen.findByText(en.operatorRequests.empty);
});
