// Дашборд (OPR-31…35): тип ответа — Dashboard из @imbc/contracts; каждый счётчик ведёт в каталог
// с тем же фильтром (OPR-35).
import { CATALOG_DOWNLOAD_CONTEXT_HEADER, catalogDownloadContext, type Dashboard, dashboardSchema } from "@imbc/contracts";
import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, type Mock, vi } from "vitest";

import type { Me } from "@/lib/session";

import en from "../messages/en.json";
import kk from "../messages/kk.json";
import ru from "../messages/ru.json";
import { stubApi } from "./support/api";
import { renderRoute } from "./support/render";

vi.mock("@/lib/leave-app", () => ({ leaveApp: vi.fn(), reloadApp: vi.fn() }));

afterEach(() => {
  vi.clearAllMocks();
});

const OBSERVER: Me = {
  user: {
    id: "00000000-0000-4000-8000-000000000001",
    email: "observer@observer.local",
    fullName: null,
    role: "observer",
    organizationId: "00000000-0000-4000-8000-000000000002",
    organizationType: "observer",
    locale: "kk",
  },
  gates: { mfa: true, responsibility: true },
  homePath: "/dashboard",
  otpDelivery: "email",
};

const DASHBOARD: Dashboard = dashboardSchema.parse({
  total: 1234,
  byRegion: [{ region: "KZ-ATY", count: 7 }],
  byCommodityGroup: [{ group: "A", count: 5 }],
  siteSurveyed: 3,
  unifiedRegister: 2,
  updateStatus: { active: 10, outdated: 4, unresponsive: 1 },
  tier: { tier_1: 1200, tier_2: 34 },
  generatedAt: "2026-11-11T10:00:00Z",
});

const OVERVIEW = { ...DASHBOARD, production: { products: 0, groups: [], types: [] }, unknownRegionCount: 0 };

const searches = (api: Mock<typeof fetch>) =>
  api.mock.calls.map(([url]) => String(url)).filter((url) => url.startsWith("/api/v1/catalog/search"));

describe("дашборд (OPR-32, OPR-35)", () => {
  it("плитки «Тир 1» и «Тир 2» показывают счётчики и ведут в каталог с фильтром тира", async () => {
    stubApi({ "GET /api/auth/me": { body: OBSERVER }, "GET /api/v1/dashboard/overview": { body: OVERVIEW } });
    renderRoute("/dashboard", { locale: "ru" });

    const tier1 = (await screen.findByText(ru.dashboard.tier1)).closest("a")!;
    const tier2 = screen.getByText(ru.dashboard.tier2).closest("a")!;
    expect(tier1.getAttribute("href")).toBe("/catalog?tier=tier_1");
    expect(tier2.getAttribute("href")).toBe("/catalog?tier=tier_2");
    // Числа — через useFormat, с разделителем групп языка (LANG-04).
    // Testing Library сводит неразрывный пробел между разрядами к обычному.
    expect(within(tier1).getByText("1 200")).toBeTruthy();
    expect(within(tier2).getByText("34")).toBeTruthy();
  });

  it("плитка тира открывает каталог с уже применённым фильтром (OPR-35)", async () => {
    const api = stubApi({
      "GET /api/auth/me": { body: OBSERVER },
      "GET /api/v1/dashboard/overview": { body: OVERVIEW },
      "GET /api/v1/catalog/search": { body: { items: [], total: 0, page: 1, pageSize: 25 } },
    });
    const { router, user } = renderRoute("/dashboard", { locale: "en" });

    await user.click(await screen.findByText(en.dashboard.tier2));

    expect(await screen.findByRole("heading", { name: en.portal.catalogue.title })).toBeTruthy();
    expect(router.state.location.pathname).toBe("/catalog");
    expect(router.state.location.search).toBe("?tier=tier_2");
    // P2-09: без «Показать неактивные» в адресе каталог ищет активные и устаревшие.
    await waitFor(() => expect(searches(api)).toEqual(["/api/v1/catalog/search?tier=tier_2&updateStatus=active,outdated&sort=recommended&pageSize=20"]));
    const search = api.mock.calls.find(([url]) => String(url).startsWith("/api/v1/catalog/search"));
    expect(new Headers(search?.[1]?.headers).get(CATALOG_DOWNLOAD_CONTEXT_HEADER)).toBe(catalogDownloadContext(OBSERVER.user));
    const tier = screen.getByRole("button", {
      name: `${en.portal.catalogue.tierLabel}: ${en.portal.catalogue.tier.tier_2}`,
    });
    expect(tier.textContent).toContain(en.portal.catalogue.tier.tier_2);
  });

  it.each(["active", "outdated", "unresponsive"] as const)("плитка актуальности %s передаёт категорию в настоящий контракт поиска", async (status) => {
    const api = stubApi({
      "GET /api/auth/me": { body: OBSERVER },
      "GET /api/v1/dashboard/overview": { body: OVERVIEW },
      "GET /api/v1/catalog/search": { body: { items: [], total: 0, page: 1, pageSize: 20 } },
    });
    const { user } = renderRoute("/dashboard", { locale: "en" });
    await user.click((await screen.findByText(en.dashboard[status])).closest("a")!);
    await waitFor(() => expect(searches(api)).toEqual([`/api/v1/catalog/search?updateStatus=${status}&sort=recommended&pageSize=20`]));
  });

  it("не подставляет устаревшую сводку при неполной проекции нового контракта", async () => {
    const older: Partial<Dashboard> = { ...DASHBOARD }; delete older.tier;
    const api = stubApi({ "GET /api/auth/me": { body: OBSERVER }, "GET /api/v1/dashboard/overview": { body: older } });
    renderRoute("/dashboard", { locale: "en" });
    await screen.findByText(en.common.error);
    expect(document.getElementById("kpi-manufacturers")).toBeNull();
    expect(api.mock.calls.some(([url]) => String(url) === "/api/v1/dashboard")).toBe(false);
  });

  it("не рисует счётчики до получения разрешённой проекции", async () => {
    // P2-09: общая сводка и выборка активных — два запроса; ответы задерживаются оба.
    const replies: ((response: Response) => void)[] = [];
    const reply = (response: () => Response) => { for (const resolve of replies.splice(0)) resolve(response()); };
    stubApi({
      "GET /api/auth/me": { body: OBSERVER },
      "GET /api/v1/dashboard/overview": () =>
        new Promise<Response>((resolve) => {
          replies.push(resolve);
        }) as unknown as Response,
    });
    renderRoute("/dashboard");

    expect(await screen.findByRole("heading", { name: kk.portal.overview.title })).toBeTruthy();
    await waitFor(() => expect(replies).toHaveLength(2));
    expect(document.querySelector("#op01-kpi-grid")).toBeNull();
    reply(() => Response.json(OVERVIEW));
    await waitFor(() => expect(document.querySelector("#kpi-manufacturers")?.textContent?.replace(/\s/g, "")).toBe("1234"));
    expect(screen.getByText(kk.dashboard.tier1)).toBeTruthy();
  });
});
