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
    // A-23 (ADM-12): localized field names and values, never the raw JSON of the event.
    await waitFor(() => expect(sheet.querySelectorAll("[data-audit-side]")).toHaveLength(2));
    expect(sheet.querySelector('[data-audit-side="before"]')!.textContent).toContain("State: Active");
    expect(sheet.querySelector('[data-audit-side="after"]')!.textContent).toContain("State: Blocked");
    expect(sheet.querySelector("pre")).toBeNull();
    expect(sheet.textContent).not.toContain('"state"');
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
      // P2-17: the active condition is shown once, in its filter, with one common reset — no chip row repeating them.
      expect(document.querySelectorAll('[data-fa="remove-filter"]')).toHaveLength(0);
      expect(document.querySelector('[data-fa="filter"][data-fv="adminAudit-kind"]')?.textContent).toContain("Подписки Операторов");
      expect(document.querySelectorAll('[data-fa="reset-filters"]:not([disabled])')).toHaveLength(1);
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

  it("P1-09: over the CSV limit the export is disabled before any request and the hint gives the volume and how to narrow it", async () => {
    const api = stubApi({ ...routes, ["GET " + base]: { body: { ...page, total: 48213, summary: { ...page.summary, entries: 48213 } } } });
    renderRoute("/admin/audit", { locale: "en" });
    await screen.findByRole("table");
    const button = screen.getByRole("button", { name: "Export CSV" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    const hint = document.getElementById(button.getAttribute("aria-describedby")!)!;
    expect(hint.textContent).toBe("Events in this selection: 48,213. One CSV file holds up to 10,000. Narrow the period or filters to export.");
    expect(api.mock.calls.some(([url]) => String(url).includes("/export"))).toBe(false);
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

  it("A-23, A-19: a creation names its stored fields and explains the missing «До»; an older event without values or IP says so", async () => {
    const created = { ...entry, action: "organization.created", object: { type: "organization", id: lpsId(5), name: "Demo Org" }, ip: null };
    stubApi({
      ...routes,
      ["GET " + base]: { body: { ...page, items: [created] } },
      ["GET " + base + "/" + id]: { body: { ...created, changes: [], before: null, after: { type: "observer", isMajorOperator: false } } },
    });
    const { user } = renderRoute("/admin/audit", { locale: "ru" });
    const table = await screen.findByRole("table");
    await user.click(within(table).getAllByRole("button")[0]!);
    const sheet = await screen.findByRole("dialog");
    await waitFor(() => expect(sheet.querySelector('[data-audit-side="after"]')).toBeTruthy());
    expect(sheet.querySelector('[data-audit-side="after"]')!.textContent).toContain("Тип организации: Наблюдатель");
    expect(sheet.querySelector('[data-audit-side="after"]')!.textContent).toContain("Основной Оператор: Нет");
    expect(sheet.querySelector('[data-audit-side="before"]')!.textContent).toContain("До создания записи не было.");
    expect(sheet.textContent).not.toContain("isMajorOperator");
    expect(sheet.textContent).toContain("Не записан");
  });

  it("A-23: an event that stored no values says so instead of two empty blocks", async () => {
    stubApi({ ...routes, ["GET " + base + "/" + id]: { body: { ...entry, action: "news.updated", changes: [], before: null, after: null } } });
    const { user } = renderRoute("/admin/audit", { locale: "en" });
    const table = await screen.findByRole("table");
    await user.click(within(table).getAllByRole("button")[0]!);
    const sheet = await screen.findByRole("dialog");
    await waitFor(() => expect(sheet.querySelector("[data-audit-sides-missing]")).toBeTruthy());
    expect(sheet.querySelector("[data-audit-sides-missing]")!.textContent).toBe("Values before and after were not recorded for this event.");
  });
});
