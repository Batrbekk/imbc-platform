// OPR-31–35 / GEN-04 / GEN-08 / AUD-01: real routes and the published population.
import { CATALOG_DOWNLOAD_CONTEXT_HEADER, catalogDownloadContext } from "@imbc/contracts";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Me } from "@/lib/session";
import en from "../messages/en.json";
import { stubOverviewApi as stubApi } from "./support/region-dictionary";
import { renderRoute } from "./support/render";
import { mockSmallScreen } from "./support/media";

const id = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0"),
  base = "/api/v1/dashboard/overview",
  executive = "/api/v1/dashboard/director-summary";
function actor(role: "observer" | "director" | "expert" | "manufacturer"): Me {
  return {
    user: {
      id: id(1),
      role,
      organizationType: role === "observer" ? "observer" : role === "manufacturer" ? "manufacturer" : "imbc",
      organizationId: id(2),
      fullName: null,
      email: "overview@qa.local",
      locale: "en",
    },
    gates: { mfa: true, responsibility: true },
    homePath: "/dashboard",
  };
}
const numbers = {
  total: 4,
  byRegion: [
    { region: "KZ-ATY", count: 3 },
    { region: "KZ-AKM", count: 2 },
  ],
  unknownRegionCount: 1,
  byCommodityGroup: [{ group: "A", count: 1 }],
  siteSurveyed: 2,
  unifiedRegister: 1,
  updateStatus: { active: 4, outdated: 0, unresponsive: 0 },
  tier: { tier_1: 3, tier_2: 1 },
  generatedAt: "2026-11-28T15:00:00Z",
  production: { products: 2, groups: [{ group: "A", count: 2 }], types: [] },
  agar: {
    year: 2026,
    total: 1,
    counts: { under_assessment: 1, recommendations_issued: 0, in_implementation: 0, ceased: 0 },
  },
};
const management = {
  verification: { total: 15, verified: 6, unverified: 9 },
  inquiries: { total: 8, waiting: 3, replied: 4 },
  surveys: { current: 2, previous: 5 },
  generatedAt: "2026-11-28T15:00:00Z",
};
const body = (role: "observer" | "director", overview = { ...numbers }) => ({
  "GET /api/auth/me": { body: actor(role) },
  ["GET " + base]: { body: overview },
  ["GET " + executive]: { body: management },
  "GET /api/v1/dictionaries/commodity_type/choices": { body: { items: [], page: 1, pageSize: 100, total: 0 } },
});
describe("B: shared published overview / director metrics", () => {
  it("uses the observer projection with a real filtered catalogue, exact unlocated count and no private surfaces", async () => {
    const api = stubApi(body("observer", { ...numbers, tier3Manufacturers: 99 } as typeof numbers));
    renderRoute("/dashboard", { locale: "en" });
    await screen.findByRole("heading", { name: en.portal.overview.title });
    await waitFor(() => expect(document.getElementById("kpi-manufacturers")?.textContent).toBe("4"));
    expect(document.getElementById("op01-unknown-region")?.textContent).toContain("1");
    expect(document.querySelector("#kpi-tier3-badge,[data-executive-overview]")).toBeNull();
    expect(document.querySelector('[data-agar-segment="under_assessment"]')?.getAttribute("href")).toContain(
      "agarStatus=under_assessment",
    );
    expect(
      api.mock.calls.some(([url]) => String(url).includes("director-summary") || String(url).includes("/v1/operator/")),
    ).toBe(false);
    const request = api.mock.calls.find(([url]) => String(url).startsWith(base));
    expect(new Headers(request?.[1]?.headers).get(CATALOG_DOWNLOAD_CONTEXT_HEADER)).toBe(
      catalogDownloadContext(actor("observer").user),
    );
  });
  it("renders all three director-only measurements and keeps every catalogue drilldown in the published register", async () => {
    const api = stubApi(body("director"));
    renderRoute("/dashboard", { locale: "en" });
    await screen.findByRole("heading", { name: "Platform Activity" });
    const section = document.querySelector("[data-executive-overview]")!;
    await waitFor(() =>
      expect(section.querySelector('[data-executive-metric="verification"] .kpi-value')?.textContent).toBe("15"),
    );
    expect(section.querySelector('[data-executive-metric="inquiries"] .kpi-value')?.textContent).toBe("8");
    // P1-02 (owner's decision 05.12.2026): the director has no correspondence; the tile opens the audit of inquiries.
    expect(section.querySelector('[data-executive-link="inquiries"]')?.getAttribute("href")).toBe("/admin/audit?categories=inquiries");
    expect(section.querySelector('a[href^="/imbc/requests"]')).toBeNull();
    expect(section.querySelector('[data-executive-link="verification"]')).toBeNull();
    expect(section.querySelector('[data-executive-metric="surveys"] .kpi-value')?.textContent).toBe("7");
    expect(
      within(section as HTMLElement)
        .getByRole("link", { name: /audit/i })
        .getAttribute("href"),
    ).toBe("/admin/audit");
    const links = [...document.querySelectorAll('a[href^="/catalog"]')].filter((x) => x.closest("#view-op01"));
    expect(links.length).toBeGreaterThan(5);
    expect(
      links.every(
        (x) => new URL(x.getAttribute("href")!, "http://localhost").searchParams.get("register") === "published",
      ),
    ).toBe(true);
    expect(api.mock.calls.some(([url]) => String(url).includes("/api/v1/operator/"))).toBe(false);
  });
  it("never guesses unlocated profiles from totals or renders a director summary as zero after a refused read", async () => {
    const { unknownRegionCount: _, ...partial } = numbers;
    void _;
    stubApi({
      ...body("director"),
      ["GET " + base]: { body: { ...partial, byRegion: [] } },
      ["GET " + executive]: { status: 403, body: { code: "forbidden" } },
    });
    renderRoute("/dashboard", { locale: "en" });
    await waitFor(() => expect(document.getElementById("kpi-manufacturers")?.textContent).toBe("4"));
    expect(document.getElementById("op01-unknown-region")).toBeNull();
    expect(document.querySelector("[data-executive-metric]")).toBeNull();
  });
  it("uses the shared mobile overview and still omits all director-only fields for an observer", async () => {
    mockSmallScreen(true);
    stubApi(body("observer"));
    renderRoute("/dashboard", { locale: "ru" });
    await waitFor(() => expect(document.querySelector("[data-mobile-dashboard] .mobile-region-card")).toBeTruthy());
    expect(document.querySelector("[data-executive-overview]")).toBeNull();
  });
  it.each(["observer", "director"] as const)(
    "carries the %s map selection and its 3/4 share into the authorized catalogue query",
    async (role) => {
      const selected = { ...numbers, total: 3, byRegion: [{ region: "KZ-ATY", count: 3 }], unknownRegionCount: 0 };
      const api = stubApi({
        ...body(role),
        // P2-09: «Показать неактивные» по умолчанию выключен — выборка региона идёт с активными и устаревшими.
        ["GET " + base + "?region=KZ-ATY&updateStatus=active%2Coutdated&lang=en"]: { body: selected },
        "GET /api/v1/catalog/search": {
          body: {
            contractVersion: 2,
            view: role === "director" ? "internal" : "public",
            items: [],
            total: 0,
            page: 1,
            pageSize: 20,
          },
        },
      });
      const { user, router } = renderRoute("/dashboard", { locale: "en" });
      const map = await screen.findByRole("group", { name: en.portal.overview.map });
      await user.click(within(map).getByRole("button", { name: "Atyrau Region: 3" }));
      await screen.findByRole("link", { name: "Show selection (3)" });
      expect(document.getElementById("kpi-catalogue-share")?.textContent).toBe("75.0%");
      expect(document.getElementById("op01-unknown-region")).toBeNull();
      await user.click(document.querySelector("#kpi-manufacturers a")!);
      await waitFor(() => {
        const sent = api.mock.calls.find(([url]) => String(url).startsWith("/api/v1/catalog/search?"));
        const filters = new URL(String(sent?.[0]), "http://localhost").searchParams;
        expect(filters.get("region")).toBe("KZ-ATY");
        expect(filters.get("register")).toBe(role === "director" ? "published" : null);
        expect(new Headers(sent?.[1]?.headers).get(CATALOG_DOWNLOAD_CONTEXT_HEADER)).toBe(
          catalogDownloadContext(actor(role).user),
        );
        expect(router.state.location.pathname).toBe("/catalog");
      });
    },
  );
  it("opens the observer's published AGAR subset with its visible, removable filter and no product qualification", async () => {
    const api = stubApi({
      ...body("observer"),
      "GET /api/v1/catalog/search": {
        body: { contractVersion: 2, view: "public", items: [], total: 0, page: 1, pageSize: 20 },
      },
    });
    const { user, router } = renderRoute("/dashboard", { locale: "en" });
    await waitFor(() => expect(document.querySelector('[data-agar-segment="under_assessment"]')).toBeTruthy());
    await user.click(document.querySelector('[data-agar-segment="under_assessment"]')!);
    await waitFor(() =>
      expect(
        api.mock.calls.some(([u]) => String(u).includes("/catalog/search?agarYear=2026&agarStatus=under_assessment")),
      ).toBe(true),
    );
    const chip = await screen.findByRole("button", { name: /AGAR · 2026 · Under assessment/ });
    await user.click(chip);
    await waitFor(() => expect(router.state.location.search).toBe(""));
  });
});
