// P1-07: одна выборка для поиска каталога, разовой выгрузки и подписки — Tier 3, AGAR и «Проверка Adata» сохраняются
// и читаются подписью, а не ключом (OPR-15, OPR-17, delta v1.4 30.11.2026).
import { createExportSubscriptionSchema, type ExportSubscription } from "@imbc/contracts";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Me } from "@/lib/session";
import en from "../messages/en.json";
import { stubApi } from "./support/api";
import { renderRoute } from "./support/render";

const fixtureId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const me: Me = {
  user: { id: fixtureId(1), organizationId: fixtureId(2), role: "operator", organizationType: "operator",
    fullName: null, email: "operator@subscription-test.local", locale: "en" },
  gates: { mfa: true, responsibility: true }, homePath: "/dashboard",
};
const expected = { expectedAccountId: me.user.id, expectedOrganizationId: me.user.organizationId };
const root = "/api/v1/catalog/subscriptions";
const now = "2026-11-18T09:00:00.000Z", later = "2026-12-01T09:00:00.000Z";
const portal = en.portalExports, cat = en.portal.catalogue;
const chip = (label: string, value: string) => cat.removeChip.replace("{label}", cat.selectionChip.replace("{label}", label).replace("{value}", value));
// P2-09: каталог без «Показать неактивные» ищет активные и устаревшие — подписка сохраняет ту же выборку.
const full = { tier: ["tier_3"], productTier3: true, agarYear: 2026, agarStatus: "in_implementation", updateStatus: ["active", "outdated"], adata: "yes", sort: "name" };
const ACTIVE = { updateStatus: ["active", "outdated"] };
const agarChip = (label: string) => cat.removeChip.replace("{label}", label);
const overview = { total: 0, byRegion: [], byCommodityGroup: [], siteSurveyed: 0, unifiedRegister: 0,
  updateStatus: { active: 0, outdated: 0, unresponsive: 0 }, tier: { tier_1: 0, tier_2: 0 }, generatedAt: now,
  production: { products: 0, groups: [], types: [] },
  agar: { year: 2026, total: 0, counts: { under_assessment: 0, recommendations_issued: 0, in_implementation: 0, ceased: 0 } } };
const item: ExportSubscription = {
  id: fixtureId(10), name: "Qualified suppliers", filters: full as ExportSubscription["filters"], format: "xlsx",
  period: "weekly", state: "active", pauseReason: null, createdAt: now, nextRunAt: later,
};
const pageOf = (items: unknown[]) => ({ items, total: items.length, unfilteredTotal: items.length, asOf: now });

describe("SYS-07 — region of a subscription reads as a name, never as its code", () => {
  it("while the form dictionary loads, the chip uses the catalogue labels; a code is never shown", async () => {
    const waiting: ((value: Response) => void)[] = [];
    const regions = { items: [{ id: fixtureId(31), code: "KZ-ATY", name: "Atyrau Region", parentCode: null }], total: 1, page: 1, pageSize: 100 };
    stubApi({
      "GET /api/auth/me": { body: me },
      "GET /api/v1/catalog/search": { body: { items: [], total: 0, page: 1, pageSize: 25 } },
      "POST /api/v1/catalog/exports/preview": () => Response.json({ contractVersion: 2, profileCount: 0, rowCount: 0, snapshotTime: now, selectionBasis: "visible_verified_products" }),
      // The catalogue reads the region dictionary with `q=`; the form pages it with `page=` and that request hangs.
      "GET /api/v1/dictionaries/region/choices": (url) =>
        url.searchParams.has("page") ? (new Promise<Response>((resolve) => { waiting.push(resolve); }) as unknown as Response) : Response.json(regions),
    });
    const { user } = renderRoute("/catalog?region=KZ-ATY", { locale: "en" });
    await user.click(await screen.findByRole("button", { name: cat.subscribe }, { timeout: 5000 }));
    const dialog = await screen.findByRole("dialog", { name: portal.create });
    expect(within(dialog).getByRole("button", { name: chip(portal.region, "Atyrau Region") })).toBeTruthy();
    expect(dialog.textContent).not.toContain("KZ-ATY");
    for (const resolve of waiting) resolve(Response.json(regions));
  });
});

describe("P1-07 — a subscription keeps the whole catalogue search", () => {
  it("opens from a catalogue search with Tier 3, AGAR and Adata, previews and saves the same selection", async () => {
    const previews: Record<string, unknown>[] = [], writes: ReturnType<typeof createExportSubscriptionSchema.parse>[] = [];
    stubApi({
      "GET /api/auth/me": { body: me },
      "GET /api/v1/catalog/search": { body: { items: [], total: 0, page: 1, pageSize: 25 } },
      "POST /api/v1/catalog/exports/preview": (_url, init) => {
        previews.push(JSON.parse(String(init?.body)));
        return Response.json({ contractVersion: 2, profileCount: 2, rowCount: 3, snapshotTime: now, selectionBasis: "visible_verified_products" });
      },
      [`POST ${root}`]: (_url, init) => {
        writes.push(createExportSubscriptionSchema.parse(JSON.parse(String(init?.body))));
        return Response.json(item);
      },
      [`GET ${root}/workspace`]: { body: pageOf([{ ...item, groupAndType: "same-product", version: 1 }]) },
    });
    const { user } = renderRoute("/catalog?tier=tier_3&productTier3=true&agarYear=2026&agarStatus=in_implementation&adata=yes", { locale: "en" });
    const action = await screen.findByRole("button", { name: cat.subscribe }, { timeout: 5000 });
    expect(action.hasAttribute("disabled")).toBe(false);
    await user.click(action);
    const dialog = await screen.findByRole("dialog", { name: portal.create }),
      panel = within(dialog);
    // Tier 3 is one choice, as in the catalogue: company Tier 3 or a current Tier 3 product.
    expect(panel.getAllByRole("button", { name: chip(portal.tier, "Tier 3") })).toHaveLength(1);
    expect(panel.queryByRole("button", { name: new RegExp(portal.productTier3) })).toBeNull();
    expect(panel.getByRole("button", { name: chip(portal.adata, cat.adataYes) })).toBeTruthy();
    // P1-07 (ретест 04.12.2026): AGAR — одна грань «Программа AGAR» и один чип «AGAR, статус».
    expect(panel.getByRole("button", { name: agarChip(portal.agarChip.replace("{status}", portal.in_implementation)) })).toBeTruthy();
    expect(document.getElementById("subscription-agar")?.textContent).toBe(portal.in_implementation);
    expect(dialog.textContent).not.toMatch(/do not support|unavailable for exports/i);
    expect(panel.queryByLabelText(portal.agarYear)).toBeNull();
    expect(dialog.textContent).not.toContain("tier_3");
    await waitFor(() => expect(previews).toContainEqual(full));
    await panel.findByText(portal.preview.replace("{companies}", "2").replace("{rows}", "3"));
    await user.type(panel.getByLabelText(portal.subName + " *"), "Qualified suppliers");
    await user.click(panel.getByRole("button", { name: portal.save }));
    await screen.findByRole("heading", { name: portal.title });
    expect(writes).toEqual([{ ...expected, operationId: expect.any(String), groupAndType: "same-product", name: "Qualified suppliers",
      format: "xlsx", period: "weekly", filters: full }]);
    // The saved row reads with interface labels, never the stored key.
    const row = (await screen.findAllByText("Qualified suppliers"))[0]!.closest("tr, [data-mobile-card], article") as HTMLElement;
    expect(row.textContent).toContain("Tier 3");
    expect(row.textContent).not.toContain("tier_3");
    // Tier 3 products are part of «Tier 3», not a separate bare «Yes».
    expect(Array.from(row.querySelectorAll(".op06-filter-chip"), (n) => n.textContent)).not.toContain(portal.yes);
  });
  it("Tier 3 on and off sets and clears both catalogue keys; AGAR and Adata are offered in the subscription form", async () => {
    const previews: Record<string, unknown>[] = [];
    stubApi({
      "GET /api/auth/me": { body: me },
      "GET /api/v1/dashboard/overview": { body: overview },
      "GET /api/v1/catalog/search": { body: { items: [], total: 0, page: 1, pageSize: 25 } },
      "POST /api/v1/catalog/exports/preview": (_url, init) => {
        previews.push(JSON.parse(String(init?.body)));
        return Response.json({ contractVersion: 2, profileCount: 0, rowCount: 0, snapshotTime: now, selectionBasis: "visible_verified_products" });
      },
    });
    const { user } = renderRoute("/catalog?tier=tier_3&productTier3=true", { locale: "en" });
    await user.click(await screen.findByRole("button", { name: cat.subscribe }, { timeout: 5000 }));
    const panel = within(await screen.findByRole("dialog", { name: portal.create }));
    await waitFor(() => expect(previews).toContainEqual({ tier: ["tier_3"], productTier3: true, ...ACTIVE, sort: "name" }));
    await user.click(panel.getByRole("button", { name: chip(portal.tier, "Tier 3") }));
    await waitFor(() => expect(previews.at(-1)).toEqual({ ...ACTIVE, sort: "name" }));
    await user.click(panel.getByRole("button", { name: portal.tier }));
    await user.click(await screen.findByRole("checkbox", { name: "Tier 3" }));
    await waitFor(() => expect(previews.at(-1)).toEqual({ tier: ["tier_3"], productTier3: true, ...ACTIVE, sort: "name" }));
    await user.click(screen.getByRole("button", { name: en.portal.ui.done }));
    await waitFor(() => expect(screen.queryByRole("checkbox", { name: "Tier 3" })).toBeNull());
    // P1-07 (ретест 04.12.2026): «Программа AGAR» — среди основных граней, не в «Дополнительно»; год — год программы с «Обзора».
    const agar = await waitFor(() => { const el = document.getElementById("subscription-agar"); if (!el) throw new Error("no AGAR facet"); return el; });
    expect(agar.textContent).toBe(cat.unifiedAny);
    expect(previews.at(-1)).toEqual({ tier: ["tier_3"], productTier3: true, ...ACTIVE, sort: "name" });
    // «Проверка Adata» stays with the additional criteria.
    await user.click(panel.getByRole("button", { name: portal.advanced }));
    const adata = document.getElementById("subscription-adata")!;
    expect(adata.getAttribute("aria-label")).toBe(portal.adata);
    expect(adata.textContent).toBe(cat.adataAny);
  });
});

// Сверка с прототипом 07.12.2026 (OPR-03, OPR-15): `subKeys` прототипа — «Обследование площадки», «Работа с компанией» и
// «e-Ondiris» среди основных граней формы подписки, в том же порядке; условия — ключи общего фильтра каталога.
describe("subscription form offers the prototype facets survey, company activity and e-Ondiris", () => {
  it("opens the existing false registry flag as the negative e-Ondiris option, without widening it", async () => {
    let preview: Record<string, unknown> = {};
    stubApi({
      "GET /api/auth/me": { body:me }, "GET /api/v1/dashboard/overview": {body:overview},
      "GET /api/v1/catalog/search": {body:{items:[],total:0,page:1,pageSize:25}},
      "POST /api/v1/catalog/exports/preview": (_url,init) => {
        preview=JSON.parse(String(init?.body));
        return Response.json({contractVersion:2,profileCount:0,rowCount:0,snapshotTime:now,selectionBasis:"visible_verified_products"});
      }
    });
    const {user}=renderRoute("/catalog?unifiedRegister=false",{locale:"en"});
    await user.click(await screen.findByRole("button",{name:cat.subscribe}));
    const dialog=await screen.findByRole("dialog",{name:portal.create});
    await waitFor(()=>expect(preview.eondiris).toBe("no"));
    expect(within(dialog).getByRole("button",{name:chip(portal.eondiris,cat.eondirisNo)})).toBeTruthy();
    await user.click(document.querySelector<HTMLElement>('[data-fa="filter"][data-fv="subscription-eondiris"]')!);
    const choice=await screen.findByRole("checkbox",{name:cat.eondirisNo}) as HTMLInputElement;
    expect(choice.checked).toBe(true);
  });
  it("shows them in the main grid in the prototype order and saves surveyed and eondiris", async () => {
    const previews: Record<string, unknown>[] = [];
    stubApi({
      "GET /api/auth/me": { body: me },
      "GET /api/v1/dashboard/overview": { body: overview },
      "GET /api/v1/catalog/search": { body: { items: [], total: 0, page: 1, pageSize: 25 } },
      "POST /api/v1/catalog/exports/preview": (_url, init) => {
        previews.push(JSON.parse(String(init?.body)));
        return Response.json({ contractVersion: 2, profileCount: 0, rowCount: 0, snapshotTime: now, selectionBasis: "visible_verified_products" });
      },
    });
    const { user } = renderRoute("/catalog", { locale: "en" });
    await user.click(await screen.findByRole("button", { name: cat.subscribe }, { timeout: 5000 }));
    const dialog = await screen.findByRole("dialog", { name: portal.create });
    await waitFor(() => expect(document.getElementById("subscription-agar")).toBeTruthy());
    const labels = Array.from(document.querySelectorAll("#subscription-draft-facets .subscription-draft-label"), (n) => n.textContent);
    expect(labels).toEqual([portal.region, portal.group, portal.type, portal.cert, portal.surveyed, portal.tier, portal.work,
      portal.updateStatus, portal.eondiris, portal.agar]);
    const facets = within(document.getElementById("subscription-draft-facets")!);
    await user.click(facets.getByRole("button", { name: portal.surveyed }));
    await user.click(await screen.findByRole("checkbox", { name: portal.surveyDone }));
    await user.click(screen.getByRole("button", { name: en.portal.ui.done }));
    await user.click(facets.getByRole("button", { name: portal.eondiris }));
    await user.click(await screen.findByRole("checkbox", { name: cat.eondirisYes }));
    await user.click(screen.getByRole("button", { name: en.portal.ui.done }));
    await waitFor(() => expect(previews.at(-1)).toEqual({ surveyed: true, eondiris: "yes", ...ACTIVE, sort: "name" }));
    expect(within(dialog).getByRole("button", { name: chip(portal.surveyed, portal.surveyDone) })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: chip(portal.eondiris, cat.eondirisYes) })).toBeTruthy();
    // Both values of a yes/no facet mean no condition, as in the prototype filter.
    await user.click(document.querySelector<HTMLElement>('[data-fa="filter"][data-fv="subscription-eondiris"]')!);
    await user.click(await screen.findByRole("checkbox", { name: cat.eondirisNo }));
    await user.click(screen.getByRole("button", { name: en.portal.ui.done }));
    await waitFor(() => expect(previews.at(-1)).toEqual({ surveyed: true, ...ACTIVE, sort: "name" }));
  });
});
