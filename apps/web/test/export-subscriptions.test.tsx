import { createExportSubscriptionSchema, type ExportSubscription } from "@imbc/contracts";
import { focusManager, onlineManager } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WORKFLOW_REFRESH_MS } from "@/lib/live-refresh";
import { meKey, type Me } from "@/lib/session";
import { routes } from "@/router";

import en from "../messages/en.json";
import ru from "../messages/ru.json";
import { mockSmallScreen } from "./support/media";
import { problem, stubApi } from "./support/api";
import { renderRoute } from "./support/render";

const fixtureId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const me: Me = {
  user: { id: fixtureId(1), organizationId: fixtureId(2), role: "operator", organizationType: "operator",
    fullName: null, email: "operator@subscription-test.local", locale: "en" },
  gates: { mfa: true, responsibility: true }, homePath: "/dashboard",
};
const expected = { expectedAccountId: me.user.id, expectedOrganizationId: me.user.organizationId };
const other = { ...me, user: { ...me.user, id: fixtureId(3) } };
const root = "/api/v1/catalog/subscriptions";
const page = "/catalog/subscriptions";
const id = fixtureId(10), fileId = fixtureId(11);
const filePage = `${page}/files/${fileId}`;
const download = `${root}/files/${fileId}/content`;
const now = "2026-11-18T09:00:00.000Z", later = "2026-12-01T09:00:00.000Z";
const label = en.exportSubscriptions;
// The catalogue opens the exact same form as the Subscriptions workspace.
const subscribe = en.portal.catalogue.subscribe;
const item: ExportSubscription = {
  id, name: "Pipes in Atyrau", filters: { q: "pipes", region: ["KZ-ATY"], sort: "name" }, format: "xlsx",
  period: "weekly", state: "active", pauseReason: null, createdAt: now, nextRunAt: later,
};
const portal=en.portalExports;
const listRow=(row:ExportSubscription)=>({...row,groupAndType:'independent',version:1});
const pageOf=(items:unknown[])=>({items,total:items.length,unfilteredTotal:items.length,asOf:now});
const ready = {id:fixtureId(18),name:item.name,source:'scheduled',format:'xlsx',state:'ready',createdAt:now,filters:item.filters,rowCount:17,fileId,expiresAt:later};
const scopes = (url: URL) => ({
  expectedAccountId: url.searchParams.get("expectedAccountId"),
  expectedOrganizationId: url.searchParams.get("expectedOrganizationId"),
});
const readHead = (contentType: string) => new Response(null, { headers: { "content-type": contentType } });
const xlsx = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

afterEach(() => {
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
});

const refocusOffline = () => act(async () => {
  focusManager.setFocused(false);
  onlineManager.setOnline(false);
  focusManager.setFocused(true);
});
const reconnect = () => act(async () => onlineManager.setOnline(true));

describe("export subscription workspace", () => {
  it("opens the portal subscription panel with the captured catalogue filters, shows its live preview and submits the edited selection",async()=>{
    const previews:Record<string,unknown>[]=[], writes:ReturnType<typeof createExportSubscriptionSchema.parse>[]=[];
    stubApi({
      "GET /api/auth/me":{body:me},
      "GET /api/v1/catalog/search":{body:{items:[],total:0,page:2,pageSize:25}},
      "GET /api/v1/dictionaries/region/choices":{body:{items:[{code:"KZ-ATY",name:"Atyrau"}],total:1,page:1,pageSize:100}},
      "POST /api/v1/catalog/exports/preview":(_url,init)=>{
        previews.push(JSON.parse(String(init?.body)));
        return Response.json({contractVersion:2,profileCount:4,rowCount:7,snapshotTime:now,selectionBasis:"visible_verified_products"});
      },
      [`POST ${root}`]:(_url,init)=>{writes.push(createExportSubscriptionSchema.parse(JSON.parse(String(init?.body))));return Response.json(item);},
      [`GET ${root}/workspace`]:{body:pageOf([listRow(item)])},
    });
    const {user,router}=renderRoute("/catalog?q=pipes&region=KZ-ATY&page=2",{locale:"en"});
    await user.click(await screen.findByRole("button",{name:subscribe}));
    const dialog=await screen.findByRole("dialog",{name:portal.create}),panel=within(dialog);
    expect(dialog.classList.contains("final-dialog-subscription")).toBe(true);
    expect(panel.getByText(me.user.email)).toBeTruthy();
    expect((panel.getByLabelText(portal.q) as HTMLInputElement).value).toBe("pipes");
    // P2-09: каталог без «Показать неактивные» ищет активные и устаревшие — подписка берёт ту же выборку.
    await waitFor(()=>expect(previews).toContainEqual({q:"pipes",region:["KZ-ATY"],updateStatus:["active","outdated"],sort:"name"}));
    await panel.findByText(portal.preview.replace("{companies}","4").replace("{rows}","7"));
    await user.click(panel.getByRole("button",{name:/Clear: Region:/}));
    const region=panel.getByRole("button",{name:portal.region});
    expect(region.textContent).toBe(en.portal.catalogue.unifiedAny);
    expect(region.getAttribute("aria-describedby")).toBe("subscription-label-region");
    await user.click(panel.getByRole("radio",{name:"CSV"}));
    await user.click(panel.getByRole("radio",{name:label.periods.monthly}));
    await user.type(panel.getByLabelText(portal.subName+" *"),"Chosen suppliers");
    await user.clear(panel.getByLabelText(portal.q));await user.type(panel.getByLabelText(portal.q),"valves");
    expect(router.state.location.pathname).toBe(page);
    expect(router.state.location.search).toBe("");
    expect(JSON.stringify(router.state.location.state)).not.toContain("pipes");
    await waitFor(()=>expect(previews).toContainEqual({q:"valves",updateStatus:["active","outdated"],sort:"name"}));
    await user.click(panel.getByRole("button",{name:portal.save}));
    await screen.findByRole("heading",{name:portal.title});
    expect(writes).toEqual([{...expected,operationId:expect.any(String),groupAndType:"same-product",name:"Chosen suppliers",format:"csv",period:"monthly",filters:{q:"valves",updateStatus:["active","outdated"],sort:"name"}}]);
  });
  it("does not open or post the desktop subscription form on a phone",async()=>{
    mockSmallScreen(true);
    const api=stubApi({"GET /api/auth/me":{body:me},"GET /api/v1/catalog/search":{body:{items:[],total:0,page:1,pageSize:25}}});
    const {user}=renderRoute("/catalog",{locale:"en"});
    const action=await screen.findByRole("button",{name:subscribe});
    expect(action.closest("[data-mobile-desktop-only]")).toBeTruthy();
    expect(action.hasAttribute("disabled")).toBe(true);
    await user.click(action);
    expect(screen.queryByRole("dialog",{name:portal.create})).toBeNull();
    expect(api.mock.calls.some(([url,req])=>String(url).endsWith(root)&&req?.method==="POST")).toBe(false);
  });
  it("snapshots the current catalog search and retries uncertain creation with the same operation and owner", async () => {
    const requests: unknown[] = [];
    const parsed = [] as ReturnType<typeof createExportSubscriptionSchema.parse>[];
    stubApi({
      "GET /api/auth/me": { body: me },
      "GET /api/v1/catalog/search": { body: { items: [], total: 0, page: 2, pageSize: 25 } },
      [`POST ${root}`]: (_url, init) => {
        const body = JSON.parse(String(init?.body));
        requests.push(body);
        parsed.push(createExportSubscriptionSchema.parse(body));
        if (requests.length === 1) return Response.json({ code: "busy" }, { status: 503 });
        return Response.json(item);
      },
      [`GET ${root}/workspace`]: { body: pageOf([listRow(item)]) },
    });
    const { router, user } = renderRoute("/catalog?q=pipes&region=KZ-ATY&page=2", { locale: "en" });
    await user.click(await screen.findByRole("button", { name: subscribe }));
    const dialog = await screen.findByRole("dialog", { name: portal.create });
    await user.type(within(dialog).getByLabelText(portal.subName+" *"), item.name);
    await user.click(within(dialog).getByRole("button", { name: portal.save }));
    await screen.findByText(label.retrySame);
    await user.click(within(dialog).getByRole("button", { name: portal.save }));
    await screen.findByRole("heading", { name: portal.title });
    expect(router.state.location.pathname).toBe(page);
    expect(requests).toHaveLength(2);
    expect(requests[0]).toEqual(requests[1]);
    expect(requests[0]).toMatchObject({ groupAndType: "same-product" }); // OPR-04: snapshot the portal rule on retry.
    expect(parsed[0]).toMatchObject({ ...expected, name: item.name, format: "xlsx", period: "weekly",
      filters: { q: "pipes", region: ["KZ-ATY"] }, operationId: expect.any(String) });
    expect(parsed[0]?.filters).not.toHaveProperty("page");
    expect(parsed[0]?.filters).not.toHaveProperty("pageSize");
  });

  it("pauses, resumes and deletes only personal subscriptions; the saved run remains in unified history",async()=>{
    let state:ExportSubscription['state']='active'; const calls:unknown[]=[];
    stubApi({'GET /api/auth/me':{body:me},
      [`GET ${root}/workspace`]:url=>{expect(scopes(url)).toEqual(expected); return Response.json(pageOf(state==='deleted'?[]:[listRow({...item,state,pauseReason:state==='paused'?'user':null})]));},
      [`PATCH ${root}/${id}`]:(_url,init)=>{const input=JSON.parse(String(init?.body));calls.push(input);state=input.state;return Response.json({...item,state});},
      [`DELETE ${root}/${id}`]:url=>{calls.push(scopes(url));state='deleted';return new Response(null,{status:204});},
      [`GET ${root}/history`]:url=>{expect(scopes(url)).toEqual(expected); return Response.json(pageOf([ready,{...ready,id:fixtureId(19),name:'Unsuccessful run',state:'failed',rowCount:null,fileId:null,expiresAt:null}]));},
    });
    const {user}=renderRoute(page,{locale:'en'});
    const action=async(name:string)=>{await user.click(await screen.findByRole('button',{name:new RegExp('actions.*'+item.name,'i')}));await user.click(await screen.findByRole('menuitem',{name}));};
    await action(portal.pause);await screen.findByTitle(portal.paused);await action(portal.resume);await screen.findByText(portal.active);await action(portal.delete);
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button',{name:portal.delete}));
    await screen.findByText(portal.emptySubs);await user.click(screen.getByRole('tab',{name:portal.history}));
    const table=await screen.findByRole('table');expect(within(table).getByText('17')).toBeTruthy();expect(within(table).getByText(portal.failed)).toBeTruthy();
    const url=new URL(within(table).getByRole('link',{name:portal.download}).getAttribute('href')!,window.location.origin);
    expect(url.pathname).toBe(download);expect(scopes(url)).toEqual(expected);
    expect(calls).toEqual([{...expected,state:'paused'},{...expected,state:'active'},expected]);
  });

  it("refreshes a processing export passively and stops after its terminal receipt",async()=>{
    let reads=0;const pending={...ready,state:'processing',rowCount:null,fileId:null,expiresAt:null};
    stubApi({'GET /api/auth/me':{body:me},[`GET ${root}/workspace`]:{body:pageOf([])},
      [`GET ${root}/history`]:(url,init)=>{expect(scopes(url)).toEqual(expected);const isPassive=new Headers(init?.headers).get('x-imbc-passive-read')==='1';if(isPassive)reads++;return Response.json(pageOf([isPassive?ready:pending]));}});
    const {user}=renderRoute(page,{locale:'en'});
    await user.click(await screen.findByRole('tab',{name:portal.history}));await screen.findByText(portal.processing);vi.useFakeTimers();
    try{await act(async()=>{document.dispatchEvent(new Event('visibilitychange'));await vi.advanceTimersByTimeAsync(100);});expect(reads).toBe(1);
      expect(screen.getByText(portal.ready)).toBeTruthy();await act(async()=>vi.advanceTimersByTimeAsync(WORKFLOW_REFRESH_MS*3));expect(reads).toBe(1);}
    finally{vi.useRealTimers();}
  });

  it("does not poll while hidden or keep reading personal data after an authority refusal",async()=>{
    let reads=0;const visibility=vi.spyOn(document,'visibilityState','get').mockReturnValue('hidden');
    stubApi({'GET /api/auth/me':{body:me},[`GET ${root}/workspace`]:(url,init)=>{expect(scopes(url)).toEqual(expected);
      if(new Headers(init?.headers).get('x-imbc-passive-read')==='1'){reads++;return Response.json({code:'forbidden'},{status:403});}
      return Response.json(pageOf([listRow({...item,nextRunAt:new Date(Date.now()-30_000).toISOString()})]));}});
    renderRoute(page,{locale:'en'});await screen.findByText(item.name);vi.useFakeTimers();
    try{await act(async()=>vi.advanceTimersByTimeAsync(WORKFLOW_REFRESH_MS*3));expect(reads).toBe(0);
      visibility.mockReturnValue('visible');await act(async()=>{document.dispatchEvent(new Event('visibilitychange'));await vi.advanceTimersByTimeAsync(100);});
      expect(reads).toBe(1);expect(screen.queryByText(item.name)).toBeNull();await act(async()=>vi.advanceTimersByTimeAsync(WORKFLOW_REFRESH_MS*3));expect(reads).toBe(1);}
    finally{visibility.mockRestore();vi.useRealTimers();}
  });

  it("keeps the email continuation through sign-in without requesting file metadata for an anonymous visitor", async () => {
    const calls = stubApi({
      "GET /api/auth/me": problem(401, "session_expired"),
      [`HEAD ${download}`]: () => readHead(xlsx),
    });
    const { router } = renderRoute(filePage, { locale: "en" });
    await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
    expect(new URLSearchParams(router.state.location.search).get("returnTo")).toBe(filePage);
    await waitFor(() => expect(screen.getByRole("link", { name: en.login.button })).toBeTruthy());
    const login = new URL(screen.getByRole("link", { name: en.login.button }).getAttribute("href")!, window.location.origin);
    expect(login.pathname).toBe("/api/auth/login");
    expect(login.searchParams.get("returnTo")).toBe(filePage);
    expect(calls.mock.calls.some(call => call[1]?.method === "HEAD")).toBe(false);
  });

  it("hides the cached download offline and refuses a different owner after reconnect", async () => {
    let switched = false;
    const requests: unknown[] = [];
    stubApi({
      "GET /api/auth/me": () => Response.json(switched ? other : me),
      [`HEAD ${download}`]: url => {
        requests.push(scopes(url));
        return switched ? new Response(null, { status: 404 }) : readHead("text/csv");
      },
    });
    const { queryClient } = renderRoute(filePage, { locale: "ru" });
    await screen.findByRole("link", { name: ru.exportSubscriptions.download });
    await refocusOffline();
    await waitFor(() => expect(queryClient.getQueryState(meKey)?.fetchStatus).toBe("paused"));
    expect(screen.queryByRole("link", { name: ru.exportSubscriptions.download })).toBeNull();
    switched = true;
    await reconnect();
    await screen.findByText(ru.exportSubscriptions.unavailable);
    expect(screen.queryByRole("link", { name: ru.exportSubscriptions.download })).toBeNull();
    expect(requests[0]).toEqual(expected);
    expect(requests.at(-1)).toEqual({ ...expected, expectedAccountId: other.user.id });
  });

  it("hides A's history and file during revalidation, including a switch to B in the same browser",async()=>{
    let switched=false; let recover:((response:Response)=>void)|undefined;
    const second={...item,id:fixtureId(21),name:"Other owner's verified subscription"};
    const secondRun={...ready,id:fixtureId(22),name:"Second account's pending report",state:"processing",fileId:null,expiresAt:null,rowCount:null};
    stubApi({'GET /api/auth/me':()=>switched?new Promise<Response>(resolve=>{recover=resolve;}):Response.json(me),
      [`GET ${root}/workspace`]:url=>Response.json(pageOf(scopes(url).expectedAccountId===other.user.id?[listRow(second)]:[])),
      [`GET ${root}/history`]:url=>{const owner=scopes(url);expect(owner.expectedOrganizationId).toBe(expected.expectedOrganizationId);expect([me.user.id,other.user.id]).toContain(owner.expectedAccountId);return Response.json(pageOf([owner.expectedAccountId===other.user.id?secondRun:ready]));}});
    const {user,queryClient}=renderRoute(page,{locale:'en'});
    await user.click(await screen.findByRole('tab',{name:portal.history}));await screen.findByRole('link',{name:portal.download});
    const hidden=()=>{expect(screen.queryByText(item.name)).toBeNull();expect(screen.queryByRole('link',{name:portal.download})).toBeNull();};
    await refocusOffline();await waitFor(()=>expect(queryClient.getQueryState(meKey)?.fetchStatus).toBe('paused'));hidden();
    switched=true;await reconnect();await waitFor(()=>expect(recover).toBeDefined());hidden();
    await act(async()=>recover!(Response.json(other)));await screen.findByText(secondRun.name);hidden();
    expect(screen.getByRole("tab",{name:portal.history}).getAttribute("aria-selected")).toBe("true");
    await user.click(screen.getByRole("tab",{name:portal.subscriptions}));await screen.findByText(second.name);hidden();
  });
  it("hides a paused personal read even when the cached identity is still idle",async()=>{
    stubApi({'GET /api/auth/me':{body:me},[`GET ${root}/workspace`]:{body:pageOf([listRow(item)])}});
    const {queryClient}=renderRoute(page,{locale:'en'});await screen.findByText(item.name);
    await act(async()=>{onlineManager.setOnline(false);await queryClient.invalidateQueries({queryKey:['portal-export-workspace',expected.expectedAccountId,expected.expectedOrganizationId]});});
    expect(queryClient.getQueryState(meKey)?.fetchStatus).toBe('idle');await waitFor(()=>expect(screen.queryByText(item.name)).toBeNull());
    await reconnect();await screen.findByText(item.name);
  });

  it("hides an open catalog draft during an offline recheck and discards it when B is confirmed", async () => {
    let switched = false;
    const calls = stubApi({
      [`GET ${root}/workspace`]: { body: pageOf([listRow(item)]) },
      "GET /api/auth/me": () => Response.json(switched ? other : me),
      "GET /api/v1/catalog/search": { body: { items: [], total: 0, page: 1, pageSize: 25 } },
    });
    const { user, queryClient } = renderRoute("/catalog?q=pipes", { locale: "en" });
    await user.click(await screen.findByRole("button", { name: subscribe }));
    const first = await screen.findByRole("dialog", { name: portal.create });
    await user.type(within(first).getByLabelText(portal.subName+" *"), "A's private draft name");
    await refocusOffline();
    await waitFor(() => expect(queryClient.getQueryState(meKey)?.fetchStatus).toBe("paused"));
    expect(screen.queryByRole("dialog", { name: portal.create })).toBeNull();
    expect(screen.queryByRole("button", { name: subscribe })).toBeNull();
    switched = true;
    await reconnect();
    await user.click(await screen.findByRole("button", { name: subscribe }));
    const second = await screen.findByRole("dialog", { name: portal.create });
    expect((within(second).getByLabelText(portal.subName+" *") as HTMLInputElement).value).toBe("");
    expect(calls.mock.calls.some(call => String(call[0]).endsWith(root) && call[1]?.method === "POST")).toBe(false);
  });

  it("keeps the new owner's draft when the previous owner's create finishes", async () => {
    let switched = false;
    let completeFirst!: (response: Response) => void;
    const firstResponse = new Promise<Response>(resolve => { completeFirst = resolve; });
    const secondName = "New owner's current draft";
    const attempts: ReturnType<typeof createExportSubscriptionSchema.parse>[] = [];
    stubApi({
      "GET /api/auth/me": () => Response.json(switched ? other : me),
      "GET /api/v1/catalog/search": { body: { items: [], total: 0, page: 1, pageSize: 25 } },
      [`POST ${root}`]: (_url, init) => {
        attempts.push(createExportSubscriptionSchema.parse(JSON.parse(String(init?.body))));
        return attempts.length === 1 ? firstResponse : Response.json({ ...item, name: secondName }, { status: 201 });
      },
      [`GET ${root}/workspace`]: {body:pageOf([listRow({...item,name:secondName})])},
    });
    const { user, router, queryClient } = renderRoute("/catalog?q=pipes", { locale: "en" });
    await user.click(await screen.findByRole("button", { name: subscribe }));
    const first = await screen.findByRole("dialog", { name: portal.create });
    await user.type(within(first).getByLabelText(portal.subName+" *"), item.name);
    await user.click(within(first).getByRole("button", { name: portal.save }));
    await waitFor(() => expect(attempts).toHaveLength(1));

    await refocusOffline();
    await waitFor(() => expect(queryClient.getQueryState(meKey)?.fetchStatus).toBe("paused"));
    switched = true;
    await reconnect();
    await user.click(await screen.findByRole("button", { name: subscribe }));
    const second = await screen.findByRole("dialog", { name: portal.create });
    await user.type(within(second).getByLabelText(portal.subName+" *"), secondName);
    await act(async () => completeFirst(Response.json(item, { status: 201 })));
    await waitFor(() => expect(queryClient.getMutationCache().getAll()[0]?.state.status).toBe("success"));
    expect(router.state.location.pathname).toBe(page);
    expect(router.state.navigation.state).toBe("idle");
    const current = screen.getByRole("dialog", { name: portal.create });
    expect((within(current).getByLabelText(portal.subName+" *") as HTMLInputElement).value).toBe(secondName);
    expect(attempts).toHaveLength(1);

    await user.click(within(current).getByRole("button", { name: portal.save }));
    await screen.findByRole("heading", { name: portal.title });
    await screen.findByText(secondName);
    expect(attempts).toHaveLength(2);
    expect(attempts[0]).toMatchObject({ ...expected, name: item.name });
    expect(attempts[1]).toMatchObject({ ...expected, expectedAccountId: other.user.id, name: secondName });
    expect(attempts[0]?.operationId).not.toBe(attempts[1]?.operationId);
  });

  it("does not replace a lazy catalog destination when an already submitted create succeeds", async () => {
    let complete!: (response: Response) => void;
    const response = new Promise<Response>(resolve => { complete = resolve; });
    let openRoute!: (value: { Component: () => null }) => void;
    const lazy = new Promise<{ Component: () => null }>(resolve => { openRoute = resolve; });
    stubApi({
      "GET /api/auth/me": { body: me },
      "GET /api/v1/catalog/search": { body: { items: [], total: 0, page: 1, pageSize: 25 } },
      [`POST ${root}`]: () => response,
      [`GET ${root}/workspace`]: { body: pageOf([listRow(item)]) },
    });
    const { user, router, queryClient } = renderRoute("/catalog", {
      locale: "en",
      routes: [{ ...routes[0], index: false, children: [...routes[0]!.children!, { path: "pending-card", lazy: () => lazy }] }],
    });
    await user.click(await screen.findByRole("button", { name: subscribe }));
    const dialog = await screen.findByRole("dialog", { name: portal.create });
    await user.type(within(dialog).getByLabelText(portal.subName+" *"), item.name);
    await user.click(within(dialog).getByRole("button", { name: portal.save }));
    await screen.findByRole("button", { name: portal.saving });
    let navigation!: Promise<void>;
    await act(async () => { navigation = router.navigate("/pending-card"); });
    expect(router.state.location.pathname).toBe(page);
    expect(router.state.navigation.location?.pathname).toBe("/pending-card");
    await act(async () => complete(Response.json(item, { status: 201 })));
    await waitFor(() => expect(queryClient.getMutationCache().getAll()[0]?.state.status).toBe("success"));
    expect(router.state.navigation.location?.pathname).toBe("/pending-card");
    await act(async () => { openRoute({ Component: () => null }); await navigation; });
    expect(router.state.location.pathname).toBe("/pending-card");
  });

  it("does not navigate on a successful create while the same owner's authority is unresolved", async () => {
    let complete!: (response: Response) => void;
    const response = new Promise<Response>(resolve => { complete = resolve; });
    const calls = stubApi({
      "GET /api/auth/me": { body: me },
      "GET /api/v1/catalog/search": { body: { items: [], total: 0, page: 1, pageSize: 25 } },
      [`POST ${root}`]: () => response,
      [`GET ${root}/workspace`]: { body: pageOf([listRow(item)]) },
    });
    const { user, router, queryClient } = renderRoute("/catalog", { locale: "en" });
    await user.click(await screen.findByRole("button", { name: subscribe }));
    const dialog = await screen.findByRole("dialog", { name: portal.create });
    await user.type(within(dialog).getByLabelText(portal.subName+" *"), item.name);
    await user.click(within(dialog).getByRole("button", { name: portal.save }));
    await screen.findByRole("button", { name: portal.saving });
    await refocusOffline();
    await waitFor(() => expect(queryClient.getQueryState(meKey)?.fetchStatus).toBe("paused"));
    await act(async () => complete(Response.json(item, { status: 201 })));
    await waitFor(() => expect(queryClient.getMutationCache().getAll()[0]?.state.status).toBe("success"));
    expect(router.state.location.pathname).toBe(page);
    expect(router.state.navigation.state).toBe("idle");
    expect(screen.queryByRole("dialog", { name: portal.create })).toBeNull();
    await reconnect();
    await screen.findByRole("button", { name: subscribe });
    expect(screen.queryByRole("dialog", { name: portal.create })).toBeNull();
    // Ссылки «Подписки» в шапке каталога больше нет: тот же переход — пункт меню Оператора.
    await user.click(screen.getByRole("link", { name: en.portal.shell.subscriptions }));
    await screen.findByText(item.name);
    expect(calls.mock.calls.filter(call => String(call[0]).endsWith(root) && call[1]?.method === "POST")).toHaveLength(1);
  });

  it.each(["503", "lost response"] as const)("retains the same uncertain operation after the same owner reconnects (%s)", async outcome => {
    const writes = new Map<string, ExportSubscription>();
    const attempts: ReturnType<typeof createExportSubscriptionSchema.parse>[] = [];
    let temporarilyUnavailable = false;
    stubApi({
      "GET /api/auth/me": () => temporarilyUnavailable ? Response.json({ code: "busy" }, { status: 503 }) : Response.json(me),
      "GET /api/v1/catalog/search": { body: { items: [], total: 0, page: 1, pageSize: 25 } },
      [`POST ${root}`]: (_url, init) => {
        const request = createExportSubscriptionSchema.parse(JSON.parse(String(init?.body)));
        attempts.push(request);
        // Model an acknowledged server commit with a missing or unavailable response to the browser.
        if (!writes.has(request.operationId)) writes.set(request.operationId, item);
        if (attempts.length === 1) {
          if (outcome === "lost response") throw new TypeError("fixture response lost");
          return Response.json({ code: "busy" }, { status: 503 });
        }
        return Response.json(writes.get(request.operationId));
      },
      [`GET ${root}/workspace`]: () => Response.json(pageOf([...writes.values()].map(listRow))),
    });
    const { user, queryClient } = renderRoute("/catalog?q=pipes&region=KZ-ATY", { locale: "en" });
    await user.click(await screen.findByRole("button", { name: subscribe }));
    const dialog = await screen.findByRole("dialog", { name: portal.create });
    await user.type(within(dialog).getByLabelText(portal.subName+" *"), item.name);
    await user.click(within(dialog).getByRole("button", { name: portal.save }));
    await screen.findByText(label.retrySame);
    await refocusOffline();
    await waitFor(() => expect(queryClient.getQueryState(meKey)?.fetchStatus).toBe("paused"));
    expect(screen.queryByRole("dialog", { name: portal.create })).toBeNull();
    expect(screen.queryByRole("button", { name: subscribe })).toBeNull();
    expect(attempts).toHaveLength(1);
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("button", { name: en.catalogDownload.catalog })).toBeNull();
    if (outcome === "503") temporarilyUnavailable = true;
    await reconnect();
    if (temporarilyUnavailable) {
      await waitFor(() => expect(queryClient.getQueryState(meKey)?.status).toBe("error"));
      expect(screen.queryByRole("dialog", { name: portal.create })).toBeNull();
      temporarilyUnavailable = false;
      await user.click(await screen.findByRole("button", { name: en.common.retry }));
    }
    const retained = await screen.findByRole("dialog", { name: portal.create });
    expect((within(retained).getByLabelText(portal.subName+" *") as HTMLInputElement).value).toBe(item.name);
    expect(within(retained).getByText(label.retrySame)).toBeTruthy();
    await user.click(within(retained).getByRole("button", { name: portal.save }));
    await screen.findByRole("heading", { name: portal.title });
    expect(await screen.findByText(item.name)).toBeTruthy();
    expect(attempts).toHaveLength(2);
    expect(attempts[1]).toEqual(attempts[0]);
    expect(attempts[0]).toMatchObject({ ...expected, name: item.name, filters: { q: "pipes", region: ["KZ-ATY"] } });
    expect(writes.size).toBe(1);
  });

  it.each(["same owner", "different owner", "denied"] as const)("hides lost-response intent during a catalog halt and recovers only for the same owner (%s)", async outcome => {
    const attempts: ReturnType<typeof createExportSubscriptionSchema.parse>[] = [];
    const writes = new Map<string, ExportSubscription>();
    const filters = "?q=pipes&region=KZ-ATY";
    let stage: "open" | "contradictory" | "recovery" = "open";
    let refusedReads = 0, automaticMeReads = 0;
    stubApi({
      "GET /api/auth/me": () => {
        if (stage === "contradictory") automaticMeReads++;
        if (stage === "recovery" && outcome === "denied")
          return Response.json({ code: "session_expired" }, { status: 401 });
        return Response.json(stage === "recovery" && outcome === "different owner" ? other : me);
      },
      "GET /api/v1/catalog/search": { body: { items: [], total: 0, page: 1, pageSize: 25 } },
      [`POST ${root}`]: (_url, init) => {
        const request = createExportSubscriptionSchema.parse(JSON.parse(String(init?.body)));
        attempts.push(request);
        if (!writes.has(request.operationId)) writes.set(request.operationId, item);
        if (attempts.length === 1) throw new TypeError("fixture lost the committed response");
        return Response.json(writes.get(request.operationId), { status: 201 });
      },
      [`GET ${root}/workspace`]: () => {
        if (stage === "contradictory") {
          refusedReads++;
          return Response.json({ code: "subscription_context_changed" }, { status: 409 });
        }
        return Response.json(pageOf([...writes.values()].map(listRow)));
      },
    });
    const { user, queryClient, router } = renderRoute(`/catalog${filters}`, { locale: "en" });
    await user.click(await screen.findByRole("button", { name: subscribe }));
    const dialog = await screen.findByRole("dialog", { name: portal.create });
    await user.type(within(dialog).getByLabelText(portal.subName+" *"), item.name);
    await user.click(within(dialog).getByRole("button", { name: portal.save }));
    await screen.findByText(label.retrySame);

    stage = "contradictory";
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: ["portal-export-workspace", expected.expectedAccountId, expected.expectedOrganizationId],
      });
    });
    const retry = await screen.findByRole("button", { name: /^(Retry|Try again)$/ });
    expect(refusedReads).toBe(2);
    expect(automaticMeReads).toBe(1);
    expect(screen.queryByRole("dialog", { name: portal.create })).toBeNull();
    expect(screen.queryByRole("button", { name: subscribe })).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    expect(attempts).toHaveLength(1);
    expect(writes.size).toBe(1);

    stage = "recovery";
    await user.click(retry);
    if (outcome === "denied") {
      await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
      expect(screen.queryByRole("dialog", { name: portal.create })).toBeNull();
      expect(attempts).toHaveLength(1);
      return;
    }
    if (outcome === "different owner") {
      const start = await screen.findByRole("button", { name: subscribe });
      expect(screen.queryByRole("dialog", { name: portal.create })).toBeNull();
      await user.click(start);
      const fresh = await screen.findByRole("dialog", { name: portal.create });
      expect((within(fresh).getByLabelText(portal.subName+" *") as HTMLInputElement).value).toBe("");
      expect(attempts).toHaveLength(1);
      return;
    }
    const retained = await screen.findByRole("dialog", { name: portal.create });
    expect((within(retained).getByLabelText(portal.subName+" *") as HTMLInputElement).value).toBe(item.name);
    expect(within(retained).getByText(label.retrySame)).toBeTruthy();
    await user.click(within(retained).getByRole("button", { name: portal.save }));
    await screen.findByRole("heading", { name: portal.title });
    expect(attempts).toHaveLength(2);
    expect(attempts[1]).toEqual(attempts[0]);
    expect(attempts[0]).toMatchObject({ ...expected, name: item.name, filters: { q: "pipes", region: ["KZ-ATY"] } });
    expect(writes.size).toBe(1);
  });
});
