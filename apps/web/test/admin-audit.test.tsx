// ADM-06 / AUD-03 (delta v1.4): the administrator's journal in the design of js/roles/admin.js.
import { CATALOG_DOWNLOAD_CONTEXT_HEADER, catalogDownloadContext } from "@imbc/contracts";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { stubApi } from "./support/api";
import { lpsId, lpsMe } from "./support/lps";
import { mockSmallScreen } from "./support/media";
import { renderRoute } from "./support/render";

const base = "/api/v1/audit/director/events",
  id = lpsId(60);
const actor = lpsMe("administrator");
const entry = {
  id,
  at: "2026-11-29T23:38:00Z",
  action: "account.blocked",
  category: "administration",
  kind: "users",
  result: "success",
  ip: "203.0.113.65",
  actor: { userId: lpsId(2), organizationId: lpsId(3), name: "Demo Admin", organizationName: "IMBC", role: "administrator", identitySource: "event" },
  object: { type: "account", id: lpsId(4), name: "Demo User" },
};
const page = { total: 1, limit: 20, offset: 0, items: [entry], summary: { entries: 1, success: 1, denied: 0, failed: 0, users: 1, organizations: 1 }, facets: { roles: [], actions: [], categories: [], results: [] } };
const routes = {
  "GET /api/auth/me": { body: actor },
  ["GET " + base]: { body: page },
  ["GET " + base + "/" + id]: { body: { ...entry, changes: [], before: { state: "active" }, after: { state: "blocked" } } },
};

describe("Administrator audit log (ADM-06, AUD-03)", () => {
  it("shows the design columns with role badge, object name and IP; the detail shows before and after", async () => {
    const api = stubApi(routes),
      { user } = renderRoute("/admin/audit", { locale: "en" });
    const table = await screen.findByRole("table");
    for (const header of ["Date and time", "User and role", "Event", "Object", "IP"])
      expect(within(table).getByText(header)).toBeTruthy();
    expect(within(table).getByText("Demo Admin")).toBeTruthy();
    expect(within(table).getByText("Administrator")).toBeTruthy();
    expect(within(table).getByText("Demo User")).toBeTruthy();
    expect(within(table).getByText("203.0.113.65")).toBeTruthy();
    expect(document.querySelector("[data-audit-kpi]")).toBeNull();
    await user.click(within(table).getByRole("button", { name: "User blocked" }));
    const sheet = await screen.findByRole("dialog", { name: "Event details" });
    await waitFor(() => expect(sheet.querySelectorAll("pre.admin-diff")).toHaveLength(2));
    expect(sheet.querySelectorAll("pre.admin-diff")[0]!.textContent).toContain('"active"');
    expect(sheet.querySelectorAll("pre.admin-diff")[1]!.textContent).toContain('"blocked"');
    expect(
      api.mock.calls
        .filter(([url]) => String(url).startsWith(base))
        .every(([, init]) => new Headers(init?.headers).get(CATALOG_DOWNLOAD_CONTEXT_HEADER) === catalogDownloadContext(actor.user)),
    ).toBe(true);
  });

  it("the event type filter sends the design categories; CSV keeps the filter and drops pagination", async () => {
    const api = stubApi({
      ...routes,
      ["GET " + base + "/export"]: () => new Response("a\r\n", { headers: { "content-type": "text/csv;charset=utf-8" } }),
    });
    const make = vi.fn(() => "blob:fixture");
    Object.defineProperties(URL, { createObjectURL: { configurable: true, value: make }, revokeObjectURL: { configurable: true, value: vi.fn() } });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    try {
      const { user } = renderRoute("/admin/audit?kinds=subscriptions&roles=operator", { locale: "ru" });
      await screen.findByRole("table");
      const list = api.mock.calls.find(([url]) => String(url).startsWith(base + "?"))!;
      const query = new URL(String(list[0]), "http://localhost").searchParams;
      expect(query.getAll("kinds")).toEqual(["subscriptions"]);
      expect(query.getAll("roles")).toEqual(["operator"]);
      // The chip names the design category.
      expect([...document.querySelectorAll('[data-fa="remove-filter"]')].map((chip) => chip.textContent)).toEqual(["Оператор", "Подписки Операторов"]);
      await user.click(screen.getByRole("button", { name: "Выгрузить CSV" }));
      await waitFor(() => expect(make).toHaveBeenCalledOnce());
      const csv = new URL(String(api.mock.calls.find(([url]) => String(url).startsWith(base + "/export?"))![0]), "http://localhost").searchParams;
      expect(csv.getAll("kinds")).toEqual(["subscriptions"]);
      expect(csv.has("limit") || csv.has("offset")).toBe(false);
    } finally {
      click.mockRestore();
      Reflect.deleteProperty(URL, "createObjectURL");
      Reflect.deleteProperty(URL, "revokeObjectURL");
    }
  });

  it("an overview link ?event= opens the event card; on a phone the rows are cards without export", async () => {
    mockSmallScreen(true);
    const api = stubApi(routes);
    renderRoute("/admin/audit?event=" + id, { locale: "kk" });
    await screen.findByRole("dialog");
    await waitFor(() => expect(api.mock.calls.some(([url]) => String(url).startsWith(base + "/" + id))).toBe(true));
    expect(api.mock.calls.find(([url]) => String(url).startsWith(base + "?"))![0]).not.toContain("event=");
    await waitFor(() => expect(document.querySelector("[data-card-key]")).toBeTruthy());
    expect(screen.queryByRole("button", { name: "CSV жүктеп алу" })).toBeNull();
  });
});
