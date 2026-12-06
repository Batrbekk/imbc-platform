// Дашборд (OPR-31…35): тип ответа — Dashboard из @imbc/contracts; каждый счётчик ведёт в каталог
// с тем же фильтром (OPR-35).
import { type Dashboard, dashboardSchema } from "@imbc/contracts";
import { screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Me } from "@/lib/session";

import en from "../messages/en.json";
import kk from "../messages/kk.json";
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

describe("дашборд (OPR-32, OPR-35)", () => {
  // Решение владельца 06.12.2026 (флоу = прототип, отступление от OPR-32): свёрнутого блока «Показатели реестра» с
  // плитками тиров, актуальности и Единого реестра на обзоре нет; эндпоинт счётчиков на сервере остаётся.
  it("блока «Показатели реестра» нет: ни плиток тиров, ни плиток актуальности и Единого реестра", async () => {
    stubApi({ "GET /api/auth/me": { body: OBSERVER }, "GET /api/v1/dashboard/overview": { body: OVERVIEW } });
    renderRoute("/dashboard", { locale: "ru" });
    await waitFor(() => expect(document.querySelector("#kpi-manufacturers")?.textContent?.replace(/\s/g, "")).toBe("1234"));
    for (const filter of ["tier=tier_1", "tier=tier_2", "updateStatus=active", "updateStatus=outdated", "updateStatus=unresponsive", "unifiedRegister=true"])
      expect(document.querySelector(`a[href*="${filter}"]`), filter).toBeNull();
    expect(screen.queryByText("Показатели реестра")).toBeNull();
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
  });
});
