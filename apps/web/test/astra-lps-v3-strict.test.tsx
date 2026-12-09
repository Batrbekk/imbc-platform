import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { Providers } from "@/components/app/providers";
import { createQueryClient } from "@/lib/query-client";
import type { Me } from "@/lib/session";
import { StrictMode, useEffect } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AppShell } from "@/components/app/app-shell";
import { LpsPage } from "@/routes/app/lps";
import { LpsCompaniesPage } from "@/routes/app/lps-companies";
import { meKey } from "@/lib/session";
import en from "../messages/en.json";
import { lpsList, lpsMe, LPS_COMPANY, LPS_ENTRY, stubLps } from "./support/lps";

import { renderRoute } from "./support/render";

let client: QueryClient;
function Shell() {
  const value = useQueryClient();
  useEffect(() => { client = value; }, [value]);
  return <AppShell />;
}
const routes = [{ Component: Shell, children: [
  { path: "/lps", Component: LpsPage, handle: { title: "lps.title", preserveTransientSession: true } },
  { path: "/lps/companies", Component: LpsCompaniesPage, handle: { title: "lps.companies", preserveTransientSession: true } },
] }, { path: "/auth/verify", element: <p>Verification</p> }, { path: "/auth/responsibility", element: <p>Responsibility</p> }, { path: "/login", element: <p>Sign in</p> }];
const entryRecord = { ...LPS_ENTRY }; delete (entryRecord as Partial<typeof entryRecord>).rowNumber;
/*
*/
const shapes = [
  { path: "/lps", api: "entries", id: LPS_ENTRY.id, label: en.lpsProjects.form.scope, marker: LPS_ENTRY.scopeDescription,
    body: (marker: string) => lpsList([{ ...LPS_ENTRY, scopeDescription: marker }]), record: entryRecord },
  { path: "/lps/companies", api: "companies", id: LPS_COMPANY.id, label: en.lps.companyNameRequired, marker: LPS_COMPANY.name,
    body: (marker: string) => ({ total: 1, offset: 0, limit: 50, items: [{ ...LPS_COMPANY, name: marker }] }), record: LPS_COMPANY },
];
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refusal = (status: number) => response({ code: status === 403 ? "forbidden" : status === 401 ? "unauthenticated" : "not_found" }, status);


const strictRouters:ReturnType<typeof createMemoryRouter>[]=[];
afterEach(()=>{for(const r of strictRouters)r.dispose();strictRouters.length=0;});
function strictRoute(path:string){
 const queryClient=createQueryClient();queryClient.setDefaultOptions({queries:{retry:false}});
 const router=createMemoryRouter(routes,{initialEntries:[path]});strictRouters.push(router);
 const user=userEvent.setup();window.history.replaceState(null,"",path);document.documentElement.lang="en";
 render(<StrictMode><Providers initialLocale="en" initialMessages={en} queryClient={queryClient}><RouterProvider router={router}/></Providers></StrictMode>);
 return {user,router,queryClient};
}
describe("Astra LPS v3 StrictMode and response generation",()=>{
 it.each(shapes)("$path root StrictMode cancellation still loads and first Retry restores a hidden dirty editor",async shape=>{
  let cancelled=0,failMe=false;
  stubLps("expert",{
   "GET /api/auth/me":()=>failMe?refusal(503):response(lpsMe("expert")),
   [`GET /api/v1/lps/${shape.api}`]:(_url,init)=>new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>resolve(response(shape.body(shape.marker))),20);
    const abort=()=>{clearTimeout(timer);cancelled++;reject(new DOMException("Aborted","AbortError"));};
    if(init?.signal?.aborted)abort();else init?.signal?.addEventListener("abort",abort,{once:true});
   }),
   [`GET /api/v1/lps/${shape.api}/${shape.id}`]:{body:shape.record},
  });
  const {user,queryClient}=strictRoute(shape.path);
  await waitFor(()=>expect(cancelled).toBeGreaterThan(0));
  await waitFor(()=>expect(document.body.textContent).toContain(shape.marker));
  await screen.findByRole("table");
  if (shape.path === "/lps/companies") await user.click(await screen.findByRole("button", {name:/^Actions for /}));
  await user.click(screen.getByRole(shape.path === "/lps/companies" ? "menuitem" : "button",{name:en.lps.edit}));
  const field=await screen.findByRole("textbox",{name:shape.label});await user.type(field," strict dirty memory");
  failMe=true;await act(()=>queryClient.invalidateQueries({queryKey:meKey}));
  await waitFor(()=>expect(screen.queryByRole("textbox",{name:shape.label})).toBeNull());failMe=false;
  await user.click(within(screen.getByRole("dialog")).getByRole("button",{name:en.lps.retry}));
  await waitFor(()=>expect(screen.getByRole("textbox",{name:shape.label})).toHaveProperty("value",shape.marker+" strict dirty memory"));
 });
 it.each(shapes)("$path same-component query navigation ignores only its cancelled prior read",async shape=>{
  let cancelled=0,started=false;
  stubLps("expert",{[`GET /api/v1/lps/${shape.api}`]:(url,init)=>new Promise((resolve,reject)=>{
   const next=url.searchParams.get("offset")==="50";started=true;
   const timer=setTimeout(()=>resolve(response({...shape.body(next?"Current page after cancellation":"Old pending page"),total:51,offset:next?50:0})),next?10:1000);
   const abort=()=>{clearTimeout(timer);if(!next)cancelled++;reject(new DOMException("Aborted","AbortError"));};
   if(init?.signal?.aborted)abort();else init?.signal?.addEventListener("abort",abort,{once:true});
  })});
  const {router}=renderRoute(shape.path,{routes,locale:"en"});await waitFor(()=>expect(started).toBe(true));
  await act(()=>router.navigate(shape.path+"?offset=50"));
  await waitFor(()=>expect(cancelled).toBeGreaterThan(0));await screen.findAllByText("Current page after cancellation");
  expect(screen.queryByText("Old pending page")).toBeNull();
 });
 it.each(shapes)("$path legitimate fresh changed actor is accepted when no later cache observation exists",async shape=>{
  let failMe=false,current=lpsMe("expert");
  stubLps("expert",{
   "GET /api/auth/me":()=>failMe?refusal(503):response(current),
   [`GET /api/v1/lps/${shape.api}`]:()=>response(shape.body(current.user.organizationId===lpsMe("expert").user.organizationId?shape.marker:"Legitimate fresh company B")),
   [`GET /api/v1/lps/${shape.api}/${shape.id}`]:{body:shape.record},
  });
  const {user}=renderRoute(shape.path,{routes,locale:"en"});await screen.findByRole("table");
  failMe=true;await act(()=>client.invalidateQueries({queryKey:meKey}));await waitFor(()=>expect(screen.queryByRole("table")).toBeNull());
  failMe=false;current={...current,user:{...current.user,organizationId:"00000000-0000-4000-8000-000000008888"}};
  await user.click(screen.getByRole("button",{name:en.lps.retry}));await screen.findAllByText("Legitimate fresh company B");
  expect(client.getQueryData<Me>(meKey)?.user.organizationId).toBe(current.user.organizationId);
  expect(screen.queryByText(shape.marker)).toBeNull();
 });
 it.each(shapes)("$path late rejected recovery cannot publish an error over a newer observed actor",async shape=>{
  let failMe=false,hold=false,release!:(value:Response)=>void,current=lpsMe("expert");
  stubLps("expert",{
   "GET /api/auth/me":()=>failMe?refusal(503):hold?new Promise(resolve=>{release=resolve;}):response(current),
   [`GET /api/v1/lps/${shape.api}`]:()=>response(shape.body(current.user.organizationId===lpsMe("expert").user.organizationId?shape.marker:"Current fresh actor B")),
  });
  const {user}=renderRoute(shape.path,{routes,locale:"en"});await screen.findByRole("table");
  failMe=true;await act(()=>client.invalidateQueries({queryKey:meKey}));await waitFor(()=>expect(screen.queryByRole("table")).toBeNull());failMe=false;hold=true;
  await user.click(screen.getByRole("button",{name:en.lps.retry}));await waitFor(()=>expect(release).toBeTypeOf("function"));
  current={...current,user:{...current.user,organizationId:"00000000-0000-4000-8000-000000007777"}};
  await act(()=>client.setQueryData(meKey,current));await screen.findAllByText("Current fresh actor B");hold=false;
  await act(async()=>release(refusal(503)));
  expect(client.getQueryState(meKey)?.status).toBe("success");expect(client.getQueryData<Me>(meKey)?.user.organizationId).toBe(current.user.organizationId);
  await screen.findAllByText("Current fresh actor B");
 });
 it.each(shapes)("$path root StrictMode is usable with an immediate abort-ignoring transport",async shape=>{
  stubLps("expert");strictRoute(shape.path);
  await waitFor(()=>expect(document.body.textContent).toContain(shape.marker));
  await screen.findByRole("table");
 });

});
