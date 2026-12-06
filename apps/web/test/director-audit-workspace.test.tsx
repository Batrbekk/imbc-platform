// AUD-01/03/04, GEN-08: verify UI list, immutable detail, and same-filter CSV as independent operations.
import { CATALOG_DOWNLOAD_CONTEXT_HEADER, catalogDownloadContext } from "@imbc/contracts";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { renderRoute } from "./support/render";
import { stubApi } from "./support/api";
import { lpsId, lpsMe } from "./support/lps";
import { mockSmallScreen } from "./support/media";
import { parseCsv } from "../src/features/director-audit/csv";
import enMessages from "../messages/en.json";
import ruMessages from "../messages/ru.json";
import kkMessages from "../messages/kk.json";
const base = "/api/v1/audit/director/events",
  id = lpsId(50);
const actor = lpsMe("director"),
  entry = {
    id,
    at: "2026-10-31T20:45:00Z",
    action: "lps.edit",
    category: "localization",
    result: "success",
    actor: {
      userId: lpsId(2),
      organizationId: lpsId(3),
      name: null,
      organizationName: null,
      role: null,
      identitySource: "identifiers",
    },
    object: { type: "lps_entry", id: lpsId(4) },
  };
const summary = { entries: 125, success: 100, denied: 5, failed: 2, users: 17, organizations: 10 };
const response = {
  total: 125,
  limit: 20,
  offset: 0,
  items: [entry],
  summary,
  facets: {
    roles: ["director"],
    actions: ["lps.edit"],
    categories: ["localization"],
    results: ["success", "denied", "failed"],
  },
};
const routes = {
  "GET /api/auth/me": { body: actor },
  ["GET " + base]: { body: response },
  ["GET " + base + "/" + id]: {
    body: { ...entry, ip: "192.0.2.7", changes: [{ field: "status", before: "pending", after: "completed" }] },
  },
};
describe("Scoped director audit", () => {
  // P1-08 (owner's decision 05.12.2026): the director's event card shows the IP; still no raw JSON or session fields.
  it("shows server counts, the recorded identity and the approved detail with its IP, no raw JSON or session fields", async () => {
    const api = stubApi(routes),
      { user } = renderRoute("/admin/audit", { locale: "en" });
    await waitFor(() =>
      expect(document.querySelector('[data-audit-kpi="entries"] .kpi-value')?.textContent).toBe("125"),
    );
    expect(document.querySelector('[data-audit-kpi="users"] .kpi-value')?.textContent).toBe("17");
    expect(api.mock.calls.some(([url]) => String(url).startsWith(base + "/" + id))).toBe(false);
    await user.click(document.querySelector('[data-fa="director-audit-detail"]')!);
    const sheet = await screen.findByRole("dialog");
    expect(await within(sheet).findByText(entry.actor.userId)).toBeTruthy();
    expect(within(sheet).getByText("IP Address")).toBeTruthy();
    expect(within(sheet).getByText("192.0.2.7")).toBeTruthy();
    expect(within(sheet).queryByText(/Session/i)).toBeNull();
    expect(sheet.querySelector("pre")).toBeNull();
    expect(sheet.textContent).toContain("Completed");
    expect(
      api.mock.calls
        .filter(([url]) => String(url).startsWith(base))
        .every(
          ([, init]) =>
            new Headers(init?.headers).get(CATALOG_DOWNLOAD_CONTEXT_HEADER) === catalogDownloadContext(actor.user),
        ),
    ).toBe(true);
  });
  it("forwards the same period and result to CSV, dropping pagination and preserving account proof", async () => {
    const csv = "time,action\r\n2026-10-31,lps.edit\r\n";
    const api = stubApi({
      ...routes,
      ["GET " + base + "/export"]: () =>
        new Response(csv, {
          headers: {
            "content-type": "text/csv;charset=utf-8",
            "content-disposition": 'attachment; filename="audit.csv"',
          },
        }),
    });
    const make = vi.fn(() => "blob:fixture"),
      revoke = vi.fn();
    Object.defineProperties(URL, {
      createObjectURL: { configurable: true, value: make },
      revokeObjectURL: { configurable: true, value: revoke },
    });
    const link = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    try {
      const { user } = renderRoute("/admin/audit?results=success&from=2026-10-01&to=2026-11-01&offset=20&limit=20", {
        locale: "en",
      });
      await waitFor(() => expect(document.querySelector('[data-audit-kpi="entries"]')).toBeTruthy());
      await user.click(screen.getByRole("button", { name: /export/i }));
      await waitFor(() => expect(make).toHaveBeenCalledTimes(1));
      const call = api.mock.calls.find(([url]) => String(url).startsWith(base + "/export?"))!;
      const query = new URL(String(call[0]), "http://localhost").searchParams;
      expect(query.getAll("results")).toEqual(["success"]);
      expect(query.get("from")).toBe("2026-10-01");
      expect(query.get("to")).toBe("2026-11-01");
      expect(query.has("offset") || query.has("limit")).toBe(false);
      expect(new Headers(call[1]?.headers).get(CATALOG_DOWNLOAD_CONTEXT_HEADER)).toBe(
        catalogDownloadContext(actor.user),
      );
      expect(link).toHaveBeenCalledOnce();
    } finally {
      link.mockRestore();
      Reflect.deleteProperty(URL, "createObjectURL");
      Reflect.deleteProperty(URL, "revokeObjectURL");
    }
  });
  it.each(["ru", "kk", "en"] as const)("LANG-01/02: CSV headers and event labels are saved in the interface language (%s); names and IDs stay as recorded", async (locale) => {
    const messages = { en: enMessages, ru: ruMessages, kk: kkMessages }[locale].directorAudit;
    const server =
      "\uFEFF" +
      ["event_id","occurred_at","action","category","result","user_id","user_name","actor_role","organization_id","organization_name","identity_source","object_type","object_id","object_name"]
        .map((c) => '"' + c + '"').join(",") + "\r\n" +
      ['"' + id + '"', '"2026-10-31T20:45:00.000Z"', '"account.blocked"', '"administration"', '"denied"', '"' + lpsId(2) + '"',
        '"Synthetic, ""quoted"" user"', '"administrator"', '"' + lpsId(3) + '"', '"\'=Synthetic org"', '"event"', '"account"', '"' + lpsId(5) + '"',
        '"Synthetic\r\nmultiline object"'].join(",") + "\r\n";
    stubApi({
      ...routes,
      ["GET " + base + "/export"]: () => new Response(server, { headers: { "content-type": "text/csv;charset=utf-8" } }),
    });
    let saved: Blob | undefined;
    Object.defineProperties(URL, {
      createObjectURL: { configurable: true, value: (blob: Blob) => { saved = blob; return "blob:fixture"; } },
      revokeObjectURL: { configurable: true, value: () => {} },
    });
    const link = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    try {
      const { user } = renderRoute("/admin/audit", { locale });
      await waitFor(() => expect(document.querySelector('[data-audit-kpi="entries"]')).toBeTruthy());
      await user.click(screen.getByRole("button", { name: messages.export }));
      await waitFor(() => expect(saved).toBeDefined());
      const bytes = new Uint8Array(await saved!.arrayBuffer());
      expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
      const rows = parseCsv(new TextDecoder().decode(bytes));
      expect(rows[0]).toEqual([
        messages.csv.column.event_id, messages.csv.column.occurred_at, messages.csv.column.action, messages.csv.column.category,
        messages.csv.column.result, messages.csv.column.user_id, messages.csv.column.user_name, messages.csv.column.actor_role,
        messages.csv.column.organization_id, messages.csv.column.organization_name, messages.csv.column.identity_source,
        messages.csv.column.object_type, messages.csv.column.object_id, messages.csv.column.object_name,
      ]);
      const roles = { en: enMessages, ru: ruMessages, kk: kkMessages }[locale].roles;
      expect(rows[1]).toEqual([
        id, "2026-10-31T20:45:00.000Z", messages.actionCode.account_blocked, messages.category.administration, messages.result.denied,
        lpsId(2), 'Synthetic, "quoted" user', roles.administrator, lpsId(3), "'=Synthetic org", messages.csv.source.event,
        messages.type.account, lpsId(5), "Synthetic\r\nmultiline object",
      ]);
      expect(rows).toHaveLength(2);
    } finally {
      link.mockRestore();
      Reflect.deleteProperty(URL, "createObjectURL");
      Reflect.deleteProperty(URL, "revokeObjectURL");
    }
  });
  it("shows the object's name to the director (AUD-03) in the row and the event detail", async () => {
    const named = { ...entry, object: { type: "account", id: lpsId(5), name: "Synthetic account holder" } };
    stubApi({
      ...routes,
      ["GET " + base]: { body: { ...response, items: [named] } },
      ["GET " + base + "/" + id]: { body: { ...named, changes: [] } },
    });
    const { user } = renderRoute("/admin/audit", { locale: "en" });
    const row = await screen.findByText("Synthetic account holder");
    expect(row.nextElementSibling?.textContent).toBe(enMessages.directorAudit.type.account + ", " + lpsId(5));
    await user.click(document.querySelector('[data-fa="director-audit-detail"]')!);
    const sheet = await screen.findByRole("dialog");
    expect(await within(sheet).findByText("Synthetic account holder")).toBeTruthy();
  });
  it("mobile detail uses the same permitted event and a refused event cannot leave prior content visible", async () => {
    mockSmallScreen(true);
    const api = stubApi({ ...routes, ["GET " + base + "/" + id]: { status: 404, body: { code: "not_found" } } });
    const { user } = renderRoute("/admin/audit", { locale: "ru" });
    await waitFor(() => expect(document.querySelector("[data-card-key]")).toBeTruthy());
    await user.click(document.querySelector("[data-card-key]")!);
    await waitFor(() => expect(api.mock.calls.some(([url]) => String(url).startsWith(base + "/" + id))).toBe(true));
    await waitFor(() => expect(document.querySelector("[data-audit-metadata]")).toBeNull());
  });
  it("an old director bookmark never requests the unscoped legacy event collection", async () => {
    const api = stubApi(routes);
    renderRoute("/admin/audit?archive=1&results=success", { locale: "en" });
    await waitFor(() => expect(document.querySelector('[data-audit-kpi="entries"]')).toBeTruthy());
    expect(api.mock.calls.some(([u]) => /^\/api\/v1\/audit(?:\?|$)/.test(String(u)))).toBe(false);
    expect(api.mock.calls.some(([u]) => String(u).startsWith(base + "?results=success"))).toBe(true);
    expect(document.querySelector('a[href*="archive=1"]')).toBeNull();
  });
  it("filters by the recorded person in the detail, preserving the active selection", async () => {
    const api = stubApi(routes);
    const { user, router } = renderRoute("/admin/audit?results=success&offset=20", { locale: "en" });
    await waitFor(() => expect(document.querySelector('[data-fa="director-audit-detail"]')).toBeTruthy());
    await user.click(document.querySelector('[data-fa="director-audit-detail"]')!);
    await user.click(
      await within(await screen.findByRole("dialog")).findByRole("button", { name: "Events by this person" }),
    );
    await waitFor(() => expect(router.state.location.search).toContain("userId=" + entry.actor.userId));
    expect(router.state.location.search).toContain("results=success");
    expect(router.state.location.search).not.toContain("offset");
    expect(
      api.mock.calls.some(
        ([u]) => String(u).startsWith(base + "?") && String(u).includes("userId=" + entry.actor.userId),
      ),
    ).toBe(true);
  });
  it("keeps observer outside both the director endpoint and the legacy audit list", async () => {
    const u = lpsMe("observer");
    u.user.organizationType = "observer";
    const api = stubApi({ "GET /api/auth/me": { body: u } });
    renderRoute("/admin/audit", { locale: "en" });
    await screen.findByRole("heading", { name: "Overview" });
    expect(api.mock.calls.some(([url]) => String(url).includes("/v1/audit"))).toBe(false);
  });
});

describe("Журнал директора по прототипу: подписи событий и объектов, панель фильтров", () => {
  it("переводит коды действий и типов объектов; нет фильтра «Категория»; сортировка со значком", async () => {
    const otp = { ...entry, id: lpsId(51), action: "auth.otp_verified", category: "access", object: { type: "account", id: lpsId(5) } };
    stubApi({
      ...routes,
      ["GET " + base]: { body: { ...response, items: [otp], facets: { ...response.facets, actions: ["auth.otp_verified"] } } },
    });
    renderRoute("/admin/audit", { locale: "en" });
    expect(await screen.findByText("Sign-in code verified")).toBeTruthy();
    expect(screen.getByText("Account")).toBeTruthy();
    expect(screen.queryByText(/Recorded action|auth\.otp_verified/)).toBeNull();
    expect(document.getElementById("director-audit-categories")).toBeNull();
    const sort = document.getElementById("director-audit-sort")!;
    expect(sort.querySelector("svg.sort-glyph")?.getAttribute("data-direction")).toBe("desc");
    expect(sort.textContent).toBe("Newest First");
  });
});

describe("P1-08: subscription operation in the director's card", () => {
  it("shows the applicable «До» and «После» of a deletion: the previous state, nothing after", async () => {
    const deleted = { ...entry, action: "export_subscription.deleted", category: "exports", object: { type: "export_subscription", id: lpsId(5) } };
    stubApi({
      "GET /api/auth/me": { body: actor },
      ["GET " + base]: { body: { ...response, items: [deleted], facets: { ...response.facets, actions: [deleted.action], categories: ["exports"] } } },
      ["GET " + base + "/" + id]: {
        body: { ...deleted, ip: "192.0.2.8", changes: [], before: { state: "paused", format: "xlsx", period: "weekly" }, after: null },
      },
    });
    const { user } = renderRoute("/admin/audit", { locale: "en" });
    await waitFor(() => expect(document.querySelector('[data-fa="director-audit-detail"]')).toBeTruthy());
    await user.click(document.querySelector('[data-fa="director-audit-detail"]')!);
    const sheet = await screen.findByRole("dialog");
    const before = await within(sheet).findByText((_, el) => el?.getAttribute("data-audit-side") === "before");
    expect(before.textContent).toContain("Weekly");
    expect(before.textContent).toContain("Paused");
    // A-23: an empty side says why instead of a bare «—».
    expect(sheet.querySelector('[data-audit-side="after"]')?.textContent).toContain("No values were recorded after this event.");
    expect(within(sheet).getByText("192.0.2.8")).toBeTruthy();
  });
});

describe("Pack 1, item 9: one choice per event meaning in «Event type»", () => {
  it("lists «Access Denied» once and selecting it filters by every code behind the label", async () => {
    const api = stubApi({
      ...routes,
      ["GET " + base]: {
        body: { ...response, facets: { ...response.facets, actions: ["auth.gate_denied", "access.denied", "lps.edit"] } },
      },
    });
    const { user } = renderRoute("/admin/audit", { locale: "en" });
    const trigger = '[data-fa=filter][data-fv="director-audit-actions"]';
    await waitFor(() => expect(document.querySelector(trigger)).toBeTruthy());
    await user.click(document.querySelector<HTMLElement>(trigger)!);
    const pop = document.querySelector("#final-popover > [data-final-pop]") as HTMLElement;
    await waitFor(() => expect(within(pop).queryAllByRole("checkbox").length).toBeGreaterThan(0));
    const labels = within(pop).getAllByRole("checkbox").map((box) => box.closest("label")?.textContent);
    expect(labels.filter((label) => label === "Access Denied")).toHaveLength(1);
    expect(labels).toHaveLength(2);
    await user.click(within(pop).getByRole("checkbox", { name: "Access Denied" }));
    await waitFor(() =>
      expect(
        api.mock.calls.some(([url]) => {
          const u = decodeURIComponent(String(url));
          return u.startsWith(base + "?") && u.includes("auth.gate_denied") && u.includes("access.denied");
        }),
      ).toBe(true),
    );
  });
});

describe("B-29: the category from the address is a removable chip", () => {
  it("shows «Category: Inquiries» from the URL and its cross removes only that condition", async () => {
    const api = stubApi(routes);
    const { user } = renderRoute("/admin/audit?categories=inquiries&results=denied", { locale: "en" });
    const chip = await screen.findByRole("button", { name: "Remove the condition «Inquiries»" });
    expect(chip.textContent).toContain("Category: Inquiries");
    await user.click(chip);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Remove the condition «Inquiries»" })).toBeNull());
    const last = new URL(String(api.mock.calls.filter(([url]) => String(url).startsWith(base + "?") || String(url) === base).at(-1)![0]), location.origin);
    expect(last.searchParams.getAll("categories")).toEqual([]);
    expect(last.searchParams.getAll("results")).toEqual(["denied"]);
  });
});

describe("B-14 (ADM-13): forecast and organisation events have readable names", () => {
  it("names forecast preparation, its approval object and an organisation edit instead of the stored code", async () => {
    const items = [
      { ...entry, id: lpsId(61), action: "forecast.staged", category: "forecast", object: { type: "forecast_version", id: lpsId(6) } },
      { ...entry, id: lpsId(62), action: "forecast.preparation.approved", category: "forecast", object: { type: "forecast_preparation_approval", id: lpsId(7) } },
      { ...entry, id: lpsId(63), action: "organization.updated", category: "administration", object: { type: "organization", id: lpsId(8) } },
    ];
    stubApi({ ...routes, ["GET " + base]: { body: { ...response, total: 3, items, facets: { ...response.facets, actions: items.map((i) => i.action) } } } });
    renderRoute("/admin/audit", { locale: "ru" });
    expect(await screen.findByText(ruMessages.directorAudit.actionCode.forecast_staged)).toBeTruthy();
    expect(screen.getByText(ruMessages.directorAudit.actionCode.forecast_preparation_approved)).toBeTruthy();
    expect(screen.getByText(ruMessages.directorAudit.actionCode.organization_updated)).toBeTruthy();
    expect(screen.getByText(ruMessages.directorAudit.type.forecast_preparation_approval)).toBeTruthy();
    expect(screen.queryByText(/Записанное действие|Тип объекта:/)).toBeNull();
  });
});
