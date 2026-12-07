import { type CatalogOverview } from "@imbc/contracts";
import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { Me } from "@/lib/session";

import en from "../messages/en.json";
import { stubOverviewApi as stubApi } from "./support/region-dictionary";
import { mockSmallScreen } from "./support/media";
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
  total: 7,
  byRegion: [
    { region: "KZ-ATY", count: 3 },
    { region: "KZ-AST", count: 4 },
  ],
  byCommodityGroup: [{ group: "A", count: 3 }],
  siteSurveyed: 3,
  unifiedRegister: 2,
  updateStatus: { active: 6, outdated: 0, unresponsive: 1 },
  tier: { tier_1: 4, tier_2: 3 },
  generatedAt: "2026-11-11T10:00:00Z",
  tier3Manufacturers: 1,
  production: {
    products: 4,
    groups: [{ group: "A", count: 4 }],
    types: [{ code: "A-01", label: "Sample valves", group: "A", count: 4 }],
  },
  agar: {
    year: 2026,
    total: 3,
    counts: { under_assessment: 2, recommendations_issued: 1, in_implementation: 0, ceased: 0 },
  },
};

describe("operator design interactions", () => {
  function start() {
    const api = stubApi({
      "GET /api/auth/me": { body: OPERATOR },
      "GET /api/v1/dictionaries/commodity_type/choices":{body:{items:[],total:0,page:1,pageSize:100}},
      "GET /api/v1/dashboard/overview": { body: OVERVIEW },
    });
    return { ...renderRoute("/dashboard", { locale: "en" }), api };
  }
  it("OP-01 preserves the overview toolbar, region coverage and type group in the reference markup", async () => {
    stubApi({"GET /api/auth/me":{body:OPERATOR},"GET /api/v1/dashboard/overview":{body:{...OVERVIEW,byRegion:[],unknownRegionCount:7}},"GET /api/v1/dictionaries/commodity_type/choices":{body:{items:[],total:0,page:1,pageSize:100}}});
    renderRoute("/dashboard",{locale:"en"});
    await screen.findByRole("group", { name: en.portal.overview.map });
    expect(document.querySelector(".overview-filter-panel")?.classList.contains("filter-panel")).toBe(false);
    expect(document.querySelector("#op01-unknown-region")?.textContent).toContain("7");
    expect(document.querySelector("[data-type-bar] .sm\\:inline-flex")?.textContent).toContain("A");
    expect(document.querySelector("#donut-group-rows [data-group-click=A]")).toBeTruthy();
  });
  it("OP-01 keeps the status guide when the roster is unavailable, without presenting a zero count",async()=>{
    stubApi({"GET /api/auth/me":{body:OPERATOR},"GET /api/v1/dashboard/overview":{body:{...OVERVIEW,agar:{...OVERVIEW.agar!,total:0,counts:{under_assessment:0,recommendations_issued:0,in_implementation:0,ceased:0}}}},"GET /api/v1/dictionaries/commodity_type/choices":{body:{items:[],total:0,page:1,pageSize:100}}});
    renderRoute("/dashboard",{locale:"en"});
    const agar=await screen.findByRole("region",{name:en.portal.overview.agar.title});
    expect(within(agar).getByRole("heading",{name:en.portal.overview.agar.guide})).toBeTruthy();
    expect(agar.querySelector("[data-agar-kpi]")).toBeNull();
  });
  it("opens the commodity catalogue with a cancellable draft and submits only on Apply", async () => {
    const { user, api } = start();
    const trigger = await screen.findByRole("button", { name: /All types/i });
    await user.click(trigger);
    const dialog = screen.getByRole("dialog");
    expect(dialog.classList.contains("final-dialog-catalogue")).toBe(true);
    const choice = within(dialog).getByRole("checkbox", { name: /Sample valves/ });
    await user.click(choice);
    expect(choice.getAttribute("aria-checked")).toBe("true");
    expect(api.mock.calls.some(([url]) => String(url).includes("type=A-01"))).toBe(false);
    await user.keyboard("{Escape}");
    await user.click(trigger);
    expect(screen.getByRole("checkbox", { name: /Sample valves/ }).getAttribute("aria-checked")).toBe("false");
    await user.click(screen.getByRole("checkbox", { name: /Sample valves/ }));
    await user.click(screen.getByRole("button", { name: en.portal.overview.typePanel.apply }));
    await waitFor(() => expect(api.mock.calls.some(([url]) => String(url).includes("type=A-01"))).toBe(true));
  });
  it("keeps region criteria when opening the manufacturers from the commodity panel", async () => {
    const { user, router } = start();
    const map = await screen.findByRole("group", { name: en.portal.overview.map });
    await user.click(within(map).getByRole("button", { name: "Atyrau Region: 3" }));
    await user.click(await screen.findByRole("button", { name: /All types/i }));
    await user.click(screen.getByRole("checkbox", { name: /Sample valves/ }));
    await user.click(screen.getByRole("button", { name: en.portal.overview.typePanel.open }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/catalog"));
    const params = new URLSearchParams(router.state.location.search);
    expect(params.get("type")).toBe("A-01");
    expect(params.get("region")).toBe("KZ-ATY");
  });
  it("displays zeros for geographic units without manufacturers without duplicating dictionary aliases", async () => {
    start();
    await screen.findByRole("group", { name: en.portal.overview.map });
    const list = document.getElementById("region-bars-list")!;
    expect(within(list).getAllByRole("button")).toHaveLength(20);
    expect(within(list).getByRole("button", { name: /Abai.*0/i })).toBeTruthy();
    expect(within(list).getAllByRole("button", { name: /Atyrau/i })).toHaveLength(1);
  });
  it("counts each available commodity type against the current region while ignoring the draft type selection", async () => {
    stubApi({
      "GET /api/auth/me": { body: OPERATOR },
      "GET /api/v1/dictionaries/commodity_type/choices":{body:{items:[],total:0,page:1,pageSize:100}},
      "GET /api/v1/dashboard/overview": { body: OVERVIEW },
      "GET /api/v1/dashboard/overview?region=KZ-ATY&updateStatus=active%2Coutdated&lang=en": {
        body: {
          ...OVERVIEW,
          production: {
            ...OVERVIEW.production,
            types: [{ code: "A-01", label: "Sample valves", group: "A", count: 1 }],
          },
        },
      },
    });
    const { user } = renderRoute("/dashboard", { locale: "en" });
    const map = await screen.findByRole("group", { name: en.portal.overview.map });
    await user.click(within(map).getByRole("button", { name: "Atyrau Region: 3" }));
    await user.click(await screen.findByRole("button", { name: /All types/i }));
    expect(await screen.findByRole("checkbox", { name: /Sample valves.*1$/ })).toBeTruthy();
  });
  it("labels all three city markers directly on the map", async () => {
    start();
    const map = await screen.findByRole("group", { name: en.portal.overview.map });
    const city = within(map).getByRole("button", { name: "Astana: 4" });
    expect([...city.querySelectorAll("text")].map((label) => label.textContent)).toEqual(["4", "Astana"]);
  });
  it("opens the full mobile ranking without losing selected regions when collapsed", async () => {
    mockSmallScreen(true);
    const { user } = start();
    await screen.findByRole("img", { name: en.portal.overview.map });
    const list = document.getElementById("region-bars-list")!;
    expect(within(list).getAllByRole("button")).toHaveLength(5);
    await user.click(screen.getByRole("button", { name: /All Regions and Cities/ }));
    const choices = within(list).getAllByRole("button");
    expect(choices).toHaveLength(20);
    await user.click(choices.at(-1)!);
    await user.click(await screen.findByRole("button", { name: "Show Fewer Regions" }));
    expect(within(document.getElementById("region-bars-list")!).getAllByRole("button", { pressed: true })).toHaveLength(
      1,
    );
  });
  const first = {code:"A-01",label:"Sample valves",group:"A" as const,count:10};
  const second = {code:"B-02",label:"Seals",group:"B" as const,count:2};
  const dirPage = (types:typeof OVERVIEW.production.types) => ({items:types.map((r,i)=>({id:"00000000-0000-4000-8000-"+String(i+1).padStart(12,"0"),code:r.code,name:r.label,parentCode:r.group})),total:types.length,page:1,pageSize:100});
  async function openRanking(){
    // Item 7 of 03.12.2026: choices are the types the visible catalogue offers (prototype `COMMODITY_TYPES` from the
    // companies' products). B-03 has a product nationwide but none in the region; B-04 is only a dictionary value.
    const zero={...second,code:"B-03",label:"Zero selections",count:1};
    const directory=[first,second,zero,{...second,code:"B-04",label:"Dictionary only"}];
    stubApi({"GET /api/auth/me":{body:OPERATOR},
      "GET /api/v1/dashboard/overview":{body:{...OVERVIEW,production:{...OVERVIEW.production,types:[first,second,zero]}}},
      "GET /api/v1/dashboard/overview?region=KZ-ATY&updateStatus=active%2Coutdated&lang=en":{body:{...OVERVIEW,production:{...OVERVIEW.production,types:[{...second,count:6},{...first,count:2}]}}},
      "GET /api/v1/dictionaries/commodity_type/choices":{body:dirPage(directory)}});
    const {user}=renderRoute("/dashboard",{locale:"en"});const map=await screen.findByRole("group",{name:en.portal.overview.map});
    await user.click(within(map).getByRole("button",{name:"Atyrau Region: 3"}));await user.click(await screen.findByRole("button",{name:/All types/i}));return user;
  }
  it("ranks types by the selected region, not nationwide totals, keeps catalogue types with zero in the region and omits dictionary-only values",async()=>{
    await openRanking();const choices=await screen.findAllByRole("checkbox");expect(choices.map(c=>c.dataset.fv)).toEqual(["B-02","A-01","B-03"]);
    expect(screen.getByRole("checkbox",{name:/Zero selections.*0$/})).toBeTruthy();
    expect(screen.queryByRole("checkbox",{name:/Dictionary only/})).toBeNull();
  });
  it("preserves a commodity bar's absolute scale when searching or filtering its list",async()=>{
    const user=await openRanking();const bar=()=>screen.getByRole("checkbox",{name:/Sample valves/}).querySelector<HTMLElement>(".commodity-type-track > span")!.style.width;
    const width=bar();expect(parseFloat(width)).toBeCloseTo(100/3);await user.type(screen.getByRole("searchbox",{name:en.portal.overview.findType}),"valves");expect(bar()).toBe(width);
  });
  it("credits both map licenses and exposes one accessible region tooltip to the keyboard", async () => {
    const { user } = start();
    const map = await screen.findByRole("group", { name: en.portal.overview.map });
    expect(screen.getByRole("link", { name: /CC BY-IGO/ }).getAttribute("href")).toMatch(/^https:/);
    expect(screen.getByRole("link", { name: /ODbL/ }).getAttribute("href")).toContain("openstreetmap.org/copyright");
    const button = within(map).getByRole("button", { name: "Atyrau Region: 3" });
    const mapContainer = map.parentElement!;
    act(() => button.focus());
    const tip = await within(mapContainer).findByRole("tooltip");
    expect(tip.id).toBe("map-tooltip");
    expect(tip.textContent).toContain("Atyrau");
    await user.keyboard("{Escape}");
    expect(within(mapContainer).queryByRole("tooltip")).toBeNull();
    expect(document.getElementById("toggle-inactive-thumb")?.parentElement?.getAttribute("role")).toBe("switch");
  });
});
