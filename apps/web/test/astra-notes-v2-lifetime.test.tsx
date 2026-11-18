import { StrictMode } from "react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { Providers } from "@/components/app/providers";
import { createQueryClient } from "@/lib/query-client";
import { routes } from "@/router";
import { type Role, type OperatorNoteRead } from "@imbc/contracts";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { focusManager } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Me } from "@/lib/session";
import { meKey } from "@/lib/session";
import { stubApi, type ApiReply } from "./support/api";
import { renderRoute } from "./support/render";
import en from "../messages/en.json";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const PROFILE = uuid(900),
  ORG = uuid(901),
  ACTOR = uuid(902),
  MANUFACTURER = uuid(903),
  NOTE = uuid(904),
  BASE = `/api/v1/profiles/${PROFILE}/operator-notes`,
  URL = `/companies/${PROFILE}/operator-notes`,
  TIME = "2026-11-16T04:05:06.123456Z";
const me = (role: Role = "operator", org = ORG): Me => ({
  user: {
    id: ACTOR,
    email: `${role}@notes.local`,
    fullName: "Demo author",
    role,
    organizationId: org,
    organizationType:
      role === "operator"
        ? "operator"
        : role === "manufacturer"
          ? "manufacturer"
          : role === "observer"
            ? "observer"
            : "imbc",
    locale: "en",
  },
  gates: { mfa: true, responsibility: true },
  homePath: "/dashboard",
});
const note = (patch: Partial<OperatorNoteRead> = {}): OperatorNoteRead => ({
  id: NOTE,
  profileId: PROFILE,
  manufacturerOrganizationId: MANUFACTURER,
  operatorOrganizationId: ORG,
  operatorOrganizationName: "Demo operator",
  authorId: ACTOR,
  authorName: "Demo author",
  body: "Original private note\nFull entered text",
  createdAt: TIME,
  updatedAt: TIME,
  deletedAt: null,
  ...patch,
});
function fixture(role: Role = "operator", overrides: Record<string, ApiReply> = {}) {
  return stubApi({
    "GET /api/auth/me": { body: me(role) },
    [`GET ${BASE}`]: {
      body: {
        profileId: PROFILE,
        manufacturerOrganizationId: MANUFACTURER,
        operatorOrganizationId: role === "operator" ? ORG : null,
        canWrite: role === "operator",
        items: [
          note(),
          note({ id: uuid(905), authorId: uuid(906), authorName: "Demo colleague", body: "Colleague private note" }),
        ],
        total: 2,
        offset: 0,
        limit: 25,
      },
    },
    [`GET ${BASE}/${NOTE}/history`]: {
      body: {
        items: [
          {
            id: uuid(910),
            at: TIME,
            action: "operator_note.created",
            actorId: ACTOR,
            actorName: "Demo author",
            before: null,
            after: note(),
          },
        ],
        nextCursor: null,
      },
    },
    ...overrides,
  });
}
afterEach(() => {
  vi.restoreAllMocks();
  focusManager.setFocused(undefined);
});
async function editor(user: ReturnType<typeof renderRoute>["user"]) {
  await screen.findByText("Colleague private note");
  await user.click(screen.getByRole("button", { name: en.operatorNotes.createTitle }));
  return within(await screen.findByRole("dialog"));
}

const strictRouters: ReturnType<typeof createMemoryRouter>[]=[];
afterEach(()=>{for(const r of strictRouters)r.dispose();strictRouters.length=0;});
function strictRoute(){
 const queryClient=createQueryClient();queryClient.setDefaultOptions({queries:{retry:false}});
 const router=createMemoryRouter(routes,{initialEntries:[URL]});strictRouters.push(router);
 const user=userEvent.setup();document.documentElement.lang="en";
 render(<StrictMode><Providers initialLocale="en" initialMessages={en} queryClient={queryClient}><RouterProvider router={router}/></Providers></StrictMode>);
 return {user,queryClient,router};
}
describe("Astra Notes v2 independent lifetime controls",()=>{
 it("production StrictMode loads current notes after a cancelled initial fetch and opens an editor",async()=>{
  let cancelled=0;
  fixture("operator",{[`GET ${BASE}`]:(_url,init)=>new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>resolve(Response.json({profileId:PROFILE,manufacturerOrganizationId:MANUFACTURER,operatorOrganizationId:ORG,canWrite:true,items:[note(),note({id:uuid(905),body:"Colleague private note"})],total:2,offset:0,limit:25})),20);
   const aborted=()=>{clearTimeout(timer);cancelled++;reject(new DOMException("The operation was aborted","AbortError"));};
   if(init?.signal?.aborted)aborted();else init?.signal?.addEventListener("abort",aborted,{once:true});
  })});
  const {user}=strictRoute();
  await waitFor(()=>expect(cancelled).toBeGreaterThan(0));
  await waitFor(()=>expect(document.body.textContent).toContain("Colleague private note"));
  await user.click(screen.getByRole("button",{name:en.operatorNotes.createTitle}));
  await screen.findByRole("dialog");
 });
 it("a current responsibility-gate refusal fences a delayed save preflight before cache publication",async()=>{
  let stalled=false,release!:(value:Response)=>void;
  const mock=fixture("operator",{"GET /api/auth/me":()=>stalled?new Promise(resolve=>{release=resolve;}):Response.json(me()),[`POST ${BASE}`]:()=>Response.json(note(),{status:201})});
  const {user,queryClient}=renderRoute(URL,{locale:"en"}),dialog=await editor(user);
  await user.type(dialog.getByRole("textbox"),"Gate-bound private intent");stalled=true;
  await user.click(dialog.getByRole("button",{name:en.operatorNotes.save}));await waitFor(()=>expect(release).toBeTypeOf("function"));
  await act(()=>queryClient.setQueryData(meKey,{...me(),gates:{mfa:true,responsibility:false}}));
  stalled=false;await act(async()=>release(Response.json(me())));
  expect(queryClient.getQueryData<Me>(meKey)?.gates.responsibility).toBe(false);
  expect(mock.mock.calls.filter(([,init])=>init?.method==="POST")).toHaveLength(0);
  expect(document.body.textContent).not.toContain("Gate-bound private intent");
 });
 it("a harmless locale/name refresh keeps an authorised pending save usable",async()=>{
  let stalled=false,release!:(value:Response)=>void,created=false;
  const list=()=>({profileId:PROFILE,manufacturerOrganizationId:MANUFACTURER,operatorOrganizationId:ORG,canWrite:true,items:[note(),note({id:uuid(905),body:created?"Saved ordinary intent":"Colleague private note"})],total:2,offset:0,limit:25});
  const mock=fixture("operator",{"GET /api/auth/me":()=>stalled?new Promise(resolve=>{release=resolve;}):Response.json(me()),[`GET ${BASE}`]:()=>Response.json(list()),[`POST ${BASE}`]:()=>{created=true;return Response.json(note({body:"Saved ordinary intent"}),{status:201});}});
  const {user,queryClient}=renderRoute(URL,{locale:"en"}),dialog=await editor(user);
  await user.type(dialog.getByRole("textbox"),"Saved ordinary intent");stalled=true;
  await user.click(dialog.getByRole("button",{name:en.operatorNotes.save}));await waitFor(()=>expect(release).toBeTypeOf("function"));
  await act(()=>queryClient.setQueryData(meKey,{...me(),user:{...me().user,locale:"ru",fullName:"Current display name"}}));
  stalled=false;await act(async()=>release(Response.json(me())));
  await waitFor(()=>expect(screen.queryByRole("dialog")).toBeNull());
  await screen.findByText("Saved ordinary intent");
  expect(mock.mock.calls.filter(([,init])=>init?.method==="POST")).toHaveLength(1);
 });
 it("an ordinary same-page offset change discards only the cancelled query, not the new list authority",async()=>{
  let cancelFirst=0;
  fixture("operator",{[`GET ${BASE}`]:(url,init)=>new Promise((resolve,reject)=>{
   const next=url.searchParams.get("offset")==="25";
   const timer=setTimeout(()=>resolve(Response.json({profileId:PROFILE,manufacturerOrganizationId:MANUFACTURER,operatorOrganizationId:ORG,canWrite:true,items:[note({body:next?"Current second page":"First page"})],total:26,offset:next?25:0,limit:25})),next?10:1000);
   const aborted=()=>{clearTimeout(timer);if(!next)cancelFirst++;reject(new DOMException("The operation was aborted","AbortError"));};
   if(init?.signal?.aborted)aborted();else init?.signal?.addEventListener("abort",aborted,{once:true});
  })});
  const {router}=renderRoute(URL,{locale:"en"});
  await screen.findByText(en.operatorNotes.privateHint);
  await act(()=>router.navigate(URL+"?offset=25"));
  await waitFor(()=>expect(cancelFirst).toBeGreaterThan(0));
  await waitFor(()=>expect(document.body.textContent).toContain("Current second page"));
 });
 it("StrictMode without transport cancellation still preserves the mounted editor lifetime",async()=>{
  fixture(); const {user}=strictRoute();
  await screen.findByText("Colleague private note");
  await user.click(screen.getByRole("button",{name:en.operatorNotes.createTitle}));
  await screen.findByRole("dialog");
 });

});
