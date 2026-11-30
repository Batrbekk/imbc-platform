// Решение владельца 30.11.2026: Tier компании выбирает эксперт IMBC вручную (прототип `sme.js manageStatus`,
// `companyMenuItems`); сервер проверяет право tier.edit и пишет аудит (GEN-08).
import { computeBinCheckDigit, type InternalCatalogPage, type Role } from "@imbc/contracts";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CompanyRowMenu } from "@/features/catalogue/catalogue-cells";
import { SmeJournalPage } from "@/features/portal-diligence/journal";
import { TierChangePanel } from "@/features/profile-tier/tier-change-panel";

import en from "../messages/en.json";
import kk from "../messages/kk.json";
import ru from "../messages/ru.json";
import { problem, stubApi } from "./support/api";
import { mockSmallScreen } from "./support/media";
import { renderRoute } from "./support/render";

const PROFILE = "00000000-0000-4000-8000-0000000000a1";
const BIN = "00423000001" + computeBinCheckDigit("00423000001");
const NAME = "Синтетический завод";
const ME = {
  user: {
    id: "00000000-0000-4000-8000-0000000000b1",
    organizationId: "00000000-0000-4000-8000-0000000000b2",
    organizationType: "imbc",
    role: "expert",
    email: "tier@fixture.local",
    locale: "en",
    fullName: null,
  },
  gates: { mfa: true, responsibility: true },
  homePath: "/imbc/overview",
};
const ROW: InternalCatalogPage["items"][number] = {
  view: "internal",
  profileId: PROFILE,
  bin: BIN,
  nameRu: NAME,
  nameEn: null,
  region: "KZ-ATY",
  regions: ["KZ-ATY"],
  commodityGroups: ["A"],
  mainTnved: null,
  certificateTypes: [],
  siteSurveyed: false,
  tier: "tier_2",
  verifiedAt: "2026-11-20T10:00:00.000Z",
  updateStatus: "active",
  pendingChanges: false,
  worksWithCount: 0,
  profileStatus: "verified",
  published: true,
};
const tierLabel = en.portal.catalogue.tier;

afterEach(cleanup);

describe("«Изменить Tier» — панель эксперта IMBC", () => {
  it("радио Tier 1/2/3, eyebrow — компания, «Сохранить» шлёт PUT и закрывает панель", async () => {
    mockSmallScreen(false);
    const put = vi.fn((_: URL, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body))).toEqual({ tier: "tier_3" });
      return Response.json({ profileId: PROFILE, tier: "tier_3", selected: "tier_3", surveyFloor: true, changedAt: "2026-11-30T05:00:00.000Z" });
    });
    stubApi({ [`PUT /api/v1/profiles/${PROFILE}/tier`]: put });
    const onClose = vi.fn(), onSaved = vi.fn();
    const { user } = renderRoute("/", {
      locale: "en",
      routes: [{ path: "/", element: <TierChangePanel open profileId={PROFILE} companyName={NAME} current="tier_2" surveyed onClose={onClose} onSaved={onSaved} /> }],
    });
    const panel = within(await screen.findByRole("dialog", { name: en.smeTier.title }));
    expect(panel.getByText(NAME)).toBeTruthy();
    expect(panel.getAllByRole("radio").map((radio) => radio.closest("label")?.textContent)).toEqual([tierLabel.tier_1, tierLabel.tier_2, tierLabel.tier_3]);
    expect(panel.getByRole("radio", { name: tierLabel.tier_2 })).toHaveProperty("checked", true);
    // Подсказка тестировщику: действующее обследование держит уровень не ниже Tier 2 (РЗ-02).
    expect(panel.getByText(en.smeTier.surveyFloor)).toBeTruthy();
    await user.click(panel.getByRole("radio", { name: tierLabel.tier_3 }));
    await user.click(panel.getByRole("button", { name: en.smeTier.save }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(put).toHaveBeenCalledTimes(1);
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ tier: "tier_3" }));
  });

  it("отказ сервера (403) остаётся в панели с понятной причиной; на телефоне панели нет", async () => {
    mockSmallScreen(false);
    stubApi({ [`PUT /api/v1/profiles/${PROFILE}/tier`]: problem(403, "forbidden") });
    const onClose = vi.fn();
    const { user } = renderRoute("/", {
      locale: "ru",
      routes: [{ path: "/", element: <TierChangePanel open profileId={PROFILE} companyName={NAME} current={null} onClose={onClose} /> }],
    });
    const panel = within(await screen.findByRole("dialog", { name: ru.smeTier.title }));
    expect(panel.getByRole("radio", { name: ru.portal.catalogue.tier.tier_1 })).toHaveProperty("checked", true);
    expect(panel.queryByText(ru.smeTier.surveyFloor)).toBeNull();
    await user.click(panel.getByRole("button", { name: ru.smeTier.save }));
    expect((await panel.findByRole("alert")).textContent).toBe(ru.smeTier.forbidden);
    expect(onClose).not.toHaveBeenCalled();
    cleanup();
    mockSmallScreen(true);
    renderRoute("/", { locale: "kk", routes: [{ path: "/", element: <TierChangePanel open profileId={PROFILE} companyName={NAME} current={null} onClose={onClose} /> }] });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByRole("dialog", { name: kk.smeTier.title })).toBeNull();
  });
});

describe("меню ⋯ строки каталога у эксперта (прототип sme.js companyMenuItems)", () => {
  const menu = (role: Role, small: boolean, row = ROW) =>
    renderRoute("/catalog", {
      locale: "en",
      routes: [
        { path: "/catalog", element: <CompanyRowMenu row={row} search="?region=KZ-ATY" role={role} small={small} /> },
        { path: "/imbc/due-diligence", element: <SmeJournalPage /> },
      ],
    });
  const open = async (user: ReturnType<typeof menu>["user"]) => {
    await user.click(await screen.findByRole("button", { name: new RegExp(NAME) }));
    return within(await screen.findByRole("menu"));
  };

  it("эксперт на компьютере: «Провести Due Diligence» и «Изменить Tier»; Tier открывает панель с текущим уровнем", async () => {
    mockSmallScreen(false);
    stubApi({});
    const { user } = menu("expert", false);
    const items = await open(user);
    expect(items.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      en.portal.ui.rowActions.profile,
      en.smeTier.ddAction,
      en.smeTier.title,
    ]);
    await user.click(items.getByRole("menuitem", { name: en.smeTier.title }));
    const panel = within(await screen.findByRole("dialog", { name: en.smeTier.title }));
    expect(panel.getByRole("radio", { name: tierLabel.tier_2 })).toHaveProperty("checked", true);
  });

  it("у неопубликованного профиля «Изменить Tier» недоступен с причиной", async () => {
    mockSmallScreen(false);
    stubApi({});
    const { user } = menu("expert", false, { ...ROW, profileStatus: "under_review", published: false, tier: null, verifiedAt: null });
    const items = await open(user);
    const tier = items.getByRole("menuitem", { name: new RegExp(en.smeTier.title) });
    expect(tier.hasAttribute("disabled")).toBe(true);
    expect(tier.textContent).toContain(en.smeTier.notVerified);
  });

  it.each([["expert", true], ["operator", false], ["observer", false], ["director", false]] as const)(
    "%s (телефон: %s) не видит пунктов эксперта",
    async (role, small) => {
      mockSmallScreen(small);
      stubApi({});
      const { user } = menu(role, small);
      const items = await open(user);
      expect(items.queryByRole("menuitem", { name: en.smeTier.title })).toBeNull();
      expect(items.queryByRole("menuitem", { name: en.smeTier.ddAction })).toBeNull();
    },
  );

  it("«Провести Due Diligence» открывает «Запросить проверку» с выбранной компанией (без данных в адресе)", async () => {
    mockSmallScreen(false);
    const post = vi.fn((_: URL, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body))).toEqual({ selection: { mode: "profile", profileId: PROFILE }, basis: "Synthetic basis" });
      return Response.json({ id: PROFILE, bin: BIN, companyName: NAME, profileId: PROFILE, state: "queued", reportId: null, checkedAt: null,
        risk: null, initiator: "imbc", expertName: null, startedAt: "2026-11-30T05:00:00Z", failure: null, basis: "Synthetic basis", threadId: null, report: null });
    });
    stubApi({
      "GET /api/auth/me": { body: ME },
      "GET /api/v1/portal-diligence/journal": { body: { items: [], total: 0, limit: 25, offset: 0, summary: { reports: 0, lowRisk: 0, otherRisk: 0, pendingRequests: 0 } } },
      "GET /api/v1/portal-diligence/journal/companies": { body: { items: [] } },
      "POST /api/v1/portal-diligence/journal": post,
    });
    const { user, router } = menu("expert", false);
    const items = await open(user);
    await user.click(items.getByRole("menuitem", { name: en.smeTier.ddAction }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/imbc/due-diligence"));
    expect(router.state.location.search).toBe("?new=1");
    const panel = within(await screen.findByRole("dialog"));
    expect((panel.getByLabelText("Company") as HTMLInputElement).value).toBe(NAME);
    expect(panel.getByText(BIN)).toBeTruthy();
    await user.type(panel.getByLabelText("Reason / comment"), "Synthetic basis");
    await user.click(panel.getByRole("button", { name: "Run Adata check" }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  });
});
