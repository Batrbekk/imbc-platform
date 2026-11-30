import { ROLES, type Role, type ImbcRequestOwn, type OperatorRequestManufacturer } from "@imbc/contracts";
import { act, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import type { RouteObject } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { routes } from "@/router";
import { meKey, type Me } from "@/lib/session";
import { renderRoute } from "./support/render";
import { stubApi, type ApiReply } from "./support/api";
import en from "../messages/en.json";
import ru from "../messages/ru.json";
import kk from "../messages/kk.json";
// Owner's decision 30.11.2026 (delta v1.4): «Прежние обращения» are gone — `?archive=1` on a mailbox address now opens
// the mailbox, where the earlier requests are threads (migration 0065). The register below stays the IMBC General
// Director's request page, and its behaviour for every audience is still pinned here: the earlier addresses mount it.
vi.mock("@/router", async (load) => {
  const actual = await load<typeof import("@/router")>();
  const { RequestsPage } = await import("@/features/operator-requests/page");
  const pages: Record<string, () => React.JSX.Element> = {
    "operator/requests": () => <RequestsPage family="imbc" audience="operator" />,
    "operator/requests/manufacturer": () => <RequestsPage family="manufacturer" audience="operator" />,
    "imbc/requests": () => <RequestsPage family="imbc" audience="staff" />,
    "imbc/requests/operator": () => <RequestsPage family="manufacturer" audience="staff" />,
    "manufacturer/requests": () => <RequestsPage family="manufacturer" audience="manufacturer" />,
  };
  const swap = (items: RouteObject[]): RouteObject[] =>
    items.map((r) => {
      const page = r.path ? pages[r.path] : undefined;
      return { ...r, ...(page ? { lazy: async () => ({ Component: page }) } : {}), ...(r.children ? { children: swap(r.children) } : {}) } as RouteObject;
    });
  return { ...actual, routes: swap(actual.routes) };
});
// Имя пользователя есть и в меню аккаунта оболочки; проверки имени автора — по странице, без него.
const PAGE = { ignore: "script, style, #account-menu *" };
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  A = id(9001),
  O = id(9002),
  P = id(9003),
  R = id(9004),
  T = "2026-11-18T00:00:00.000001Z",
  I = "/api/v1/operator/imbc-requests",
  M = "/api/v1/manufacturer/operator-requests",
  S = "/api/v1/imbc/imbc-requests",
  texts = { en: en.operatorRequests, ru: ru.operatorRequests, kk: kk.operatorRequests };
const me = (role: Role = "operator", org = O): Me => ({
  user: {
    id: A,
    organizationId: org,
    organizationType:
      role === "operator"
        ? "operator"
        : role === "manufacturer"
          ? "manufacturer"
          : role === "observer"
            ? "observer"
            : "imbc",
    role,
    email: "request-actor@fixture.local",
    fullName: "Private requester",
    locale: "en",
  },
  gates: { mfa: true, responsibility: true },
  homePath: "/dashboard",
});
const own = (patch: Partial<ImbcRequestOwn> = {}): ImbcRequestOwn => ({
  id: R,
  senderUserId: A,
  operatorOrganizationId: O,
  profile: null,
  subject: "Original subject",
  message: "Original request message",
  status: "open",
  reply: null,
  repliedAt: null,
  createdAt: T,
  updatedAt: T,
  ...patch,
});
const anon = (patch: Partial<OperatorRequestManufacturer> = {}): OperatorRequestManufacturer => ({
  id: R,
  profileId: P,
  organizationName: "Fixture manufacturer",
  sectionKind: "products",
  freeText: "Anonymous operator question",
  status: "open",
  reply: null,
  repliedAt: null,
  createdAt: T,
  updatedAt: T,
  ...patch,
});
const staff = () => ({
  ...own(),
  operatorOrganizationName: "Private operator organization",
  senderName: "Private requester",
  repliedByName: null,
});
const page = (items: unknown[], offset = 0) => ({ items, total: items.length, offset, limit: 25 });
const problem = (status: number, code: string) => Response.json({ status, code, title: code }, { status });
const capsFor=(role:Role,path:string,row?:{status?:string})=>({canSend:role==='operator',canReply:role==='manufacturer'&&row?.status==='open',canAnswer:role==='expert'&&path.startsWith(S)&&row?.status==='open',canReplay:role==='operator'||role==='manufacturer'||role==='expert'&&path.startsWith(S)});
function fixture(role: Role = "operator", overrides: Record<string, ApiReply> = {}) {
  const handlers:Record<string,ApiReply>={
    "GET /api/auth/me": { body: me(role) },
    [`GET ${I}`]: { body: page([own()]) },
    [`GET ${I}/${R}`]: { body: own() },
    [`GET ${M}`]: { body: page([anon()]) },
    [`GET ${M}/${R}`]: { body: anon() },
    [`GET ${S}`]: { body: page([staff()]) },
    [`GET ${S}/${R}`]: { body: staff() },
    ...overrides,
  };
  // Explicit test-only v1→current-GET fixture adapter. Mutation receipts are deliberately untouched.
  for(const [key,reply]of Object.entries(handlers))if(/^GET \/api\/v1\/(operator|manufacturer|imbc)\//.test(key)&&!key.includes('reconciliation'))handlers[key]=async(u,i)=>{
    const response=typeof reply==='function'?await reply(u,i):Response.json(reply.body,{status:reply.status??200});
    if(response.status!==200)return response;
    const body=await response.json();if(body.record)return Response.json(body);
    if(Array.isArray(body.items))return Response.json({...body,capabilities:body.capabilities??capsFor(role,u.pathname)});
    return Response.json({record:body,capabilities:capsFor(role,u.pathname,body)});
  };
  return stubApi(handlers);
}
afterEach(() => vi.restoreAllMocks());
const detail = async (user: ReturnType<typeof renderRoute>["user"]) => {
  await user.click(await screen.findByRole("button", { name: en.operatorRequests.details }));
  return within(await screen.findByRole("dialog"));
};
describe("requests ClassB/C/D mounted workflow", () => {
  it("refreshes a waiting operator's open detail without navigating or sending a write", async () => {
    vi.spyOn(document,"visibilityState","get").mockReturnValue("visible");
    let replied=false;
    const mock=fixture("operator",{[`GET ${I}/${R}`]:()=>Response.json(replied ? own({status:"closed",reply:"Live SME answer",repliedAt:T}) : own())});
    const {user}=renderRoute("/operator/requests?archive=1",{locale:"en"});
    const dialog=await detail(user);
    expect(dialog.queryByText("Live SME answer")).toBeNull();
    replied=true;
    await act(async()=>{document.dispatchEvent(new Event("visibilitychange"));});
    expect(await dialog.findByText("Live SME answer")).toBeTruthy();
    expect(mock.mock.calls.some(([url,init])=>String(url).endsWith(R)&&new Headers(init?.headers).get("x-imbc-passive-read")==="1")).toBe(true);
    expect(mock.mock.calls.some(([,init])=>init?.method==="POST")).toBe(false);
  });
  it("continues polling after a fresh proof of the same actor supersedes an in-flight list", async () => {
    let end: ((value: Response) => void) | undefined, passiveReads = 0;
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    fixture("operator", { [`GET ${I}`]: (_url, init) => {
      if (new Headers(init?.headers).get("x-imbc-passive-read") === "1") {
        if (++passiveReads === 1) return new Promise<Response>(resolve => { end = resolve; });
        return Response.json(page([own({ subject: "Fresh inbox" })]));
      }
      return Response.json(page([own()]));
    } });
    const { queryClient } = renderRoute("/operator/requests?archive=1", {locale:"en"});
    await screen.findByText("Original subject");
    vi.useFakeTimers();
    try {
      await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
      expect(end).toBeDefined();
      await act(async () => {
        await queryClient.refetchQueries({queryKey:meKey, exact:true});
        end!(Response.json(page([own({ subject: "Superseded inbox" })])));
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(screen.queryByText("Superseded inbox")).toBeNull();
      expect(screen.getByText("Original subject")).toBeTruthy();
      await act(async () => { await vi.advanceTimersByTimeAsync(60_100); });
      expect(passiveReads).toBeGreaterThan(1);
      expect(screen.getByText("Fresh inbox")).toBeTruthy();
    } finally { vi.useRealTimers(); }
  });
  it("does not replace a drafted staff answer when the tab becomes visible", async () => {
    vi.spyOn(document,"visibilityState","get").mockReturnValue("visible");
    const calls=fixture("expert");
    const {user}=renderRoute("/imbc/requests?archive=1",{locale:"en"});
    const dialog=await detail(user), input=dialog.getByRole("textbox");
    await user.type(input,"Unsaved answer");
    await act(async()=>{document.dispatchEvent(new Event("visibilitychange"));});
    expect((input as HTMLTextAreaElement).value).toBe("Unsaved answer");
    expect(calls.mock.calls.some(([url,init])=>(String(url).startsWith(S) && new Headers(init?.headers).get("x-imbc-passive-read")==="1")||init?.method==="POST")).toBe(false);
  });
  it.each(["en", "ru", "kk"] as const)("operator reads own immutable body/date/status in %s", async (locale) => {
    const mock = fixture();
    renderRoute("/operator/requests?archive=1", { locale });
    await screen.findByText("Original request message");
    expect(screen.getByText(texts[locale].open)).toBeTruthy();
    expect(mock.mock.calls.every(([, i]) => i?.cache === "no-store")).toBe(true);
    expect(mock.mock.calls.some(([u]) => String(u).includes("/files"))).toBe(false);
  });
  it.each(ROLES)("role %s only reads its permitted projection", async (role) => {
    const mock = fixture(role);
    const path =
      role === "operator"
        ? "/operator/requests?archive=1"
        : role === "manufacturer"
          ? "/manufacturer/requests?archive=1"
          : role === "director" ? "/imbc/requests" : "/imbc/requests?archive=1";
    renderRoute(path, { locale: "en" });
    if (["operator", "manufacturer", "expert", "director"].includes(role)) {
      await screen.findByText(role === "manufacturer" ? "Anonymous operator question" : "Original request message");
      if (role === "manufacturer") {
        expect(screen.queryByText("Private operator organization")).toBeNull();
        expect(screen.queryByText("Private requester", PAGE)).toBeNull();
      }
    } else {
      await waitFor(() => expect(mock.mock.calls.some(([u]) => String(u).includes("/auth/me"))).toBe(true));
      expect(mock.mock.calls.filter(([u]) => String(u).includes("/imbc-requests"))).toHaveLength(0);
    }
  });
  it("producer view receives no party keys and can send one exact CAS reply only", async () => {
    const writes: RequestInit[] = [];
    fixture("manufacturer", {
      [`POST ${M}/${R}/reply`]: (_u, i) => {
        writes.push(i!);
        return Response.json(
          anon({
            status: "closed",
            reply: "One reply",
            repliedAt: "2026-11-18T00:00:00.000002Z",
            updatedAt: "2026-11-18T00:00:00.000002Z",
          }),
        );
      },
    });
    const { user } = renderRoute("/manufacturer/requests?archive=1", { locale: "en" }),
      d = await detail(user);
    await user.type(d.getByRole("textbox", { name: en.operatorRequests.reply }), "One reply");
    await user.click(d.getByRole("button", { name: en.operatorRequests.sendReply }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(JSON.parse(String(writes[0]!.body))).toEqual({ reply: "One reply", expectedUpdatedAt: T });
    expect(new Headers(writes[0]!.headers).get("idempotency-key")).toMatch(/^[0-9a-f-]{36}$/);
  });
  it("director sees identity but no answer/close mutation", async () => {
    const mock = fixture("director"),
      { user } = renderRoute("/imbc/requests?archive=1", { locale: "en" }),
      d = await detail(user);
    expect(d.getByText("Private operator organization — Private requester")).toBeTruthy();
    expect(d.queryByRole("textbox")).toBeNull();
    expect(d.queryByRole("button", { name: en.operatorRequests.sendReply })).toBeNull();
    expect(d.queryByRole("button", { name: en.operatorRequests.closeWithoutReply })).toBeNull();
    expect(mock.mock.calls.every(([, i]) => !i?.method || i.method === "GET")).toBe(true);
  });
  it("SME may close without reply, body is strict and does not change profile", async () => {
    const bodies: unknown[] = [];
    fixture("expert", {
      [`POST ${S}/${R}/answer`]: (_u, i) => {
        bodies.push(JSON.parse(String(i?.body)));
        return Response.json({ ...staff(), status: "closed", updatedAt: "2026-11-18T00:00:00.000002Z" });
      },
    });
    const { user } = renderRoute("/imbc/requests?archive=1", { locale: "en" }),
      d = await detail(user);
    await user.click(d.getByRole("button", { name: en.operatorRequests.closeWithoutReply }));
    await user.click(d.getByRole("button", { name: en.operatorRequests.sendReply }));
    await waitFor(() => expect(bodies).toEqual([{ reply: null, expectedUpdatedAt: T }]));
  });
  it("lost committed reply retries ORIGINAL key/body/CAS after refreshed closed result", async () => {
    let current = anon();
    const writes: { body: string; key: string | null }[] = [];
    fixture("manufacturer", {
      [`GET ${M}`]: () => Response.json(page([current])),
      [`GET ${M}/${R}`]: () => Response.json(current),
      [`POST ${M}/${R}/reply`]: (_u, i) => {
        writes.push({ body: String(i?.body), key: new Headers(i?.headers).get("idempotency-key") });
        current = anon({
          status: "closed",
          reply: "Lost response reply",
          repliedAt: "2026-11-18T00:00:00.000009Z",
          updatedAt: "2026-11-18T00:00:00.000009Z",
        });
        return writes.length === 1 ? problem(503, "busy") : Response.json(current);
      },
    });
    const { user } = renderRoute("/manufacturer/requests?archive=1", { locale: "en" }),
      d = await detail(user);
    await user.type(d.getByRole("textbox", { name: en.operatorRequests.reply }), "Lost response reply");
    await user.click(d.getByRole("button", { name: en.operatorRequests.sendReply }));
    await d.findByText(en.operatorRequests.errors.busy);
    await user.click(d.getByRole("button", { name: en.operatorRequests.reload }));
    await d.findByRole("button", { name: en.operatorRequests.retryIntent });
    await user.click(d.getByRole("button", { name: en.operatorRequests.retryIntent }));
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]).toEqual(writes[0]);
    expect(JSON.parse(writes[1]!.body).expectedUpdatedAt).toBe(T);
  });
  it.each([403, 404])("terminal reply%s hides private fields and disables all saves even after503", async (status) => {
    let fail = false;
    const mock = fixture("manufacturer", {
      [`POST ${M}/${R}/reply`]: () => {
        fail = true;
        return problem(status, status === 403 ? "forbidden" : "not_found");
      },
      [`GET ${M}`]: () => (fail ? problem(503, "busy") : Response.json(page([anon()]))),
    });
    const { user, queryClient } = renderRoute("/manufacturer/requests?archive=1", { locale: "en" }),
      d = await detail(user);
    await user.type(d.getByRole("textbox", { name: en.operatorRequests.reply }), "Private unsent reply");
    await user.click(d.getByRole("button", { name: en.operatorRequests.sendReply }));
    await d.findByText(en.operatorRequests.errors[status === 403 ? "forbidden" : "not_found"]);
    await act(async () => {
      await queryClient.refetchQueries();
    });
    expect(screen.queryByText("Anonymous operator question")).toBeNull();
    expect(d.queryByRole("textbox")).toBeNull();
    expect((d.getByRole("button", { name: en.operatorRequests.retryIntent }) as HTMLButtonElement).disabled).toBe(true);
    expect(mock.mock.calls.filter(([, i]) => i?.method === "POST")).toHaveLength(1);
  });
  it("wrong-owner fresh200 list cannot render sender-org data or open editor", async () => {
    fixture("operator", { [`GET ${I}`]: { body: page([own({ operatorOrganizationId: id(9999) })]) } });
    renderRoute("/operator/requests?archive=1", { locale: "en" });
    await screen.findByText(en.operatorRequests.errors.forbidden);
    expect(screen.queryByText("Original request message")).toBeNull();
    expect(screen.queryByRole("button", { name: en.operatorRequests.create })).toBeNull();
  });
  it("late old MeA preflight after freshMeB preserves GLOBAL cacheB and cannot POST", async () => {
    let held = false,
      release!: (r: Response) => void;
    const p = new Promise<Response>((r) => (release = r)),
      mock = fixture("manufacturer", { "GET /api/auth/me": () => (held ? p : Response.json(me("manufacturer"))) });
    const { user, queryClient } = renderRoute("/manufacturer/requests?archive=1", { locale: "en" }),
      d = await detail(user);
    await user.type(d.getByRole("textbox", { name: en.operatorRequests.reply }), "Pending private reply");
    held = true;
    await user.click(d.getByRole("button", { name: en.operatorRequests.sendReply }));
    const b = me("manufacturer", id(9900));
    await act(async () => queryClient.setQueryData(meKey, b));
    await act(async () => release(Response.json(me("manufacturer"))));
    expect(queryClient.getQueryData(meKey)).toEqual(b);
    expect(mock.mock.calls.filter(([, i]) => i?.method === "POST")).toHaveLength(0);
  });
  it("explicit discard synchronously fences pending preflight before suspended destination", async () => {
    let held = false,
      release!: (r: Response) => void;
    const p = new Promise<Response>((r) => (release = r)),
      mock = fixture("manufacturer", { "GET /api/auth/me": () => (held ? p : Response.json(me("manufacturer"))) });
    let done!: () => void;
    const destination = new Promise<void>((r) => (done = r)),
      suspend = (items: RouteObject[]): RouteObject[] =>
        items.map((r) =>
          r.index
            ? r
            : {
                ...r,
                ...(r.path === "account" ? { loader: () => destination } : {}),
                children: r.children ? suspend(r.children) : undefined,
              },
        );
    const { user, router } = renderRoute("/manufacturer/requests?archive=1", { locale: "en", routes: suspend(routes) }),
      d = await detail(user);
    await user.type(d.getByRole("textbox", { name: en.operatorRequests.reply }), "Discarded reply");
    held = true;
    await user.click(d.getByRole("button", { name: en.operatorRequests.sendReply }));
    void router.navigate("/account");
    await user.click(await screen.findByRole("button", { name: en.profileEditor.discard }));
    await act(async () => release(Response.json(me("manufacturer"))));
    expect(mock.mock.calls.filter(([, i]) => i?.method === "POST")).toHaveLength(0);
    await act(async () => done());
  });
  it("StrictMode cold load and ordinary pending filter change consume already-aborted signals", async () => {
    const mock = fixture("operator", {
      [`GET ${I}`]: (u, i) =>
        new Promise((resolve, reject) => {
          if (i?.signal?.aborted) {
            reject(new DOMException("Abort", "AbortError"));
            return;
          }
          i?.signal?.addEventListener("abort", () => reject(new DOMException("Abort", "AbortError")), { once: true });
          setTimeout(() => resolve(Response.json(page([own()], Number(u.searchParams.get("offset") ?? 0)))), 15);
        }),
    });
    const { router } = renderRoute("/operator/requests?archive=1", {
      locale: "en",
      routes: routes.map((r) => ({ ...r, element: <StrictMode>{r.element}</StrictMode> })),
    });
    await screen.findByText("Original request message");
    await act(async () => {
      await router.navigate("/operator/requests?archive=1&status=closed&offset=25");
    });
    await screen.findByText("Original request message");
    expect(screen.queryByText(en.operatorRequests.errors.forbidden)).toBeNull();
    expect(mock.mock.calls.every(([, i]) => !i?.signal || i.signal instanceof AbortSignal)).toBe(true);
  });
});

describe('historical request reconciliation is a staff-only, read-only surface',()=>{
  const original={id:R,subject:'Historical unresolved subject',message:'Captured historical text',created_at:T,reply:'Captured historical answer'},read={items:[{sourceTable:'imbc_requests',sourceId:R,sourceHash:'a'.repeat(64),sourceRevision:'073fe16c097293c17474002438a35b0e6116c1f1',issueCodes:['timestamp_invalid'],imbcRequestId:null,operatorRequestId:null,original}],total:1,offset:0,limit:25};
  it.each(['en','ru','kk']as const)('preserves captured history and explains issue in %s',async locale=>{
    const mock=fixture('director',{'GET /api/v1/imbc/request-reconciliation':{body:read}});renderRoute('/imbc/requests/reconciliation',{locale});await screen.findByText('Captured historical text');expect(screen.getByText(texts[locale].issues.timestamp_invalid)).toBeTruthy();expect(screen.queryByRole('textbox')).toBeNull();expect(mock.mock.calls.every(([,i])=>!i?.method||i.method==='GET')).toBe(true);
  });
  it('a terminal history refusal remains hidden through a later transient response',async()=>{
    let failure=0;fixture('expert',{'GET /api/v1/imbc/request-reconciliation':()=>failure===0?Response.json(read):problem(failure,failure===403?'forbidden':'busy')});const{user,queryClient}=renderRoute('/imbc/requests/reconciliation',{locale:'en'});await screen.findByText('Captured historical text');failure=403;await act(async()=>{await queryClient.refetchQueries({queryKey:['request-reconciliation']});});await screen.findByText(en.operatorRequests.errors.forbidden);failure=503;await user.click(screen.getByRole('button',{name:en.operatorRequests.reload}));expect(screen.queryByText('Captured historical text')).toBeNull();expect(screen.getByText(en.operatorRequests.errors.forbidden)).toBeTruthy();
  });
});

it('a confirmed CAS409 reload adopts the closed current record without pretending the old request is still writable',async()=>{
  let current=anon();const writes:RequestInit[]=[];fixture('manufacturer',{[`GET ${M}`]:()=>Response.json(page([current])),[`GET ${M}/${R}`]:()=>Response.json(current),[`POST ${M}/${R}/reply`]:(_u,i)=>{writes.push(i!);current=anon({status:'closed',reply:'Previously confirmed answer',repliedAt:'2026-11-18T00:00:00.000020Z',updatedAt:'2026-11-18T00:00:00.000020Z'});return problem(409,'conflict');}});const{user}=renderRoute('/manufacturer/requests?archive=1',{locale:'en'}),d=await detail(user);await user.type(d.getByRole('textbox',{name:en.operatorRequests.reply}),'My conflicting answer');await user.click(d.getByRole('button',{name:en.operatorRequests.sendReply}));await d.findByText(en.operatorRequests.errors.conflict);await user.click(d.getByRole('button',{name:en.operatorRequests.reloadKeep}));await d.findByText('Previously confirmed answer');expect(d.queryByRole('textbox')).toBeNull();expect(d.queryByRole('button',{name:en.operatorRequests.sendReply})).toBeNull();expect(writes).toHaveLength(1);
});

it('retains the validated Company return origin when status filters change',async()=>{
  fixture('operator');const{user,router}=renderRoute('/operator/requests?archive=1&profile='+P,{locale:'en'});
  await act(async()=>{await router.navigate('/operator/requests?archive=1&profile='+P,{state:{from:'/companies/'+P}});});
  await screen.findByText('Original request message');expect(screen.getByRole('link',{name:en.operatorRequests.backCompany}).getAttribute('href')).toBe('/companies/'+P);
  await user.click(screen.getByRole('combobox'));await user.click(await screen.findByRole('option',{name:en.operatorRequests.closed}));
  await waitFor(()=>expect(router.state.location.search).toContain('status=closed'));
  expect(screen.getByRole('link',{name:en.operatorRequests.backCompany}).getAttribute('href')).toBe('/companies/'+P);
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


it('current GET write refusal cannot be bypassed by read-only reload after reply403',async()=>{
 let denied=false;let writes=0;
 fixture('manufacturer',{[`POST ${M}/${R}/reply`]:()=>{denied=true;writes++;return problem(403,'forbidden');},[`GET ${M}`]:()=>Response.json({...page([anon()]),capabilities:{canSend:false,canReply:false,canAnswer:false,canReplay:!denied}}),[`GET ${M}/${R}`]:()=>Response.json({record:anon(),capabilities:{canSend:false,canReply:!denied,canAnswer:false,canReplay:!denied}})});
 const{user}=renderRoute('/manufacturer/requests?archive=1',{locale:'en'}),d=await detail(user);
 await user.type(d.getByRole('textbox',{name:en.operatorRequests.reply}),'Preserved policy-refused reply');
 await user.click(d.getByRole('button',{name:en.operatorRequests.sendReply}));await d.findByText(en.operatorRequests.errors.forbidden);
 expect(denied).toBe(true);await user.click(d.getByRole('button',{name:en.operatorRequests.reload}));
 await waitFor(()=>expect(d.queryByRole('textbox')).toBeNull());
 expect((d.getByRole('button',{name:en.operatorRequests.retryIntent}) as HTMLButtonElement).disabled).toBe(true);expect(writes).toBe(1);
});


it('a read200 cannot restore a refused reply until fresh current capability authorizes it',async()=>{
 let allowed=true;let writes=0;
 const caps=()=>({canSend:false,canReply:allowed,canAnswer:false,canReplay:allowed});
 fixture('manufacturer',{[`GET ${M}/${R}`]:()=>Response.json({record:anon(),capabilities:caps()}),[`POST ${M}/${R}/reply`]:()=>{writes++;allowed=false;return problem(403,'forbidden');}});
 const{user}=renderRoute('/manufacturer/requests?archive=1',{locale:'en'}),d=await detail(user);await user.type(d.getByRole('textbox',{name:en.operatorRequests.reply}),'Retained exact answer');await user.click(d.getByRole('button',{name:en.operatorRequests.sendReply}));await d.findByText(en.operatorRequests.errors.forbidden);
 await user.click(d.getByRole('button',{name:en.operatorRequests.reload}));expect(d.queryByRole('textbox')).toBeNull();expect((d.getByRole('button',{name:en.operatorRequests.retryIntent})as HTMLButtonElement).disabled).toBe(true);expect(writes).toBe(1);
 allowed=true;await user.click(d.getByRole('button',{name:en.operatorRequests.reload}));await d.findByDisplayValue('Retained exact answer');expect((d.getByRole('button',{name:en.operatorRequests.retryIntent})as HTMLButtonElement).disabled).toBe(false);
});
it('missing GET capabilities remain read-only without role-based fallback',async()=>{
 stubApi({'GET /api/auth/me':{body:me('manufacturer')},[`GET ${M}`]:{body:page([anon()])},[`GET ${M}/${R}`]:{body:{record:anon()}}});
 const{user}=renderRoute('/manufacturer/requests?archive=1',{locale:'en'}),d=await detail(user);expect(d.getByText('Anonymous operator question')).toBeTruthy();expect(d.queryByRole('textbox')).toBeNull();expect(d.queryByRole('button',{name:en.operatorRequests.sendReply})).toBeNull();
});
it('a newly opened closed request cannot use canReplay to create another answer',async()=>{
 const row=anon({status:'closed',reply:'Previously committed reply',repliedAt:T});const mock=fixture('manufacturer',{[`GET ${M}`]:{body:page([row])},[`GET ${M}/${R}`]:{body:{record:row,capabilities:{canSend:false,canReply:false,canAnswer:false,canReplay:true}}}});
 const{user}=renderRoute('/manufacturer/requests?archive=1',{locale:'en'}),d=await detail(user);expect(d.getByText('Previously committed reply')).toBeTruthy();expect(d.queryByRole('textbox')).toBeNull();expect(d.queryByRole('button',{name:en.operatorRequests.retryIntent})).toBeNull();expect(mock.mock.calls.some(([,i])=>i?.method==='POST')).toBe(false);
});
it('manufacturer requests are staff-read-only even for an expert',async()=>{
 const path='/api/v1/imbc/operator-requests',row={...anon(),senderUserId:A,operatorOrganizationId:O,operatorOrganizationName:'Private operator',senderName:'Private requester'};
 const mock=fixture('expert',{[`GET ${path}`]:{body:page([row])},[`GET ${path}/${R}`]:{body:{record:row,capabilities:{canSend:false,canReply:false,canAnswer:false,canReplay:false}}}});
 const{user}=renderRoute('/imbc/requests/operator?archive=1',{locale:'en'}),d=await detail(user);expect(d.queryByRole('textbox')).toBeNull();expect(d.queryByRole('button',{name:en.operatorRequests.sendReply})).toBeNull();expect(mock.mock.calls.some(([,i])=>i?.method==='POST')).toBe(false);
});
it('a held fresh capability cannot POST after the actor organization changes',async()=>{
 let hold=false,release:(r:Response)=>void=()=>{};const pending=new Promise<Response>(r=>release=r);
 const mock=fixture('manufacturer',{[`GET ${M}/${R}`]:()=>hold?pending:Response.json({record:anon(),capabilities:{canSend:false,canReply:true,canAnswer:false,canReplay:true}})});
 const{user,queryClient}=renderRoute('/manufacturer/requests?archive=1',{locale:'en'}),d=await detail(user);await user.type(d.getByRole('textbox',{name:en.operatorRequests.reply}),'Late scope answer');hold=true;await user.click(d.getByRole('button',{name:en.operatorRequests.sendReply}));await waitFor(()=>expect(mock.mock.calls.filter(([u])=>String(u).endsWith('/'+R)).length).toBeGreaterThan(1));const b=me('manufacturer',id(9099));await act(async()=>{queryClient.setQueryData(meKey,b);release(Response.json({record:anon(),capabilities:{canSend:false,canReply:true,canAnswer:false,canReplay:true}}));});expect(queryClient.getQueryData(meKey)).toEqual(b);expect(mock.mock.calls.some(([,i])=>i?.method==='POST')).toBe(false);
});
