import { useEffect } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AppShell } from "@/components/app/app-shell";
import { LpsPage } from "@/routes/app/lps";
import { LpsCompaniesPage } from "@/routes/app/lps-companies";
import { meKey, type Me } from "@/lib/session";
import en from "../messages/en.json";
import { lpsId, lpsList, lpsMe, LPS_COMPANY, LPS_ENTRY, stubLps } from "./support/lps";
import { problem } from "./support/api";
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

describe("LPS real shell authority and recovery", () => {
  it.each(shapes.flatMap(shape => [401, 404].map(status => ({ ...shape, status }))))("$path write$status hides table and private draft after a fresh Me success", async shape => {
    const calls = stubLps("expert", { [`PUT /api/v1/lps/${shape.api}/${shape.id}`]: () => refusal(shape.status) });
    const { user } = renderRoute(shape.path, { routes, locale: "en" });
    if (shape.path === "/lps/companies") await user.click(await screen.findByRole("button", {name:/^Actions for /}));
    await user.click(await screen.findByRole(shape.path === "/lps/companies" ? "menuitem" : "button", { name: en.lps.edit }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: en.lps.save }));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: shape.label })).toBeNull());
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByText(shape.marker)).toBeNull();
    await act(async () => { await client.fetchQuery<Me>({ queryKey: meKey, staleTime: 0 }); });
    expect(screen.queryByRole("textbox", { name: shape.label })).toBeNull();
    expect(within(screen.getByRole("dialog")).queryByRole("button", { name: en.lps.save })).toBeNull();
    expect(calls.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(1);
  });

  it.each(shapes)("$path delete403 hides the retained name and all further actions", async shape => {
    stubLps("expert", { [`DELETE /api/v1/lps/${shape.api}/${shape.id}`]: problem(403, "forbidden") });
    const { user } = renderRoute(shape.path, { routes, locale: "en" });
    if (shape.path === "/lps/companies") await user.click(await screen.findByRole("button", {name:/^Actions for /}));
    await user.click(await screen.findByRole(shape.path === "/lps/companies" ? "menuitem" : "button", { name: en.lps.delete }));
    // The delete confirmation is the prototype's alert panel.
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: en.lps.delete }));
    await within(screen.getByRole("alertdialog")).findByText(en.lps.errors.forbidden);
    expect(screen.queryByText(shape.marker)).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    expect(within(screen.getByRole("alertdialog")).queryByRole("button", { name: en.lps.delete })).toBeNull();
  });

  it.each(shapes)("$path keeps a hidden dirty draft through Me503 and restores only after a successful scoped read", async shape => {
    let meBusy = false, readBusy = false, failedReads = 0;
    stubLps("expert", {
      "GET /api/auth/me": () => meBusy ? response({ code: "busy" }, 503) : response(lpsMe("expert")),
      [`GET /api/v1/lps/${shape.api}`]: () => {
        if (readBusy) { failedReads++; return response({ code: "busy" }, 503); }
        return response(shape.body("Fresh accepted record"));
      },
      [`GET /api/v1/lps/${shape.api}/${shape.id}`]: { body: shape.record },
    });
    const { user } = renderRoute(shape.path, { routes, locale: "en" });
    if (shape.path === "/lps/companies") await user.click(await screen.findByRole("button", {name:/^Actions for /}));
    await user.click(await screen.findByRole(shape.path === "/lps/companies" ? "menuitem" : "button", { name: en.lps.edit }));
    const field = screen.getByRole("textbox", { name: shape.label });
    await user.clear(field); await user.type(field, "Unsaved private draft");
    meBusy = true;
    await act(async () => { await client.invalidateQueries({ queryKey: meKey }); });
    await waitFor(() => expect(screen.queryByRole("textbox", { name: shape.label })).toBeNull());
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByText("Unsaved private draft")).toBeNull();
    meBusy = false;
    await act(async () => { await client.fetchQuery<Me>({ queryKey: meKey, staleTime: 0 }); });
    expect(screen.queryByRole("textbox", { name: shape.label })).toBeNull();
    readBusy = true;
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: en.lps.retry }));
    await waitFor(() => expect(failedReads).toBe(1));
    expect(screen.queryByRole("textbox", { name: shape.label })).toBeNull();
    readBusy = false;
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: en.lps.retry }));
    expect(await screen.findByRole("textbox", { name: shape.label })).toHaveProperty("value", "Unsaved private draft");
  });

  it.each(shapes)("$path never applies a pending old-organisation write to the new staff organisation", async shape => {
    let complete!: (value: Response) => void;
    let currentMarker = shape.marker;
    const calls = stubLps("expert", {
      [`GET /api/v1/lps/${shape.api}`]: () => response(shape.body(currentMarker)),
      [`PUT /api/v1/lps/${shape.api}/${shape.id}`]: () => new Promise(resolve => { complete = resolve; }),
    });
    const { user } = renderRoute(shape.path, { routes, locale: "en" });
    if (shape.path === "/lps/companies") await user.click(await screen.findByRole("button", {name:/^Actions for /}));
    await user.click(await screen.findByRole(shape.path === "/lps/companies" ? "menuitem" : "button", { name: en.lps.edit }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: en.lps.save }));
    currentMarker = "New organisation current record";
    const me = lpsMe("expert");
    await act(async () => { client.setQueryData(meKey, { ...me, user: { ...me.user, organizationId: lpsId(9999) } }); });
    await screen.findAllByText(currentMarker);
    await act(async () => { complete(response(shape.record)); });
    expect(screen.queryByText(en.lps.saved)).toBeNull();
    expect(screen.queryByText(shape.marker)).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(calls.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(1);
  });

  it.each(shapes)("$path refuses a late read after an A-B-A transition even when React batches it", async shape => {
    let delayed = false, reads = 0, complete!: (value: Response) => void;
    stubLps("expert", { [`GET /api/v1/lps/${shape.api}`]: () => {
      reads++;
      return delayed ? new Promise(resolve => { complete = resolve; }) : response(shape.body("Fresh A record"));
    } });
    const { user } = renderRoute(shape.path, { routes, locale: "en" });
    await screen.findByRole("table");
    delayed = true;
    await act(async () => { void client.invalidateQueries({ queryKey: ["lps"] }); });
    await waitFor(() => expect(reads).toBe(2));
    const a = lpsMe("expert"), b = { ...a, user: { ...a.user, organizationId: lpsId(9999) } };
    await act(async () => { client.setQueryData(meKey, b); client.setQueryData(meKey, a); });
    await waitFor(() => expect(screen.queryByRole("table")).toBeNull());
    await act(async () => { complete(response(shape.body("Forbidden late result"))); });
    expect(screen.queryByText("Forbidden late result")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    delayed = false;
    await user.click(screen.getByRole("button", { name: en.lps.retry }));
    await screen.findByRole("table");
    expect(screen.queryByText("Forbidden late result")).toBeNull();
    expect(reads).toBeGreaterThanOrEqual(3);
  });

  it.each(shapes.flatMap(shape => (["mfa", "responsibility"] as const).map(gate => ({ ...shape, gate }))))("$path hides cached facts when fresh $gate gate closes", async shape => {
    stubLps("expert");
    renderRoute(shape.path, { routes, locale: "en" });
    await screen.findByRole("table");
    const me = lpsMe("expert");
    await act(async () => { client.setQueryData(meKey, { ...me, gates: { ...me.gates, [shape.gate]: false } }); });
    await waitFor(() => expect(screen.queryByRole("table")).toBeNull());
    expect(screen.queryByText(shape.marker)).toBeNull();
  });
});
