import { useEffect } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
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

describe("Astra LPS recovery request generation",()=>{
  it.each(shapes)("$path late Retry MeA cannot overwrite an already observed MeB",async shape=>{
    let failMe=false,hold=false,release!:(value:Response)=>void,current=lpsMe("expert");
    stubLps("expert",{
      "GET /api/auth/me":()=>failMe?refusal(503):hold?new Promise(resolve=>{release=resolve;}):response(current),
      [`GET /api/v1/lps/${shape.api}`]:()=>response(shape.body(current.user.organizationId===lpsMe("expert").user.organizationId?"Astra original org A":"Astra current org B")),
      [`GET /api/v1/lps/${shape.api}/${shape.id}`]:{body:shape.record},
    });
    const {user}=renderRoute(shape.path,{routes,locale:"en"});
    if (shape.path === "/lps/companies") await user.click(await screen.findByRole("button", {name:/^Actions for /}));
    await user.click(await screen.findByRole(shape.path === "/lps/companies" ? "menuitem" : "button",{name:en.lps.edit}));
    await user.type(screen.getByRole("textbox",{name:shape.label})," old private draft");
    failMe=true;await act(()=>client.invalidateQueries({queryKey:meKey}));
    await waitFor(()=>expect(screen.queryByRole("textbox",{name:shape.label})).toBeNull());
    failMe=false;hold=true;
    await user.click(within(screen.getByRole("dialog")).getByRole("button",{name:en.lps.retry}));
    await waitFor(()=>expect(release).toBeTypeOf("function"));
    current={...lpsMe("expert"),user:{...lpsMe("expert").user,organizationId:"00000000-0000-4000-8000-000000009999"}};
    await act(()=>{client.setQueryData(meKey,current);});
    await screen.findAllByText("Astra current org B");hold=false;
    await act(async()=>{release(response(lpsMe("expert")));});
    expect(client.getQueryData<typeof current>(meKey)?.user.organizationId).toBe(current.user.organizationId);
    expect(screen.queryByRole("textbox",{name:shape.label})).toBeNull();
  });
});
