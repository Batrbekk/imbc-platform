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

describe("Astra direct LPS recovery",()=>{
  it.each([401,403,404])("outside-company project PUT%s hides the private editor and parent table",async status=>{
    stubLps("expert",{[`PUT /api/v1/lps/entries/${LPS_ENTRY.id}`]:()=>refusal(status)});
    const {user}=renderRoute("/lps",{routes,locale:"en"});
    await user.click(await screen.findByRole("button",{name:en.lps.edit}));
    await user.click(screen.getByRole("radio",{name:en.lpsProjects.form.outside}));
    const dialog=await screen.findByRole("dialog");
    await user.type(within(dialog).getByRole("textbox",{name:en.lpsProjects.form.companyName}),"Astra nested private company");
    await user.click(within(dialog).getByRole("button",{name:en.lps.save}));
    await waitFor(()=>expect(screen.queryByRole("textbox")).toBeNull());
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByText(LPS_ENTRY.scopeDescription)).toBeNull();
    expect(screen.queryAllByRole("button",{name:en.lps.save})).toHaveLength(0);
  });
  it("a dictionary refusal cannot be cleared by a successful unrelated LPS list read",async()=>{
    let denied=false;
    stubLps("expert",{"GET /api/v1/dictionaries/country/choices":()=>denied?refusal(403):response({total:0,page:1,pageSize:100,items:[]})});
    const {user}=renderRoute("/lps/companies",{routes,locale:"en"});
    await user.click(await screen.findByRole("button", {name:/^Actions for /}));
    await user.click(await screen.findByRole("menuitem",{name:en.lps.edit}));
    await screen.findByRole("textbox",{name:en.lps.companyNameRequired});
    denied=true;await act(()=>client.refetchQueries({predicate:q=>q.queryKey.includes("reference")}));
    await waitFor(()=>expect(screen.queryByRole("textbox")).toBeNull());
    await act(()=>client.refetchQueries({predicate:q=>q.queryKey.includes("companies-page"),type:"all"}));
    expect(screen.queryByRole("textbox")).toBeNull();expect(screen.queryByRole("table")).toBeNull();
  });
  it.each(shapes)("$path first explicit Retry after Me503 proves fresh Me plus scoped reads and restores draft", async shape=>{
    let failMe=false, scopeReads=0;
    stubLps("expert",{
      "GET /api/auth/me":()=>failMe?response({code:"busy"},503):response(lpsMe("expert")),
      [`GET /api/v1/lps/${shape.api}`]:()=>{scopeReads++;return response(shape.body("Current allowed row"));},
      [`GET /api/v1/lps/${shape.api}/${shape.id}`]:{body:shape.record},
    });
    const {user}=renderRoute(shape.path,{routes,locale:"en"});
    if (shape.path === "/lps/companies") await user.click(await screen.findByRole("button", {name:/^Actions for /}));
    await user.click(await screen.findByRole(shape.path === "/lps/companies" ? "menuitem" : "button",{name:en.lps.edit}));
    const field=screen.getByRole("textbox",{name:shape.label});
    await user.clear(field);await user.type(field,"Astra retained dirty draft");
    failMe=true;await act(()=>client.invalidateQueries({queryKey:meKey}));
    await waitFor(()=>expect(screen.queryByRole("textbox",{name:shape.label})).toBeNull());
    const before=scopeReads;failMe=false;
    await user.click(within(screen.getByRole("dialog")).getByRole("button",{name:en.lps.retry}));
    await waitFor(()=>expect(client.getQueryState(meKey)?.status).toBe("success"));
    expect(scopeReads).toBeGreaterThan(before);
    expect(await screen.findByRole("textbox",{name:shape.label})).toHaveProperty("value","Astra retained dirty draft");
  });
});
