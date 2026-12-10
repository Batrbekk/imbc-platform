import { catalogPublicPageSchema } from "@imbc/contracts";
import { CATALOG_DOWNLOAD_CONTEXT_HEADER, catalogDownloadContext, type CatalogOverview } from "@imbc/contracts";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { Me } from "@/lib/session";

import en from "../messages/en.json";
import { stubOverviewApi as stubApi } from "./support/region-dictionary";
import { renderRoute } from "./support/render";

vi.mock("@/lib/leave-app", () => ({ leaveApp: vi.fn(), reloadApp: vi.fn() }));

const OPERATOR: Me = {
  user: {
    id: "00000000-0000-4000-8000-000000000011",
    email: "operator@operator.local",
    fullName: null,
    role: "operator",
    organizationId: "00000000-0000-4000-8000-000000000012",
    organizationType: "operator",
    locale: "en",
  },
  gates: { mfa: true, responsibility: true, initialNdaRequired: false },
  homePath: "/dashboard",
  otpDelivery: "email",
};

const OVERVIEW: CatalogOverview = {
  total: 7, byRegion: [{ region: "KZ-ATY", count: 3 }, { region: "KZ-AST", count: 4 }],
  byCommodityGroup: [{ group: "A", count: 3 }], siteSurveyed: 3, unifiedRegister: 2,
  updateStatus: { active: 6, outdated: 0, unresponsive: 1 }, tier: { tier_1: 4, tier_2: 3 },
  generatedAt: "2026-11-11T10:00:00Z",
  tier3Manufacturers: 1,
  production: { products: 4, groups: [{ group: "A", count: 4 }], types: [{ code: "A-01", label: "Sample valves", group: "A", count: 4 }] },
  agar: { year: 2026, total: 3, counts: { under_assessment: 2, recommendations_issued: 1, in_implementation: 0, ceased: 0 } },
};

describe("operator overview OP-01", () => {
  it("uses the confirmed actor and carries the currently selected region from the interactive map to the catalogue", async () => {
    const api = stubApi({
      "GET /api/auth/me": { body: OPERATOR },
      "GET /api/v1/dashboard/overview": { body: OVERVIEW },
      "GET /api/v1/dashboard/overview?region=KZ-ATY&updateStatus=active%2Coutdated&lang=en": { body: { ...OVERVIEW, total: 3, byRegion: [{ region: "KZ-ATY", count: 3 }] } },
    });
    const { user } = renderRoute("/dashboard", { locale: "en" });
    const map = await screen.findByRole("group", { name: en.portal.overview.map });
    const atyrau = within(map).getByRole("button", { name: "Atyrau Region: 3" });
    expect(atyrau.getAttribute("aria-pressed")).toBe("false");
    await user.click(atyrau);
    expect((await screen.findByRole("link", { name: "Show selection (3)" })).getAttribute("href")).toBe("/catalog?region=KZ-ATY&updateStatus=active%2Coutdated");
    await waitFor(() => expect(api.mock.calls.some(([url, request]) =>
      String(url) === "/api/v1/dashboard/overview?region=KZ-ATY&updateStatus=active%2Coutdated&lang=en" &&
      new Headers(request?.headers).get(CATALOG_DOWNLOAD_CONTEXT_HEADER) === catalogDownloadContext(OPERATOR.user),
    )).toBe(true));
    expect(within(screen.getByRole("group", { name: en.portal.overview.map })).getByRole("button", { name: "Astana: 4" }).getAttribute("aria-pressed")).toBe("false");
    // «Tier 3: N» (прототип metrics.tier3): уровень компании Tier 3 или продукция Tier 3 — каталог с обоими признаками (OR).
    expect(screen.getByRole("link", { name: "Tier 3: 1" }).getAttribute("href")).toBe("/catalog?region=KZ-ATY&updateStatus=active%2Coutdated&productTier3=true&tier=tier_3");
  });

  it("computes the share relative to all companies allowed by the inactive toggle", async () => {
    stubApi({
      "GET /api/auth/me": { body: OPERATOR },
      "GET /api/v1/dashboard/overview?lang=en": { body: OVERVIEW },
      "GET /api/v1/dashboard/overview?updateStatus=active%2Coutdated&lang=en": { body: { ...OVERVIEW, total: 6 } },
      "GET /api/v1/dashboard/overview?region=KZ-ATY&updateStatus=active%2Coutdated&lang=en": { body: { ...OVERVIEW, total: 3 } },
      "GET /api/v1/dashboard/overview?region=KZ-ATY&lang=en": { body: { ...OVERVIEW, total: 3 } },
    });
    const { user } = renderRoute("/dashboard", { locale: "en" });
    // P2-09: off by default — the share's denominator is the active companies only (6).
    await waitFor(() => expect(document.querySelector("#kpi-catalogue-share")?.textContent).toBe("100.0%"));
    const map = screen.getByRole("group", { name: en.portal.overview.map });
    await user.click(within(map).getByRole("button", { name: "Atyrau Region: 3" }));
    await screen.findByRole("link", { name: "Show selection (3)" });
    expect(document.querySelector("#kpi-catalogue-share")?.textContent).toBe("50.0%");
    // On — the whole permitted base (7) is the denominator.
    await user.click(screen.getByRole("switch", { name: en.portal.overview.inactive }));
    await waitFor(() => expect(document.querySelector("#kpi-catalogue-share")?.textContent).toBe("42.9%"));
  });

  it("P2-09: the inactive switch is off by default, reflects its value in position, colour and aria-checked, and keeps it across a reload", async () => {
    const api = stubApi({
      "GET /api/auth/me": { body: OPERATOR },
      "GET /api/v1/dashboard/overview?lang=en": { body: OVERVIEW },
      "GET /api/v1/dashboard/overview?updateStatus=active%2Coutdated&lang=en": { body: { ...OVERVIEW, total: 6 } },
    });
    const { user, router } = renderRoute("/dashboard", { locale: "en" });
    const toggle = await screen.findByRole("switch", { name: en.portal.overview.inactive });
    const thumb = () => document.getElementById("toggle-inactive-thumb")!.className;
    const overviews = () => api.mock.calls.map(([url]) => String(url)).filter((url) => url.startsWith("/api/v1/dashboard/overview"));
    // Default (owner's decision 05.12.2026, as the prototype): off — left, grey, no parameter; active companies only.
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(toggle.className).toContain("bg-slate-300");
    expect(thumb()).toContain("translate-x-[3px]");
    expect(router.state.location.search).toBe("");
    await waitFor(() => expect(overviews()).toContain("/api/v1/dashboard/overview?updateStatus=active%2Coutdated&lang=en"));
    expect(screen.getByRole("link", { name: en.portal.overview.catalogue }).getAttribute("href")).toBe("/catalog?updateStatus=active%2Coutdated");
    await user.click(toggle);
    await screen.findByRole("link", { name: "Show selection (7)" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(toggle.className).toContain("bg-primary");
    expect(thumb()).toContain("translate-x-[18px]");
    expect(new URLSearchParams(router.state.location.search).get("updateStatus")).toBe("active,outdated,unresponsive");
    // The catalogue opens with the switch on as well.
    expect(screen.getByRole("link", { name: "Show selection (7)" }).getAttribute("href")).toBe("/catalog?updateStatus=active%2Coutdated%2Cunresponsive");
    cleanup();
    // A reload of the same address starts with the switch on and the whole base; switching off returns to the active ones.
    renderRoute("/dashboard?updateStatus=active%2Coutdated%2Cunresponsive", { locale: "en" });
    const again = await screen.findByRole("switch", { name: en.portal.overview.inactive });
    expect(again.getAttribute("aria-checked")).toBe("true");
    await screen.findByRole("link", { name: "Show selection (7)" });
    await user.click(again);
    await waitFor(() => expect(again.getAttribute("aria-checked")).toBe("false"));
    await screen.findByRole("link", { name: en.portal.overview.catalogue });
  });

  it("does not infer the import state from zero published participants; the catalogue honours explicit unloaded metadata", async () => {
    const counts = { under_assessment: 0, recommendations_issued: 0, in_implementation: 0, ceased: 0 };
    stubApi({
      "GET /api/auth/me": { body: OPERATOR },
      "GET /api/v1/dashboard/overview": { body: { ...OVERVIEW, agar: { year: 2026, total: 0, counts } } },
      "GET /api/v1/catalog/search": { body: { contractVersion: 2, view: "public", items: [], total: 0, page: 1, pageSize: 20, agarRoster: { year: 2025, loaded: false } } },
    });
    const { router } = renderRoute("/dashboard", { locale: "en" });
    const region = await screen.findByRole("region", { name: en.portal.overview.agar.title });
    expect(within(region).getByRole("status").textContent).toContain("No programme participants are published for 2026.");
    expect(region.querySelector("[data-agar-kpi]")).toBeNull();
    await router.navigate("/catalog?agarYear=2025");
    expect(await screen.findByText("The 2025 programme participant list has not been loaded")).toBeTruthy();
  });

  it("OP-01 reads an older API without roster metadata and opts into it on newer APIs", async () => {
    const api=stubApi({
      "GET /api/auth/me": { body: OPERATOR },
      "GET /api/v1/catalog/search": { body: { contractVersion:2,view:"public",items:[],total:0,page:1,pageSize:20 } },
    });
    renderRoute("/catalog?agarYear=2025", { locale: "en" });
    await screen.findByRole("button",{name:/AGAR · 2025/});
    await waitFor(()=>expect(api.mock.calls.some(([url,init])=>String(url).includes("catalog/search")
      && new Headers(init?.headers).get("x-imbc-agar-roster")==="1")).toBe(true));
    expect(await screen.findByText(en.portal.catalogue.emptyTitle)).toBeTruthy();
    expect(screen.queryByText("The 2025 programme participant list has not been loaded.")).toBeNull();
    const oldPage = { contractVersion:2,view:"public",items:[],total:0,page:1,pageSize:20 };
    expect(catalogPublicPageSchema.safeParse({ ...oldPage, unknownField: true }).success).toBe(false);
    expect(catalogPublicPageSchema.safeParse({ ...oldPage, agarRoster:{year:2025,loaded:"false"} }).success).toBe(false);
  });

  it("QA-10: the legend and tooltips allocate exactly 100 whole percent points, including ties", async () => {
    const counts = { recommendations_issued: 3, in_implementation: 5, under_assessment: 7, ceased: 3 };
    stubApi({
      "GET /api/auth/me": { body: OPERATOR },
      "GET /api/v1/dashboard/overview": { body: { ...OVERVIEW, agar: { year: 2026, total: 18, counts } } },
    });
    renderRoute("/dashboard", { locale: "en" });
    const roster = await screen.findByRole("region", { name: en.portal.overview.agar.title });
    const legend = Array.from(roster.querySelectorAll(".agar-breakdown-row > span.tabular-nums"), el => el.textContent);
    expect(legend).toEqual(["17%", "28%", "39%", "16%"]);
    expect(within(roster).getAllByRole("tooltip", { hidden: true }).map(el => el.textContent))
      .toEqual(["3 (17%)", "5 (28%)", "7 (39%)", "3 (16%)"]);
  });

  it("drills into a roster status and shows the year/status crumb with a reset", async () => {
    const api = stubApi({
      "GET /api/auth/me": { body: OPERATOR },
      "GET /api/v1/dashboard/overview": { body: OVERVIEW },
      "GET /api/v1/catalog/search": { body: { items: [], total: 0, page: 1, pageSize: 20 } },
    });
    const { user, router } = renderRoute("/dashboard", { locale: "en" });
    const roster = await screen.findByRole("region", { name: en.portal.overview.agar.title });
    await user.click(within(roster).getByRole("link", { name: en.portal.overview.agar.status.under_assessment }));
    const chip = await screen.findByRole("button", { name: /AGAR · 2026 · Under assessment/ });
    await waitFor(() => expect(api.mock.calls.some(([url]) =>
      String(url) === "/api/v1/catalog/search?agarYear=2026&agarStatus=under_assessment&sort=recommended&pageSize=20",
    )).toBe(true));
    expect(router.state.location.search).toBe("?agarYear=2026&agarStatus=under_assessment");
    // P1-07: the AGAR selection is a regular search, so a subscription can save it as well (OPR-15).
    expect(screen.getByRole("button", { name: en.portal.catalogue.subscribe }).hasAttribute("disabled")).toBe(false);

    await user.click(chip);
    await waitFor(() => expect(router.state.location.search).toBe(""));
  });
});

describe("Pack 2: the overview's numbers add up (A-16, A-37)", () => {
  it("shows a labelled remainder outside groups A–E; no «Registry indicators» block (owner decision 06.12.2026)", async () => {
    stubApi({
      "GET /api/auth/me": { body: OPERATOR },
      "GET /api/v1/dashboard/overview": {
        body: { ...OVERVIEW, total: 9, tier: { tier_1: 4, tier_2: 3, tier_3: 2 },
          production: { ...OVERVIEW.production, products: 6, groups: [{ group: "A", count: 4 }] } },
      },
    });
    const {user,router}=renderRoute("/dashboard", { locale: "en" });
    // 6 listings, 4 in group A: the remaining 2 are named, not lost.
    await waitFor(() => expect(document.querySelector("[data-overview-group-remainder]")).toBeTruthy());
    const rest = document.querySelector("[data-overview-group-remainder]") as HTMLElement;
    // Flow = prototype (deviation from OPR-32): the folded «Registry indicators» block is gone, the dashboard stays.
    expect(screen.queryByText("Registry indicators")).toBeNull();
    expect(document.querySelector(`a[href*="unifiedRegister=true"]`)).toBeNull();
    expect(rest.textContent).toContain(en.portal.overview.ungrouped);
    expect(rest.querySelector("strong")?.textContent).toBe("2");
    expect(rest.getAttribute("aria-pressed")).toBe("false");
    await user.click(rest);
    await waitFor(()=>expect(router.state.location.search).toContain("group=none"));
    expect(document.querySelector("#kpi-manufacturers a")?.getAttribute("href")).toContain("group=none");
    await user.click(rest);
    await waitFor(()=>expect(router.state.location.search).not.toContain("group=none"));
    expect(document.querySelector("circle[data-group-remainder]")).toBeTruthy();
  });

  it("has no remainder when everything is grouped and the API predates Tier 3", async () => {
    stubApi({
      "GET /api/auth/me": { body: OPERATOR },
      "GET /api/v1/dashboard/overview": { body: OVERVIEW },
    });
    renderRoute("/dashboard", { locale: "en" });
    await waitFor(() => expect(document.querySelector("svg circle")).toBeTruthy());
    expect(document.querySelector("[data-overview-group-remainder]")).toBeNull();
  });
});

describe("OP-01: нижний ряд «Запросы / Подписки / Новости» (`op01-operational-summary`)", () => {
  const ID = (n: number) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`;
  const when = "2026-11-20T08:00:00.000Z";
  const inquiry = (n: number, status: "open" | "received_reply", anonymous: boolean) => ({
    id: ID(n), displayId: `INQ-00${n}`, subject: "Synthetic", direction: "outgoing", counterparty: "manufacturer",
    counterpartyName: `Synthetic plant ${n}`, authorName: "Synthetic operator", authorRole: "operator",
    profile: { id: ID(90), organizationName: `Synthetic plant ${n}` }, sectionKind: null, status, anonymous,
    isRead: true, createdAt: when, updatedAt: when, version: 1, attachmentCount: 0,
  });
  const subscription = {
    id: ID(20), name: "Synthetic valves", filters: {}, format: "xlsx", period: "weekly", state: "active", pauseReason: null,
    createdAt: when, nextRunAt: null, version: 1, groupAndType: "same-product",
  };

  it("показывает KPI, полосу и последние записи из API разделов; переходы ведут в разделы", async () => {
    const api = stubApi({
      "GET /api/auth/me": { body: OPERATOR },
      "GET /api/v1/dashboard/overview": { body: OVERVIEW },
      "GET /api/v1/inquiries": {
        body: {
          items: [inquiry(1, "open", true), inquiry(2, "received_reply", false)], total: 9, offset: 0, limit: 2,
          tabs: { all: 9, incoming: 0, outgoing: 9 }, kpis: { all: 9, waiting: 6, replied: 3, private: 1 },
          unreadCount: 0, unreadRepliedCount: 0, authors: [], asOf: when,
        },
      },
      "GET /api/v1/catalog/subscriptions/workspace": { body: { total: 1, unfilteredTotal: 1, asOf: when, items: [subscription] } },
      "GET /api/v1/catalog/subscriptions/history": { body: { total: 4, unfilteredTotal: 4, asOf: when, items: [] } },
      "GET /api/v1/news": {
        body: {
          items: [{ id: ID(30), category: "products", trigger: "products", source: "auto", company: { id: ID(31), name: "Synthetic plant 1" },
            target: "products", title: "New product line", body: "", publishedAt: when }],
          total: 1, offset: 0, limit: 3, nextCursor: null, companies: [], categories: [],
        },
      },
    });
    const { user, router } = renderRoute("/dashboard", { locale: "en" });
    const region = await screen.findByRole("region", { name: en.portal.overview.operational.region });
    const requests = within(region.querySelector('[data-operational-card="requests"]') as HTMLElement);
    await requests.findByText("Synthetic plant 1");
    expect(requests.getByText("6")).toBeTruthy();
    expect(requests.getByText("3")).toBeTruthy();
    expect(requests.getByText("9")).toBeTruthy();
    expect(requests.getByRole("img").getAttribute("aria-label")).toBe(`${en.portalInquiries.open}: 6, ${en.portalInquiries.received_reply}: 3`);
    expect(requests.getByText(en.portalInquiries.private)).toBeTruthy();
    const inquiryCall = api.mock.calls.find(([url]) => String(url).startsWith("/api/v1/inquiries"))!;
    expect(new Headers(inquiryCall[1]?.headers).get("x-imbc-inquiry-context")).toBe(catalogDownloadContext(OPERATOR.user));
    const subscriptions = within(region.querySelector('[data-operational-card="subscriptions"]') as HTMLElement);
    await subscriptions.findByText("Synthetic valves");
    expect(subscriptions.getByText("4")).toBeTruthy();
    const news = within(region.querySelector('[data-operational-card="news"]') as HTMLElement);
    await news.findByText("New product line");
    expect(within(region).getByRole("link", { name: en.portal.overview.operational.allNews }).getAttribute("href")).toBe("/news");
    await user.click(news.getByText("New product line"));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/companies/${ID(31)}`));
    expect(router.state.location.search).toBe("?tab=products");
  });

  it("пустые разделы — тексты прототипа; у наблюдателя ряда нет", async () => {
    stubApi({ "GET /api/auth/me": { body: OPERATOR }, "GET /api/v1/dashboard/overview": { body: OVERVIEW } });
    renderRoute("/dashboard", { locale: "en" });
    const region = await screen.findByRole("region", { name: en.portal.overview.operational.region });
    for (const text of [en.portal.overview.operational.requestsEmpty, en.portal.overview.operational.subscriptionsEmpty, en.portal.overview.operational.newsEmpty])
      expect(await within(region).findByText(text)).toBeTruthy();
    cleanup();
    const observer: Me = { ...OPERATOR, user: { ...OPERATOR.user, role: "observer", organizationType: "observer" } };
    stubApi({ "GET /api/auth/me": { body: observer }, "GET /api/v1/dashboard/overview": { body: OVERVIEW } });
    renderRoute("/dashboard", { locale: "en" });
    await screen.findByRole("heading", { level: 1 });
    await screen.findByText(en.portal.overview.agar.title);
    expect(screen.queryByRole("region", { name: en.portal.overview.operational.region })).toBeNull();
  });
});
