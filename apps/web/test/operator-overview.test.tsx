import { catalogPublicPageSchema } from "@imbc/contracts";
import { CATALOG_DOWNLOAD_CONTEXT_HEADER, catalogDownloadContext, type CatalogOverview } from "@imbc/contracts";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { Me } from "@/lib/session";

import en from "../messages/en.json";
import { stubApi } from "./support/api";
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
      "GET /api/v1/dashboard/overview?region=KZ-ATY&lang=en": { body: { ...OVERVIEW, total: 3, byRegion: [{ region: "KZ-ATY", count: 3 }] } },
    });
    const { user } = renderRoute("/dashboard", { locale: "en" });
    const map = await screen.findByRole("group", { name: en.portal.overview.map });
    const atyrau = within(map).getByRole("button", { name: "Atyrau Region: 3" });
    expect(atyrau.getAttribute("aria-pressed")).toBe("false");
    await user.click(atyrau);
    expect((await screen.findByRole("link", { name: "Show selection (3)" })).getAttribute("href")).toBe("/catalog?region=KZ-ATY");
    await waitFor(() => expect(api.mock.calls.some(([url, request]) =>
      String(url) === "/api/v1/dashboard/overview?region=KZ-ATY&lang=en" &&
      new Headers(request?.headers).get(CATALOG_DOWNLOAD_CONTEXT_HEADER) === catalogDownloadContext(OPERATOR.user),
    )).toBe(true));
    expect(within(screen.getByRole("group", { name: en.portal.overview.map })).getByRole("button", { name: "Astana: 4" }).getAttribute("aria-pressed")).toBe("false");
    // «Tier 3: N» (прототип metrics.tier3): уровень компании Tier 3 или продукция Tier 3 — каталог с обоими признаками (OR).
    expect(screen.getByRole("link", { name: "Tier 3: 1" }).getAttribute("href")).toBe("/catalog?region=KZ-ATY&productTier3=true&tier=tier_3");
  });

  it("computes the share relative to all companies allowed by the inactive toggle", async () => {
    stubApi({
      "GET /api/auth/me": { body: OPERATOR },
      "GET /api/v1/dashboard/overview?lang=en": { body: OVERVIEW },
      "GET /api/v1/dashboard/overview?updateStatus=active%2Coutdated&lang=en": { body: { ...OVERVIEW, total: 6 } },
      "GET /api/v1/dashboard/overview?region=KZ-ATY&updateStatus=active%2Coutdated&lang=en": { body: { ...OVERVIEW, total: 3 } },
    });
    const { user } = renderRoute("/dashboard", { locale: "en" });
    const toggle = await screen.findByRole("switch", { name: en.portal.overview.inactive });
    await user.click(toggle);
    await screen.findByRole("link", { name: "Show selection (6)" });
    expect(document.querySelector("#kpi-catalogue-share")?.textContent).toBe("100.0%");
    const map = screen.getByRole("group", { name: en.portal.overview.map });
    await user.click(within(map).getByRole("button", { name: "Atyrau Region: 3" }));
    await screen.findByRole("link", { name: "Show selection (3)" });
    expect(document.querySelector("#kpi-catalogue-share")?.textContent).toBe("50.0%");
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
    expect(await screen.findByText("The 2025 programme participant list has not been loaded.")).toBeTruthy();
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
      String(url) === "/api/v1/catalog/search?agarYear=2026&agarStatus=under_assessment&pageSize=20",
    )).toBe(true));
    expect(router.state.location.search).toBe("?agarYear=2026&agarStatus=under_assessment");
    expect(screen.getByRole("button", { name: en.portal.catalogue.subscribe }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByText(en.portal.catalogue.subscriptionFilterUnavailable)).toBeTruthy();

    await user.click(chip);
    await waitFor(() => expect(router.state.location.search).toBe(""));
  });
});
