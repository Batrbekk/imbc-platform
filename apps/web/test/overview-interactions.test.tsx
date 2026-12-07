// Owner's remarks 03.12.2026 on the overview (OP-01, OPR-31…35): compact coverage, criteria in the address, return from
// another tab from the cache, no «Loading…» over shown numbers, group ↔ type cross-highlight, group-scoped type choices.
import { type CatalogOverview } from "@imbc/contracts";
import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { Me } from "@/lib/session";

import en from "../messages/en.json";
import ru from "../messages/ru.json";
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

const VALVES = { code: "A-01", label: "Sample valves", group: "A" as const, count: 4 };
const SEALS = { code: "B-02", label: "Sample seals", group: "B" as const, count: 3 };
const OVERVIEW: CatalogOverview = {
  total: 7,
  byRegion: [{ region: "KZ-ATY", count: 3 }, { region: "KZ-AST", count: 4 }, { region: "KZ-ALA", count: 2 }],
  byCommodityGroup: [{ group: "A", count: 4 }, { group: "B", count: 3 }],
  siteSurveyed: 3,
  unifiedRegister: 2,
  updateStatus: { active: 6, outdated: 0, unresponsive: 1 },
  tier: { tier_1: 4, tier_2: 3 },
  generatedAt: "2026-11-11T10:00:00Z",
  unknownRegionCount: 0,
  production: { products: 7, groups: [{ group: "A", count: 4 }, { group: "B", count: 3 }], types: [VALVES, SEALS] },
};
const page = (total: number, types = OVERVIEW.production.types): CatalogOverview => ({ ...OVERVIEW, total, production: { ...OVERVIEW.production, types } });
const overviewCalls = (api: ReturnType<typeof stubApi>) =>
  api.mock.calls.map(([url]) => String(url)).filter((url) => url.startsWith("/api/v1/dashboard/overview"));

describe("overview after the owner's remarks of 03.12.2026", () => {
  it("item 1: the coverage tile names one region, counts several with plural forms and lists them in a popover", async () => {
    stubApi({ "GET /api/auth/me": { body: OPERATOR }, "GET /api/v1/dashboard/overview": { body: OVERVIEW } });
    const { user } = renderRoute("/dashboard?region=KZ-ATY,KZ-AST", { locale: "ru" });
    const value = await screen.findByRole("button", { name: `${ru.portal.overview.coverageOpen.replace("{names}", "")}` + "Атырауская область, Астана" });
    expect(value.textContent).toContain("2 региона");
    await user.click(value);
    const list = await screen.findByText(ru.portal.overview.coverageListTitle);
    const popover = list.closest("[data-slot=popover-content]") as HTMLElement;
    expect(within(popover).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Атырауская область", "Астана"]);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByText(ru.portal.overview.coverageListTitle)).toBeNull());
  });

  it("item 1: five regions use the genitive plural, one region shows its name in the same one-line tile", async () => {
    stubApi({ "GET /api/auth/me": { body: OPERATOR }, "GET /api/v1/dashboard/overview": { body: OVERVIEW } });
    renderRoute("/dashboard?region=KZ-ATY,KZ-AST,KZ-ALA,KZ-ZHA,KZ-KAR", { locale: "ru" });
    await waitFor(() => expect(document.getElementById("kpi-region-name")?.textContent).toBe("5 регионов"));
    expect(document.getElementById("kpi-region-name")?.classList.contains("overview-coverage")).toBe(true);
  });

  it("items 2–4: a click is drawn at once, the shown numbers stay until the answer, and a return from another tab reads the cache", async () => {
    let reply: ((response: Response) => void) | undefined;
    const api = stubApi({
      "GET /api/auth/me": { body: OPERATOR },
      "GET /api/v1/dashboard/overview?lang=en": { body: OVERVIEW },
      // P2-09: «Показать неактивные» по умолчанию выключен — выборка идёт с активными и устаревшими.
      "GET /api/v1/dashboard/overview?updateStatus=active%2Coutdated&lang=en": { body: OVERVIEW },
      "GET /api/v1/dashboard/overview?region=KZ-ATY&updateStatus=active%2Coutdated&lang=en": () => new Promise<Response>((resolve) => { reply = resolve; }),
      "GET /api/v1/catalog/search": { body: { items: [], total: 0, page: 1, pageSize: 20 } },
    });
    const { user, router } = renderRoute("/dashboard", { locale: "en" });
    const map = await screen.findByRole("group", { name: en.portal.overview.map });
    await user.click(within(map).getByRole("button", { name: "Atyrau Region: 3" }));
    // Optimistic selection: pressed and written to the address before any answer; the numbers of the last answer remain.
    expect(within(map).getByRole("button", { name: /Atyrau Region/ }).getAttribute("aria-pressed")).toBe("true");
    expect(new URLSearchParams(router.state.location.search).get("region")).toBe("KZ-ATY");
    expect(document.querySelector("#kpi-manufacturers")?.textContent).toBe("7");
    expect(document.querySelector("[data-overview-content]")?.getAttribute("aria-busy")).toBe("true");
    expect(screen.queryByText(en.common.loading)).toBeNull();
    expect(document.querySelector("[data-overview-skeleton]")).toBeNull();
    // The AGAR summary comes with the nationwide answer only; a filtered read asks the server to skip it.
    const roster = (url: string) => new Headers(api.mock.calls.find(([called]) => String(called) === url)?.[1]?.headers).get("x-imbc-overview-roster");
    expect(roster("/api/v1/dashboard/overview?lang=en")).toBeNull();
    expect(roster("/api/v1/dashboard/overview?region=KZ-ATY&updateStatus=active%2Coutdated&lang=en")).toBe("omit");
    await act(async () => reply!(Response.json(page(3))));
    await waitFor(() => expect(document.querySelector("#kpi-manufacturers")?.textContent).toBe("3"));
    expect(document.querySelector("[data-overview-content]")?.hasAttribute("aria-busy")).toBe(false);

    const reads = overviewCalls(api).length;
    await act(async () => { await router.navigate("/catalog"); });
    await screen.findByRole("heading", { name: en.portal.catalogue.title });
    // The «Обзор» link has no query: the selection comes back, the numbers come from the cache at once.
    await act(async () => { await router.navigate("/dashboard"); });
    expect(document.querySelector("[data-overview-skeleton]")).toBeNull();
    expect(document.querySelector("#kpi-manufacturers")?.textContent).toBe("3");
    await waitFor(() => expect(new URLSearchParams(router.state.location.search).get("region")).toBe("KZ-ATY"));
    expect(document.querySelector("#kpi-region-name")?.textContent).toContain("Atyrau Region");
    expect(overviewCalls(api)).toHaveLength(reads);
  });

  it("items 5–6: a group scopes the type choices, drops a type of another group and dims the other types; a type highlights its group", async () => {
    stubApi({
      "GET /api/auth/me": { body: OPERATOR },
      "GET /api/v1/dashboard/overview": { body: OVERVIEW },
      "GET /api/v1/dashboard/overview?type=B-02&updateStatus=active%2Coutdated&lang=en": { body: page(3, [SEALS]) },
      "GET /api/v1/dashboard/overview?group=A&updateStatus=active%2Coutdated&lang=en": { body: page(4, [VALVES]) },
    });
    const { user, router } = renderRoute("/dashboard?type=B-02", { locale: "en" });
    // A chosen type highlights its group (B) and dims the others in the group list.
    await waitFor(() => expect(document.querySelector("[data-overview-group=B]")?.hasAttribute("data-highlighted")).toBe(true));
    expect(document.querySelector("[data-overview-group=A]")?.className).toContain("opacity-55");
    // The top types keep every type of the region; the chosen one is marked, the others are dimmed.
    expect(document.querySelector("[data-type-bar=A-01]")?.hasAttribute("data-dimmed")).toBe(true);
    expect(document.querySelector("[data-type-bar=B-02]")?.getAttribute("aria-pressed")).toBe("true");

    await user.click(document.querySelector<HTMLButtonElement>("#donut-group-rows [data-overview-group=A]")!);
    const params = new URLSearchParams(router.state.location.search);
    expect(params.get("group")).toBe("A");
    expect(params.get("type")).toBeNull();
    await waitFor(() => expect(document.querySelector("#kpi-manufacturers")?.textContent).toBe("4"));
    // Group A first in full colour, the types of other groups dimmed (Power BI cross-highlight, screen-23).
    expect(document.querySelector("[data-type-bar=A-01]")?.hasAttribute("data-dimmed")).toBe(false);
    expect(document.querySelector("[data-type-bar=B-02]")?.hasAttribute("data-dimmed")).toBe(true);
    // The type filter offers only the chosen group's types.
    await user.click(screen.getByRole("button", { name: en.portal.overview.type }));
    const panel = document.querySelector("#final-popover > [data-final-pop]") as HTMLElement;
    expect(within(panel).getByRole("checkbox", { name: /^Sample valves/ })).toBeTruthy();
    expect(within(panel).queryByRole("checkbox", { name: /^Sample seals/ })).toBeNull();
  });

  it("OPR-01: facet choices show the server's counts, as `renderOp01*Options`; «Select All» chooses every option", async () => {
    stubApi({ "GET /api/auth/me": { body: OPERATOR }, "GET /api/v1/dashboard/overview": { body: OVERVIEW } });
    const { user, router } = renderRoute("/dashboard", { locale: "en" });
    await user.click(await screen.findByRole("button", { name: en.portal.overview.region }));
    let panel = document.querySelector("#final-popover > [data-final-pop]") as HTMLElement;
    const count = (value: string) => panel.querySelector(`[data-facet-option="${value}"] [data-facet-count]`)?.textContent;
    await waitFor(() => expect(count("KZ-AST")).toBe("4"));
    expect(count("KZ-ATY")).toBe("3");
    // A mapped region without profiles stays selectable at zero.
    expect(count("KZ-KAR")).toBe("0");
    expect(within(panel).getByPlaceholderText(en.portal.overview.findRegion)).toBeTruthy();
    await user.keyboard("{Escape}");

    await user.click(screen.getByRole("button", { name: en.portal.overview.group }));
    panel = document.querySelector("#final-popover > [data-final-pop]") as HTMLElement;
    expect(within(panel).queryByRole("searchbox")).toBeNull();
    expect(count("A")).toBe("4");
    expect(count("B")).toBe("3");
    expect(count("E")).toBe("0");
    expect(panel.querySelector('[data-facet-option="A"]')?.textContent).toContain(en.portal.overview.groups.A);
    await user.keyboard("{Escape}");

    await user.click(screen.getByRole("button", { name: en.portal.overview.type }));
    panel = document.querySelector("#final-popover > [data-final-pop]") as HTMLElement;
    expect(count("A-01")).toBe("4");
    expect(count("B-02")).toBe("3");
    await user.click(within(panel).getByRole("button", { name: en.portal.ui.selectAll }));
    await waitFor(() => expect(new URLSearchParams(router.state.location.search).get("type")?.split(",").sort()).toEqual(["A-01", "B-02"]));
  });
});
