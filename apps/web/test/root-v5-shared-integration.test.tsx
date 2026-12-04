import type { CompanyPage, Locale } from "@imbc/contracts";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { meKey } from "@/lib/session";
import en from "../messages/en.json";
import ru from "../messages/ru.json";
import kk from "../messages/kk.json";
import { stubApi } from "./support/api";
import { renderRoute } from "./support/render";
import { setup, PROFILE, PRODUCT, URL, me, uuid, TIME } from "./support/agar-cdp";
import { stubLps } from "./support/lps";
const messages = { en, ru, kk };
const company: CompanyPage = {
  profileId: PROFILE, bin: "240100000001", nameEn: "Combined module company", nameRu: "Компания объединённых модулей",
  region: "KZ-ATY", commodityGroups: [], tnvedCodes: [], mainTnved: null, headcountTotal: null, certificates: [],
  siteSurveyed: false, tier: "tier_1", unifiedRegister: false, worksWithCount: 0, updateStatus: "active", pendingChanges: false,
  verifiedAt: TIME, companyPhone: null, companyEmail: null, focalPoint: null, siteSurvey: null,
  tier3Products: [{ productLineIdentityId: PRODUCT, nameEn: "Permitted operator product", nameRu: "Разрешённый продукт оператора" }],
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const notes = { items: [], hasMore: false };
describe("Root v5 shared routes, company actions and role navigation compose together", () => {
  it.each(["en", "ru", "kk"] as const)("normal company→Notes→company→AGAR lazy routes keep both actions and translated scopes in %s", async (locale: Locale) => {
    const t = messages[locale], { user, router } = setup({ whole: true, locale, entry: `/companies/${PROFILE}`, overrides: {
      [`GET /api/v1/catalog/companies/${PROFILE}`]: { body: company },
      // Owner's decision 30.11.2026: operator notes are read on the IMBC records page of «Работа с компанией».
      [`GET /api/v1/profiles/${PROFILE}/operator-activity?kind=note&offset=0`]: { body: notes },
    } });
    const name = locale === "en" ? company.nameEn : company.nameRu;
    await screen.findByRole("heading", { level: 1, name });
    expect(screen.getByRole("link", { name: t.agarCdp.open }).getAttribute("href")).toBe(URL);
    await user.click(screen.getByRole("link", { name: t.operatorNotes.title }));
    await screen.findByRole("heading", { level: 1, name: t.privateWork.staff.pageNote });
    await screen.findByText(t.privateWork.staff.empty);
    await user.click(screen.getByRole("link", { name: t.privateWork.staff.backCompany }));
    await screen.findByRole("heading", { level: 1, name });
    expect(screen.getByRole("link", { name: t.operatorNotes.title })).toBeTruthy();
    await user.click(screen.getByRole("link", { name: t.agarCdp.open }));
    await screen.findByText(t.agarCdp.privateHint);
    expect(router.state.location.pathname).toBe(URL);
  });
  it("operator's normal menu opens only the public projects projection, without staff AGAR or a link to the earlier notes page", async () => {
    const id = uuid(1900), ref = { id: uuid(1901), code: "planning", names: { en: "Planning", ru: "Планирование", kk: "Жоспарлау" } };
    const entry = { id, company: { id: uuid(1902), name: "Permitted localization company" }, scopeDescription: "Permitted scope",
      status: ref, commodityGroups: [], regions: [], plannedLaunch: "TBD", lastUpdatedOn: null,
      potential: "high", manufacturerProfileId: null, commodityTypes: [] };
    const calls = stubApi({
      "GET /api/auth/me": { body: me("operator") }, [`GET /api/v1/catalog/companies/${PROFILE}`]: { body: company },
      "GET /api/v1/lps/operator/projects": { body: { total: 1, offset: 0, limit: 50, items: [entry] } },
      "GET /api/v1/lps/operator/projects/overview": { body: { totalEntries: 1, totalCompanies: 1, statuses: [{ reference: ref, count: 1 }], commodityGroups: [{ reference: null, count: 1 }], regions: [{ reference: null, count: 1 }],
        commodityTypes: [{ reference: null, count: 1 }], potentialByStatus: [{ statusId: ref.id, potential: "high", count: 1 }] } },
    });
    const { user, router } = renderRoute(`/companies/${PROFILE}`, { locale: "en" });
    await screen.findByRole("heading", { level: 1, name: company.nameEn });
    expect(await screen.findByText("Permitted operator product")).toBeTruthy();
    expect(screen.queryByRole("link", { name: en.agarCdp.open })).toBeNull();
    // Owner's decision 30.11.2026: the operator's notes are in «Работа с компанией»; no link to the earlier page.
    expect(screen.queryByRole("link", { name: en.operatorNotes.title })).toBeNull();
    await user.click(screen.getByRole("link", { name: en.portal.shell.localization }));
    await screen.findByText(entry.company.name); expect(router.state.location.pathname).toBe("/lps/operator");
    expect(within(screen.getByRole("table")).getAllByRole("columnheader")).toHaveLength(8);
    expect(calls.mock.calls.some(([url]) => /^\/api\/v1\/lps\/(entries|companies|dashboard)(?:[/?]|$)/.test(String(url)))).toBe(false);
    expect(screen.queryByRole("button", { name: en.lps.newEntry })).toBeNull();
  });
  it("observer never reveals cached operator descriptors or private module actions", async () => {
    stubApi({ "GET /api/auth/me": { body: me("operator") }, [`GET /api/v1/catalog/companies/${PROFILE}`]: { body: company } });
    const { queryClient } = renderRoute(`/companies/${PROFILE}`, { locale: "en" }); await screen.findByRole("heading", { level: 1, name: company.nameEn });
    await screen.findByText("Permitted operator product");
    await act(() => queryClient.setQueryData(meKey, me("observer")));
    await waitFor(() => expect(screen.queryByText("Permitted operator product")).toBeNull());
    expect(screen.queryByRole("link", { name: en.agarCdp.open })).toBeNull();
    expect(screen.queryByRole("link", { name: en.operatorNotes.title })).toBeNull();
    expect(screen.getByRole("link", { name: en.portal.shell.localization }).getAttribute("href")).toBe("/lps");
    expect(screen.queryByRole("link", { name: en.lps.companies })).toBeNull();
  });
  it("administrator opens the full-staff LPS archive and the normal companies editor; «Localization» is a menu item", async () => {
    stubLps("administrator"); const { user } = renderRoute("/lps?archive=1", { locale: "en" }); await screen.findByRole("table");
    // Замечание IMBC 03.12.2026: проекты по локализации — пункт меню администратора; архив реестра открыт по адресу.
    expect(document.querySelector('#desktop-role-nav a[href="/lps"]')?.textContent).toBe(en.portal.shell.localizationShort); await user.click(screen.getByRole("link", { name: en.lps.companies })); await screen.findByRole("heading", { level: 1, name: en.lps.companies }); expect(await screen.findByRole("button", { name: en.lps.newCompany })).toBeTruthy();
  });
  it("actual merged AGAR route handle preserves dirty editor through whole AppShell Me503 until scoped Retry", async () => {
    let unavailable = false;
    const { user, queryClient } = setup({ whole: true, overrides: { "GET /api/auth/me": () => unavailable ? json({ code: "busy" }, 503) : json(me("expert")) } });
    await user.click((await screen.findAllByRole("button", { name: en.agarCdp.openRecord }))[0]);
    const editor = await screen.findByRole("region", { name: en.agarCdp.editor });
    fireEvent.change(within(editor).getByRole("textbox", { name: en.agarCdp.comment }), { target: { value: "Dirty whole-shell intent" } });
    unavailable = true; await act(() => queryClient.invalidateQueries({ queryKey: meKey }));
    await screen.findByText(en.agarCdp.draftPreserved); expect(screen.queryByRole("textbox")).toBeNull();
    unavailable = false; await user.click(screen.getByRole("button", { name: en.agarCdp.retry }));
    await waitFor(() => expect(screen.getByRole("textbox", { name: en.agarCdp.comment })).toHaveProperty("value", "Dirty whole-shell intent"));
  });
});
