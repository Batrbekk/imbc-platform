// Панель фильтров каталога OP-02: селекты, чипы, «Ещё фильтры», переключатель, шторка на телефоне (OPR-02, OPR-03, OPR-04, OPR-05, NFR-14).
import type { CatalogItem, CatalogPage, Dashboard } from "@imbc/contracts";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, type Mock, onTestFinished, vi } from "vitest";

import {
  advancedCount, catalogueFilterCount, catalogueInactiveShown, EMPTY_ADVANCED, EMPTY_FILTERS, toggleCatalogueInactive, withActivityDefault,
} from "@/features/catalogue/catalogue-filters";
import type { CatalogueFilters } from "@/lib/catalog-params";
import type { Me } from "@/lib/session";
import { dismissAllToasts } from "@/portal/ui/toast-store";

import en from "../messages/en.json";
import { stubApi } from "./support/api";
import { mockSmallScreen } from "./support/media";
import { renderRoute as render } from "./support/render";

const renderRoute = (entry: string) => render(entry, { locale: "en" });

vi.mock("@/lib/leave-app", () => ({ leaveApp: vi.fn(), reloadApp: vi.fn() }));

afterEach(() => {
  vi.clearAllMocks();
  toast.dismiss();
  // Уведомления набора портала тоже живут в модуле: не переносим их в следующий тест.
  dismissAllToasts();
});

const OPERATOR: Me = {
  user: {
    id: "00000000-0000-4000-8000-000000000001",
    email: "operator@operator.local",
    fullName: "Оператор",
    role: "operator",
    organizationId: "00000000-0000-4000-8000-000000000002",
    organizationType: "operator",
    locale: "en",
  },
  gates: { mfa: true, responsibility: true },
  homePath: "/dashboard",
  otpDelivery: "email",
};

const ITEM: CatalogItem = {
  profileId: "00000000-0000-4000-8000-000000000010",
  bin: "980540000384",
  nameEn: "Steel LLP",
  nameRu: "ТОО Сталь",
  region: "KZ-ATY",
  commodityGroups: ["A"],
  mainTnved: "7208",
  certificateTypes: [],
  siteSurveyed: false,
  tier: "tier_1",
  verifiedAt: "2026-11-11T20:00:00Z",
  updateStatus: "active",
  pendingChanges: false,
  worksWithCount: 0,
};

const DASHBOARD: Dashboard = {
  total: 1,
  byRegion: [{ region: "KZ-ATY", count: 1 }],
  byCommodityGroup: [],
  siteSurveyed: 0,
  unifiedRegister: 0,
  updateStatus: { active: 0, outdated: 0, unresponsive: 0 },
  tier: { tier_1: 1, tier_2: 0 },
  generatedAt: "2026-11-11T10:00:00Z",
};

const CERTIFICATES = {
  items: [
    { id: "00000000-0000-4000-8000-000000000041", code: "ISO 9001", name: "ISO 9001", parentCode: null },
    { id: "00000000-0000-4000-8000-000000000042", code: "API", name: "API", parentCode: null },
    { id: "00000000-0000-4000-8000-000000000043", code: "ASME", name: "ASME", parentCode: null },
  ],
  total: 3,
  page: 1,
  pageSize: 100,
};

function stubCatalog() {
  return stubApi({
    "GET /api/auth/me": { body: OPERATOR },
    "GET /api/v1/catalog/search": () =>
      Response.json({ items: [ITEM], total: 1, page: 1, pageSize: 20 } satisfies CatalogPage),
    "GET /api/v1/dashboard": { body: DASHBOARD },
    "GET /api/v1/dictionaries/certificate_type/choices": { body: CERTIFICATES },
  });
}

const searches = (api: Mock<typeof fetch>) =>
  api.mock.calls.map(([url]) => String(url)).filter((url) => url.startsWith("/api/v1/catalog/search"));

const text = en.portal.catalogue;
const param = (search: string, key: string) => new URLSearchParams(search).get(key);
/**
 * Записи истории, которые пишет nuqs (его `replaceState` несёт маркер вторым аргументом, у `renderRoute` он пуст).
 * Счёт `history.length` в jsdom общий для файла и зависит от прежних тестов, поэтому считаем вызовы.
 */
function historyWrites() {
  const push = vi.spyOn(window.history, "pushState");
  const replace = vi.spyOn(window.history, "replaceState");
  onTestFinished(() => {
    push.mockRestore();
    replace.mockRestore();
  });
  const search = (call: unknown[]) => new URL(String(call[2]), window.location.origin).search;
  return {
    pushes: () => push.mock.calls.map(search),
    replaces: () => replace.mock.calls.filter((call) => call[1] !== "").map(search),
  };
}
const chips = () => [...document.querySelectorAll<HTMLElement>(".catalogue-selection-chips .catalogue-extra-condition")];
const more = () => document.getElementById("catalogue-more-button") as HTMLButtonElement;
const collapse = () => document.getElementById("catalogue-advanced-collapse") as HTMLElement;

describe("фильтры каталога OP-02 (OPR-02, OPR-04)", () => {
  // Сверка с прототипом 07.12.2026: «Регион не указан» — вариант фильтра, когда в каталоге есть такие компании.
  it.each(["operator", "observer"] as const)("offers «Region Unspecified» for the %s's allowed population and sends the reserved value", async (role) => {
    const api = stubApi({
      "GET /api/auth/me": { body: { ...OPERATOR, user: { ...OPERATOR.user, role, organizationType: role } } },
      "GET /api/v1/catalog/search": () => Response.json({ items: [ITEM], total: 1, page: 1, pageSize: 20 } satisfies CatalogPage),
      "GET /api/v1/dashboard": { body: role === "observer" ? DASHBOARD : { ...DASHBOARD, unknownRegionCount: 2 } },
      "GET /api/v1/dashboard/overview": req => Response.json({
        ...DASHBOARD, unknownRegionCount: req.searchParams.get("register") === "published" ? 2 : 0,
      }),
    });
    const { user } = renderRoute("/catalog");
    await user.click(await screen.findByRole("button", { name: text.region }, { timeout: 4_000 }));
    await user.click(await screen.findByRole("checkbox", { name: text.regionUnspecified }));
    await waitFor(() => expect(new URL(searches(api).at(-1)!, window.location.origin).searchParams.get("region")).toBe("none"));
  });
  it("keeps private activity and the public confirmed count as independent facets", async () => {
    const api = stubCatalog();
    const { router, user } = renderRoute("/catalog?work=notes&worksWith=2");
    const lastFilters = () => new URL(searches(api).at(-1) ?? "", window.location.origin).searchParams;

    // The first route loads the cabinet and checks access before it can issue a catalogue request.
    await waitFor(() => {
      expect(lastFilters().get("work")).toBe("notes");
      expect(lastFilters().get("worksWith")).toBe("2");
    }, { timeout: 4_000 });
    await user.click(await screen.findByRole("button", { name: "Company activity: Notes" }));
    await user.click(await screen.findByRole("checkbox", { name: "Visits" }));

    await waitFor(() => {
      for (const params of [lastFilters(), new URLSearchParams(router.state.location.search)]) {
        expect(params.get("work")?.split(",").sort()).toEqual(["notes", "visits"]);
        expect(params.get("worksWith")).toBe("2");
      }
    });
  });
  it("несколько сертификатов из адреса — чипы, селект заменяет их одним", async () => {
    const api = stubCatalog();
    const { router, user } = renderRoute("/catalog?cert=ISO%209001,API");

    await waitFor(() => expect(chips()).toHaveLength(2));
    expect(chips().map((chip) => chip.textContent)).toEqual([`${text.certificate}: ISO 9001`, `${text.certificate}: API`]);
    const api2 = chips()[1]!;
    expect(api2.getAttribute("data-fa")).toBe("catalogue-clear-extra");
    expect(api2.getAttribute("aria-label")).toBe(text.removeChip.replace("{label}", `${text.certificate}: API`));
    expect(api2.querySelector("i.ph-x")).toBeTruthy();
    // Запрос по-прежнему содержит оба значения.
    await waitFor(() =>
      expect(new URL(searches(api).at(-1)!, window.location.origin).searchParams.get("cert")).toBe("ISO 9001,API"),
    );

    await user.click(api2);
    await waitFor(() => expect(param(router.state.location.search, "cert")).toBe("ISO 9001"));
    // Одно значение — уже селект, не чип.
    expect(chips()).toHaveLength(0);

    // Два значения снова, затем выбор в селекте заменяет их одним.
    await router.navigate("/catalog?cert=ISO%209001,API");
    await waitFor(() => expect(chips()).toHaveLength(2));
    await user.click(screen.getByRole("button", { name: text.certificate }));
    await user.click(await screen.findByRole("option", { name: "ASME" }));
    await waitFor(() => expect(param(router.state.location.search, "cert")).toBe("ASME"));
    expect(chips()).toHaveLength(0);
    expect(screen.getByRole("button", { name: `${text.certificate}: ASME` })).toBeTruthy();
  });

  it("несколько уровней из адреса — чипы, селект заменяет их одним", async () => {
    stubCatalog();
    const { router, user } = renderRoute("/catalog?tier=tier_1,tier_2");

    await waitFor(() => expect(chips()).toHaveLength(2));
    expect(chips().map((chip) => chip.textContent)).toEqual([
      `${text.tierLabel}: ${text.tier.tier_1}`,
      `${text.tierLabel}: ${text.tier.tier_2}`,
    ]);
    await user.click(chips()[0]!);
    await waitFor(() => expect(router.state.location.search).toBe("?tier=tier_2"));

    await router.navigate("/catalog?tier=tier_1,tier_2");
    await waitFor(() => expect(chips()).toHaveLength(2));
    await user.click(screen.getByRole("button", { name: text.tierLabel }));
    await user.click(await screen.findByRole("option", { name: text.tier.tier_1 }));
    await waitFor(() => expect(router.state.location.search).toBe("?tier=tier_1"));
    expect(chips()).toHaveLength(0);
  });

  it("сертификат из адреса, которого нет в справочнике, остаётся виден в селекте", async () => {
    stubCatalog();
    renderRoute("/catalog?cert=UNKNOWN-1");
    expect(await screen.findByRole("button", { name: `${text.certificate}: UNKNOWN-1` })).toBeTruthy();
  });

  it("Сотрудничество: has/no/any ↔ worksWith; чужой набор — селект без значения, точное число в поле ниже", async () => {
    stubCatalog();
    const { router, user } = renderRoute("/catalog");
    await user.click(await screen.findByRole("button", { name: new RegExp(`^${text.more}`) }));

    const choose = async (option: string) => {
      await user.click(screen.getByRole("button", { name: new RegExp(`^${text.cooperation}`) }));
      await user.click(await screen.findByRole("option", { name: option }));
    };
    await choose(text.cooperationHas);
    await waitFor(() => expect(param(router.state.location.search, "worksWith")).toBe("1,2,3"));
    await choose(text.cooperationNo);
    await waitFor(() => expect(param(router.state.location.search, "worksWith")).toBe("0"));
    await choose(text.cooperationAny);
    await waitFor(() => expect(router.state.location.search).toBe(""));

    await router.navigate("/catalog?worksWith=2");
    // Селект без значения: только подпись поля. CAT-01: отдельного поля точного числа нет — условие старой ссылки
    // видно чипом «Другие условия выборки» и снимается им.
    const chip = await screen.findByRole("button", { name: `${text.removeChip.replace("{label}", `${en.catalog.filters.worksWith}: 2 of 3`)}` });
    const select = screen.getByRole("button", { name: text.cooperation });
    expect(select.getAttribute("data-fa")).toBe("choice-open");
    await user.click(chip);
    await waitFor(() => expect(router.state.location.search).toBe(""));
  });

  it("P2-09: «Показать неактивные» по умолчанию выключен — только активные; включённый — вся база, выключение возвращает активные", async () => {
    const api = stubCatalog();
    const { router, user } = renderRoute("/catalog");

    const toggle = await screen.findByRole("switch", { name: text.inactive });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(toggle.getAttribute("data-fa")).toBe("catalogue-inactive");
    expect(toggle.classList.contains("catalogue-switch")).toBe(true);
    expect(toggle.querySelector(".catalogue-switch-thumb")).toBeTruthy();
    // Без параметра в адресе — только активные и устаревшие (прототип: `m.status !== 'unresponsive'`).
    await waitFor(() => expect(searches(api)).toEqual(["/api/v1/catalog/search?updateStatus=active,outdated&sort=recommended&pageSize=20"]));
    expect(router.state.location.search).toBe("");
    // Выключенный переключатель — не фильтр: «Сбросить» неактивна, «Ещё фильтры» без счётчика.
    expect(more().getAttribute("data-extra-count")).toBe("0");

    await user.click(toggle);
    await waitFor(() => expect(router.state.location.search).toBe("?updateStatus=active,outdated,unresponsive"));
    expect(screen.getByRole("switch", { name: text.inactive }).getAttribute("aria-checked")).toBe("true");
    // Включённый — вся разрешённая база: без ограничения по актуальности в запросе.
    await waitFor(() => expect(searches(api).at(-1)).toBe("/api/v1/catalog/search?sort=recommended&pageSize=20"));
    expect(more().getAttribute("data-extra-count")).toBe("0");
    expect(collapse().hasAttribute("inert")).toBe(true);

    await user.click(screen.getByRole("switch", { name: text.inactive }));
    await waitFor(() => expect(router.state.location.search).toBe(""));
    expect(screen.getByRole("switch", { name: text.inactive }).getAttribute("aria-checked")).toBe("false");
    await waitFor(() => expect(searches(api).at(-1)).toBe("/api/v1/catalog/search?updateStatus=active,outdated&sort=recommended&pageSize=20"));

    // Старые ссылки: прежнее «выкл» (`active,outdated`) — выключен; набор без unresponsive — выключен, с ним — включён.
    await router.navigate("/catalog?updateStatus=active,outdated");
    await waitFor(() => expect(screen.getByRole("switch", { name: text.inactive }).getAttribute("aria-checked")).toBe("false"));
    await router.navigate("/catalog?updateStatus=outdated");
    await waitFor(() => expect(screen.getByRole("switch", { name: text.inactive }).getAttribute("aria-checked")).toBe("false"));
    await waitFor(() => expect(searches(api).at(-1)).toBe("/api/v1/catalog/search?updateStatus=outdated&sort=recommended&pageSize=20"));
    await router.navigate("/catalog?updateStatus=unresponsive");
    await waitFor(() => expect(screen.getByRole("switch", { name: text.inactive }).getAttribute("aria-checked")).toBe("true"));
  });

  it("P2-09: положение переключателя переживает перезагрузку — тот же адрес, тот же запрос", async () => {
    const api = stubCatalog();
    renderRoute("/catalog?region=KZ-ATY&updateStatus=active,outdated,unresponsive&page=2");
    const toggle = await screen.findByRole("switch", { name: text.inactive });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await waitFor(() => expect(searches(api)).toEqual(["/api/v1/catalog/search?region=KZ-ATY&sort=recommended&page=2&pageSize=20"]));
  });

  it("P2-09: набор актуальности из старой ссылки — чип «Другие условия выборки»; снятие сохраняет положение переключателя", async () => {
    stubCatalog();
    const { router, user } = renderRoute("/catalog?updateStatus=active,unresponsive");
    await screen.findByRole("button", { name: new RegExp(`^${text.less}`) });
    expect(screen.getByRole("switch", { name: text.inactive }).getAttribute("aria-checked")).toBe("true");
    expect(more().getAttribute("data-extra-count")).toBe("1");
    const summary = within(collapse()).getByText(text.otherConditions).closest("[data-catalogue-extra-summary]") as HTMLElement;
    await user.click(within(summary).getByRole("button", { name: text.removeChip.replace("{label}", `${en.catalog.filters.updateStatus}: ${en.catalog.status.active}, ${en.catalog.status.unresponsive}`) }));
    await waitFor(() => expect(router.state.location.search).toBe("?updateStatus=active,outdated,unresponsive"));
    expect(screen.getByRole("switch", { name: text.inactive }).getAttribute("aria-checked")).toBe("true");
    expect(document.querySelector("[data-catalogue-extra-summary]")).toBeNull();
  });

  it("«Дата проверки IMBC» пишет обе границы", async () => {
    const api = stubCatalog();
    const { router, user } = renderRoute("/catalog");
    await user.click(await screen.findByRole("button", { name: new RegExp(`^${text.more}`) }));

    const verified = document.getElementById("catalogue-verified-on") as HTMLInputElement;
    expect(verified.type).toBe("date");
    fireEvent.change(verified, { target: { value: "2026-11-12" } });

    await waitFor(() => expect(param(router.state.location.search, "verifiedFrom")).toBe("2026-11-12"));
    expect(param(router.state.location.search, "verifiedTo")).toBe("2026-11-12");
    await waitFor(() =>
      expect(searches(api).at(-1)).toBe("/api/v1/catalog/search?verifiedFrom=2026-11-12&verifiedTo=2026-11-12&updateStatus=active,outdated&sort=recommended&pageSize=20"),
    );
    // Границы разные (старая ссылка) — поле даты пусто; CAT-01: полей «с» и «по» нет, границы — чипы «Другие условия выборки».
    await router.navigate("/catalog?verifiedFrom=2026-11-01&verifiedTo=2026-11-12");
    await waitFor(() => expect((document.getElementById("catalogue-verified-on") as HTMLInputElement).value).toBe(""));
    expect(screen.queryByLabelText(en.catalog.filters.verifiedFrom)).toBeNull();
    const summary = document.querySelector("[data-catalogue-extra-summary]") as HTMLElement;
    expect(within(summary).getAllByRole("button").map((chip) => chip.textContent)).toEqual([
      `${en.catalog.filters.verifiedFrom}: 01.11.2026`, `${en.catalog.filters.verifiedTo}: 12.11.2026`,
    ]);
  });

  it("численность «до» с отрицательным числом — ошибка поля, адрес не меняется", async () => {
    const api = stubCatalog();
    const { router, user } = renderRoute("/catalog?region=KZ-ATY");
    await user.click(await screen.findByRole("button", { name: new RegExp(`^${text.more}`) }));
    await waitFor(() => expect(searches(api)).toHaveLength(1));

    const field = document.getElementById("catalogue-headcount-max") as HTMLInputElement;
    const error = field.closest(".catalogue-advanced-field")!.querySelector("[data-advanced-error]")!;
    expect(error.getAttribute("role")).toBe("status");
    expect(error.textContent).toBe("");
    fireEvent.change(field, { target: { value: "-5" } });

    expect(error.textContent).toBe(text.headcountError);
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(field.value).toBe("-5");
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(router.state.location.search).toBe("?region=KZ-ATY");
    expect(searches(api)).toHaveLength(1);

    fireEvent.change(field, { target: { value: "7" } });
    await waitFor(() => expect(param(router.state.location.search, "headcountMax")).toBe("7"));
    expect(error.textContent).toBe("");
    expect(field.getAttribute("aria-invalid")).not.toBe("true");
  });

  it("«Ещё фильтры»: счётчик, aria-expanded, inert закрытой панели", async () => {
    stubCatalog();
    const { router, user } = renderRoute("/catalog");

    await screen.findByRole("button", { name: new RegExp(`^${text.more}`) });
    expect(more().getAttribute("aria-controls")).toBe("catalogue-advanced-collapse");
    expect(more().getAttribute("aria-expanded")).toBe("false");
    expect(more().getAttribute("data-fa")).toBe("catalogue-more");
    expect(more().getAttribute("data-extra-count")).toBe("0");
    expect(more().querySelector(".filter-count-badge")).toBeNull();
    expect(collapse().hasAttribute("inert")).toBe(true);
    expect(collapse().getAttribute("aria-hidden")).toBe("true");
    expect(collapse().getAttribute("data-open")).toBe("false");
    expect(collapse().querySelector("#catalogue-advanced-panel")?.getAttribute("role")).toBe("group");

    await user.click(more());
    expect(more().getAttribute("aria-expanded")).toBe("true");
    expect(more().textContent).toContain(text.less);
    expect(collapse().hasAttribute("inert")).toBe(false);
    expect(collapse().getAttribute("aria-hidden")).toBe("false");
    expect(collapse().getAttribute("data-open")).toBe("true");

    await user.type(document.getElementById("catalogue-kpved-prefix")!, "7.1");
    await waitFor(() => expect(router.state.location.search).toBe("?kpved=7.1"));
    expect(more().getAttribute("data-extra-count")).toBe("1");
    expect(more().querySelector(".filter-count-badge")?.textContent).toBe("1");
    expect(more().getAttribute("title")).toBe(text.selectionChip.replace("{label}", text.more).replace("{value}", `${text.kpvedPrefix}: 7.1`));

    await user.click(more());
    expect(more().getAttribute("aria-expanded")).toBe("false");
    expect(collapse().hasAttribute("inert")).toBe(true);
  });

  it("«Ещё фильтры» открыты сразу, если в адресе есть расширенный ключ; «Сбросить доп. фильтры» снимает только их", async () => {
    stubCatalog();
    const { router, user } = renderRoute("/catalog?q=pipe&region=KZ-ATY&tnved=72&certAnyStatus=true");

    await screen.findByRole("button", { name: new RegExp(`^${text.less}`) });
    expect(collapse().hasAttribute("inert")).toBe(false);
    expect(more().getAttribute("data-extra-count")).toBe("2");
    await user.click(within(collapse()).getByRole("button", { name: text.resetAdvanced }));
    await waitFor(() => expect(router.state.location.search).toBe("?q=pipe&region=KZ-ATY"));
    expect(within(collapse()).queryByRole("button", { name: text.resetAdvanced })).toBeNull();
  });

  it("CAT-01: «Ещё фильтры» Оператора — девять полей прототипа; поля API без аналога убраны, их условия из ссылки — чипы", async () => {
    stubCatalog();
    const { router, user } = renderRoute("/catalog?headcountMin=5&oked=25.11&certAnyStatus=true");

    const panel = await screen.findByRole("group", { name: text.advancedGroup });
    expect([...panel.querySelectorAll(".catalogue-advanced-grid > .catalogue-advanced-field > label")].map((label) => label.textContent)).toEqual([
      text.tnvedPrefix, text.kpvedPrefix, text.cooperation, text.headcountMax, text.certificateUntil, text.unifiedRegister,
      text.verifiedOn, text.adata, en.privateWork.section,
    ]);
    for (const name of [en.catalog.filters.oked, en.catalog.filters.updateStatus, en.catalog.filters.worksWith])
      expect(within(panel).queryByRole("button", { name })).toBeNull();
    expect(within(panel).queryByLabelText(en.catalog.filters.headcountMin)).toBeNull();
    expect(within(panel).queryByRole("checkbox", { name: en.catalog.filters.certAnyStatus })).toBeNull();
    // Сервер принимает прежние ключи: условие видно и снимается по одному.
    const summary = within(panel).getByText(text.otherConditions).closest("[data-catalogue-extra-summary]") as HTMLElement;
    expect(within(summary).getAllByRole("button").map((chip) => chip.textContent)).toEqual([
      `${en.catalog.filters.oked}: 25.11`, `${en.catalog.filters.headcountMin}: 5`, en.catalog.filters.certAnyStatus,
    ]);
    expect(more().getAttribute("data-extra-count")).toBe("3");
    await user.click(within(summary).getByRole("button", { name: text.removeChip.replace("{label}", en.catalog.filters.certAnyStatus) }));
    await waitFor(() => expect(router.state.location.search).toBe("?headcountMin=5&oked=25.11"));
    await user.click(within(panel).getByRole("button", { name: text.resetAdvanced }));
    await waitFor(() => expect(router.state.location.search).toBe(""));
  });

  it("поиск: поле прототипа пишет q после задержки; фильтр региона — значения в сводке", async () => {
    stubCatalog();
    const { router, user } = renderRoute("/catalog");
    const search = await screen.findByRole("searchbox", { name: text.searchLabel });
    expect(search.getAttribute("maxlength")).toBe("200");
    expect(search.closest("[data-catalogue-toolbar-row='1']")).toBeTruthy();
    await user.type(search, "steel");
    await waitFor(() => expect(router.state.location.search).toBe("?q=steel"));
    expect(document.querySelector("[data-catalogue-toolbar-row='2']")).toBeTruthy();
  });
});

describe("фильтры по справочнику с поиском на сервере (OPR-04)", () => {
  const TYPES = (names: [string, string][]) => ({
    items: names.map(([code, name], index) => ({ id: `00000000-0000-4000-8000-0000000001${index}0`, code, name, parentCode: null })),
    total: names.length,
    page: 1,
    pageSize: 100,
  });

  it("поиск товарного вида уходит на сервер; выбранный код вне страницы результатов остаётся в списке и снимается", async () => {
    const dictionary = vi.fn((url: URL) =>
      Response.json(url.searchParams.get("q") === "fit" ? TYPES([["A-02", "Fittings"]]) : TYPES([["A-01", "Pipes"]])),
    );
    stubApi({
      "GET /api/auth/me": { body: OPERATOR },
      "GET /api/v1/catalog/search": () => Response.json({ items: [ITEM], total: 1, page: 1, pageSize: 20 }),
      "GET /api/v1/dashboard": { body: DASHBOARD },
      "GET /api/v1/dictionaries/commodity_type/choices": dictionary,
    });
    const { router, user } = renderRoute("/catalog?type=A-01");

    // Код из адреса подписан именем из справочника, как только оно получено.
    const button = await screen.findByRole("button", { name: `${text.type}: Pipes` });
    await user.click(button);
    await user.type(await screen.findByRole("searchbox", { name: en.portal.ui.searchInFilter }), "fit");
    await waitFor(() => expect(dictionary.mock.calls.some(([url]) => url.searchParams.get("q") === "fit")).toBe(true));
    // «Pipes» больше нет в ответе, но выбранный код остаётся в списке с запомненным именем.
    expect(await screen.findByRole("checkbox", { name: "Fittings" })).toBeTruthy();
    expect((screen.getByRole("checkbox", { name: "Pipes" }) as HTMLInputElement).checked).toBe(true);
    await user.click(screen.getByRole("checkbox", { name: "Pipes" }));
    await waitFor(() => expect(router.state.location.search).toBe(""));
  });

  it("справочник недоступен — сообщение в панели, выбранный код остаётся виден", async () => {
    stubCatalog();
    const { user } = renderRoute("/catalog?type=A-01");
    await user.click(await screen.findByRole("button", { name: `${text.type}: A-01` }));
    expect(await screen.findByText(en.catalog.filters.choicesError)).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "A-01" })).toBeTruthy();
  });
});

describe("чистые функции панели фильтров", () => {
  const base = Object.fromEntries(Object.entries({ ...EMPTY_FILTERS, q: "", sort: "name", page: 1, pageSize: null })) as unknown as CatalogueFilters;

  it("«Дата проверки IMBC» с равными границами — один расширенный фильтр, разные — два", () => {
    expect(advancedCount(base)).toBe(0);
    expect(advancedCount({ ...base, verifiedFrom: "2026-11-12", verifiedTo: "2026-11-12" })).toBe(1);
    expect(advancedCount({ ...base, verifiedFrom: "2026-11-01", verifiedTo: "2026-11-12" })).toBe(2);
  });

  it("сброс расширенных ключей не трогает остальные; сброс шторки не трогает q, sort, page, pageSize", () => {
    expect(Object.keys(EMPTY_ADVANCED).sort()).toEqual(
      ["tnved", "kpved", "oked", "work", "worksWith", "headcountMin", "headcountMax", "certValidUntil", "certAnyStatus", "unifiedRegister", "verifiedFrom", "verifiedTo", "updateStatus", "adata", "eondiris"].sort(),
    );
    expect(Object.keys(EMPTY_FILTERS)).not.toEqual(expect.arrayContaining(["q", "sort", "page", "pageSize"]));
    expect(catalogueFilterCount({ ...base, region: ["KZ-ATY"], q: "x", sort: "region" })).toBe(1);
  });

  it("актуальность — один фильтр, сколько бы статусов ни было выбрано (m8)", () => {
    // P2-09: включённый «Показать неактивные» пишет все три статуса — одно действие, один фильтр; выключенный — ноль.
    expect(catalogueFilterCount(base)).toBe(0);
    expect(catalogueFilterCount({ ...base, updateStatus: ["active", "outdated", "unresponsive"] })).toBe(1);
    // Прежнее «выкл» из старой ссылки (`active,outdated`) — то же, что положение по умолчанию: не фильтр.
    expect(catalogueFilterCount({ ...base, updateStatus: ["active", "outdated"] })).toBe(0);
    expect(catalogueFilterCount({ ...base, updateStatus: ["outdated"] })).toBe(1);
    expect(catalogueFilterCount({ ...base, updateStatus: ["outdated", "unresponsive"], region: ["KZ-ATY", "KZ-AKM"] })).toBe(3);
  });

  it("P2-09: переключатель в адресе — выкл без параметра, вкл — три статуса; запрос — active,outdated или без ограничения", () => {
    const all = ["active", "outdated", "unresponsive"] as const;
    expect(catalogueInactiveShown([])).toBe(false);
    expect(toggleCatalogueInactive([], true)).toEqual(all);
    expect(toggleCatalogueInactive(["active", "outdated"], true)).toEqual(all);
    expect(toggleCatalogueInactive(["outdated"], true)).toEqual(["outdated", "unresponsive"]);
    expect(toggleCatalogueInactive([...all], false)).toEqual([]);
    expect(toggleCatalogueInactive(["unresponsive"], false)).toEqual([]);
    expect(toggleCatalogueInactive(["outdated", "unresponsive"], false)).toEqual(["outdated"]);
    expect(withActivityDefault({ updateStatus: [] }).updateStatus).toEqual(["active", "outdated"]);
    expect(withActivityDefault({ updateStatus: [...all] }).updateStatus).toEqual([]);
    expect(withActivityDefault({ updateStatus: ["outdated"] }).updateStatus).toEqual(["outdated"]);
    // Положение переключателя — не «Ещё фильтры»; набор старой ссылки — да.
    expect(advancedCount({ ...base, updateStatus: [...all] })).toBe(0);
    expect(advancedCount({ ...base, updateStatus: ["active", "outdated"] })).toBe(0);
    expect(advancedCount({ ...base, updateStatus: ["outdated"] })).toBe(1);
  });
});

describe("шторка фильтров на телефоне (NFR-14)", () => {
  type Rendered = ReturnType<typeof renderRoute>;
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  /** Дольше задержки текста (350 мс) и троттлинга записи nuqs. */
  const DEBOUNCE = 800;

  /** Каталог с `?group=A`, открытый со страницы дашборда: «Назад» за пределами каталога ведёт на `/dashboard`. */
  async function openCatalogue(url = "/catalog?group=A", size = 10) {
    const media = mockSmallScreen(true);
    const api = stubCatalog();
    const rendered = renderRoute("/dashboard");
    await rendered.router.navigate(url);
    await waitFor(() => expect(searches(api).at(-1)).toBe(`/api/v1/catalog/search${new URL(url, "http://x").search}&updateStatus=active,outdated&sort=recommended&pageSize=${size}`));
    return { api, media, ...rendered };
  }
  const openDrawer = async (user: Rendered["user"]) => {
    await user.click(await screen.findByRole("button", { name: new RegExp(`^${en.portal.ui.filters}`) }));
    return screen.findByRole("dialog");
  };
  const chooseGroupB = async (user: Rendered["user"], drawer: HTMLElement) => {
    await user.click(within(drawer).getByRole("button", { name: new RegExp(`^${text.group}`) }));
    await user.click(await screen.findByRole("checkbox", { name: "Group B" }));
    await user.click(screen.getByRole("button", { name: en.portal.ui.done }));
  };
  const searchField = () => screen.getByRole("searchbox", { name: text.searchLabel }) as HTMLInputElement;
  const expectBackOutOfCatalogue = async (router: Rendered["router"]) => {
    await router.navigate(-1);
    await waitFor(() => expect(router.state.location.pathname).toBe("/dashboard"));
    expect(router.state.location.search).toBe("");
  };

  it("preserves a linked private selection on mobile and clears it with Reset and Apply", async () => {
    const {router,user,api}=await openCatalogue("/catalog?work=notes");
    const drawer=await openDrawer(user);
    await user.click(drawer.querySelector<HTMLButtonElement>(".mobile-filter-reset")!);
    await user.click(within(drawer).getByRole("button",{name:en.portal.ui.apply}));
    await waitFor(()=>expect(router.state.location.search).toBe(""));
    expect(searches(api).at(-1)).not.toContain("work=");
  });

  const cancels: [string, (user: Rendered["user"], media: { set(matches: boolean): void }) => Promise<void> | void, number][] = [
    ["Escape", async (user) => void (await user.keyboard("{Escape}")), 10],
    ["крестик", async (user) => void (await user.click(screen.getByRole("button", { name: en.portal.ui.close }))), 10],
    ["фон", async (user) => void (await user.click(document.querySelector<HTMLElement>(".mobile-filter-backdrop")!)), 10],
    ["переход на ширину компьютера", (_user, media) => media.set(false), 20],
  ];
  it.each(cancels)("отмена (%s): группа и набранный текст откатываются одним замещением, «Назад» уходит из каталога", async (_name, cancel, size) => {
    const { api, media, router, user } = await openCatalogue();
    const writes = historyWrites();
    const length = window.history.length;
    const drawer = await openDrawer(user);
    await chooseGroupB(user, drawer);
    await waitFor(() => expect(router.state.location.search).toBe("?group=A,B"));
    await user.type(searchField(), "ab");
    const before = searches(api).length;

    await cancel(user, media);

    await waitFor(() => expect(router.state.location.search).toBe("?group=A"));
    await waitFor(() => expect(searches(api).at(-1)).toBe(`/api/v1/catalog/search?group=A&updateStatus=active,outdated&sort=recommended&pageSize=${size}`));
    expect(searchField().value).toBe("");
    // Отложенная запись текста снята: время идёт, адрес и запросы прежние.
    await sleep(DEBOUNCE);
    expect(router.state.location.search).toBe("?group=A");
    expect(searches(api).slice(before).some((url) => url.includes("q="))).toBe(false);
    expect(writes.pushes()).toEqual([]);
    expect(window.history.length).toBe(length);
    await expectBackOutOfCatalogue(router);
  });

  it("за сеанс шторки pushState не вызывается, как бы ни менялись фильтры и текст", async () => {
    const { router, user } = await openCatalogue();
    const writes = historyWrites();
    const drawer = await openDrawer(user);
    await chooseGroupB(user, drawer);
    await user.click(within(drawer).getByRole("switch", { name: text.inactive }));
    await user.type(searchField(), "abc");
    await user.click(within(drawer).getByRole("switch", { name: text.inactive }));
    await user.type(searchField(), "d");
    await sleep(DEBOUNCE);
    await user.click(within(drawer).getByRole("button", { name: en.portal.ui.apply }));
    await waitFor(() => expect(router.state.location.search).toBe("?group=A,B&q=abcd"));
    expect(writes.pushes()).toEqual([]);
  });

  it("«Применить» сразу после ввода записывает и группу, и текст без ожидания задержки; «Назад» уходит из каталога", async () => {
    const { api, router, user } = await openCatalogue();
    const writes = historyWrites();
    const drawer = await openDrawer(user);
    await chooseGroupB(user, drawer);
    await user.type(searchField(), "ab");

    await user.click(within(drawer).getByRole("button", { name: en.portal.ui.apply }));

    await waitFor(() => expect(router.state.location.search).toBe("?group=A,B&q=ab"), { timeout: 300 });
    await waitFor(() => expect(searches(api).at(-1)).toBe("/api/v1/catalog/search?q=ab&group=A,B&updateStatus=active,outdated&sort=recommended&pageSize=10"));
    await sleep(DEBOUNCE);
    expect(searches(api).filter((url) => url.includes("q=ab"))).toHaveLength(1);
    expect(writes.pushes()).toEqual([]);
    await expectBackOutOfCatalogue(router);
  });

  it("отмена с отложенной записью в текстовом поле расширенных фильтров: ТН ВЭД не доходит до адреса", async () => {
    const { api, router, user } = await openCatalogue();
    await openDrawer(user);
    // На телефоне CSS прячет кнопку и панель; jsdom CSS не считает, поэтому поле достижимо.
    await user.click(document.getElementById("catalogue-more-button")!);
    await user.type(document.getElementById("catalogue-tnved-prefix")!, "72");
    const before = searches(api).length;

    await user.keyboard("{Escape}");

    await waitFor(() => expect(router.state.location.search).toBe("?group=A"));
    await sleep(DEBOUNCE);
    expect(router.state.location.search).toBe("?group=A");
    expect(searches(api).slice(before).some((url) => url.includes("tnved"))).toBe(false);
  });

  it("отмена без изменений ничего не пишет, «Назад» сразу уходит из каталога", async () => {
    const { router, user } = await openCatalogue();
    const writes = historyWrites();
    await openDrawer(user);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(writes.replaces()).toEqual([]);
    expect(writes.pushes()).toEqual([]);
    expect(router.state.location.search).toBe("?group=A");
    await expectBackOutOfCatalogue(router);
  });

  it("Back and Forward between catalogue entries dismiss the drawer and preserve the destination's filters", async () => {
    mockSmallScreen(true);
    const api = stubCatalog();
    const { router, user } = render("/catalog?q=drill", { locale: "en", browserHistory: true });
    await screen.findByRole("searchbox", { name: text.searchLabel });
    await act(() => router.navigate("/catalog?q=pump"));
    const drawer = await openDrawer(user);
    await chooseGroupB(user, drawer);
    await waitFor(() => expect(param(router.state.location.search, "group")).toBe("B"));
    const later = router.state.location.search;
    // A facet popover is open and nuqs still has a debounced write when Back is pressed.
    fireEvent.change(searchField(), { target: { value: "unfinished" } });
    await user.click(within(drawer).getByRole("button", { name: new RegExp(`^${text.group}`) }));
    expect(await screen.findByRole("checkbox", { name: "Group B" })).toBeTruthy();
    const writes = historyWrites();

    await act(() => router.navigate(-1));
    await waitFor(() => expect(router.state.location.search).toBe("?q=drill"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector("#final-popover [data-final-pop]")).toBeNull();
    await sleep(DEBOUNCE);
    expect(searchField().value).toBe("drill");
    expect(searches(api).some((url) => url.includes("unfinished"))).toBe(false);
    expect(writes.replaces()).toEqual([]);

    const earlier = await openDrawer(user);
    await user.click(within(earlier).getByRole("switch", { name: text.inactive }));
    await waitFor(() => expect(param(router.state.location.search, "updateStatus")).toBe("active,outdated,unresponsive"));
    const before = writes.replaces().length;
    await act(() => router.navigate(1));
    await waitFor(() => expect(router.state.location.search).toBe(later));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(searchField().value).toBe("pump");
    expect(writes.replaces().slice(before)).toEqual([]);
  });

  it("шторка: «Фильтры (n)» считает значения, «Сбросить» сохраняет поиск", async () => {
    mockSmallScreen(true);
    const api = stubCatalog();
    const { router, user } = renderRoute("/catalog?q=pipe&group=A,B&region=KZ-ATY&sort=region");

    const trigger = await screen.findByRole("button", { name: en.portal.ui.filtersCount.replace("{count}", "3") });
    expect(trigger.querySelector(".mobile-filter-count")?.textContent).toBe("3");
    await user.click(trigger);
    const drawer = await screen.findByRole("dialog");
    // Расширенные поля и кнопка «Ещё фильтры» на телефоне скрыты CSS; строка списка — в теле шторки.
    expect(drawer.querySelector(".catalogue-list-controls")).toBeTruthy();
    await user.click(drawer.querySelector<HTMLElement>(".mobile-filter-reset")!);

    await waitFor(() => expect(param(router.state.location.search, "group")).toBeNull());
    expect(param(router.state.location.search, "q")).toBe("pipe");
    expect(param(router.state.location.search, "region")).toBeNull();
    await waitFor(() => expect(searches(api).at(-1)).toBe("/api/v1/catalog/search?q=pipe&updateStatus=active,outdated&sort=region&pageSize=10"));
    // «Сбросить» шторку не закрывает.
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("P2-09: включённый «Показать неактивные» — «Фильтры (1)», выключенный по умолчанию — без счётчика (m8)", async () => {
    mockSmallScreen(true);
    stubCatalog();
    const { router, user } = renderRoute("/catalog");
    await screen.findByRole("button", { name: en.portal.ui.filters });
    const drawer = await openDrawer(user);
    await user.click(within(drawer).getByRole("switch", { name: text.inactive }));
    await user.click(within(drawer).getByRole("button", { name: en.portal.ui.apply }));
    await waitFor(() => expect(router.state.location.search).toBe("?updateStatus=active,outdated,unresponsive"));
    expect(await screen.findByRole("button", { name: en.portal.ui.filtersCount.replace("{count}", "1") })).toBeTruthy();
  });

  it("на телефоне кнопки «Выгрузить» и «Создать подписку» скрыты: у элементов data-mobile-desktop-only", async () => {
    mockSmallScreen(true);
    stubCatalog();
    renderRoute("/catalog");

    const exportButton = await screen.findByRole("button", { name: en.portal.catalogue.export });
    expect(exportButton.closest("[data-mobile-desktop-only]")).toBeTruthy();
    // Обёртка строки отказа тоже скрыта: в шапке на телефоне не остаётся пустого элемента.
    expect(exportButton.parentElement?.hasAttribute("data-mobile-desktop-only")).toBe(true);
    const subscribe = screen.getByRole("button", { name: en.portal.catalogue.subscribe });
    expect(subscribe.closest("[data-mobile-desktop-only]")).toBeTruthy();
    // «Скопировать ссылку» убрана (CAT-01); ссылки «Подписки» в шапке нет.
    expect(screen.queryByRole("button", { name: en.portal.catalogue.copyLink })).toBeNull();
    expect(screen.queryByRole("link", { name: en.exportSubscriptions.title })).toBeNull();
  });

  // I3, R19: шторка, которую сняли размонтированием (повторное подтверждение сеанса при возврате во вкладку убирает
  // панель вместе со шторкой), отменяется так же, как «Отмена»: снимок одной записью-замещением, пока адрес — каталог.
  describe("размонтирование открытой шторки (R11, R19)", () => {
    /** Me отвечает сразу; после `hold()` — когда тест вызовет `release()`. */
    function slowMe(api: Mock<typeof fetch>) {
      const pending: (() => void)[] = [];
      let held = false;
      const reply = api.getMockImplementation()!;
      api.mockImplementation(async (input, init) => {
        const url = new URL(String(input), window.location.origin);
        if (held && url.pathname === "/api/auth/me")
          return new Promise<Response>((resolve) => pending.push(() => resolve(Response.json(OPERATOR))));
        return reply(input, init);
      });
      return {
        hold: () => {
          held = true;
        },
        release: () => {
          held = false;
          for (const resolve of pending.splice(0)) resolve();
        },
      };
    }
    /** Возврат во вкладку: Me перечитывается, панель фильтров (и шторка) размонтирована. */
    async function revalidate(me: ReturnType<typeof slowMe>) {
      me.hold();
      act(() => {
        window.dispatchEvent(new Event("visibilitychange"));
      });
      await waitFor(() => expect(document.querySelector("[data-catalogue-toolbar]")).toBeNull());
      expect(screen.queryByRole("dialog")).toBeNull();
    }

    it("изменённая шторка снята на странице каталога — адрес возвращается к снимку одним замещением", async () => {
      const { api, router, user } = await openCatalogue();
      const me = slowMe(api);
      const writes = historyWrites();
      const drawer = await openDrawer(user);
      await chooseGroupB(user, drawer);
      await waitFor(() => expect(router.state.location.search).toBe("?group=A,B"));

      await revalidate(me);
      await waitFor(() => expect(router.state.location.search).toBe("?group=A"));
      expect(router.state.location.pathname).toBe("/catalog");
      me.release();
      await screen.findByRole("button", { name: new RegExp(`^${en.portal.ui.filters}`) });
      await sleep(DEBOUNCE);
      expect(router.state.location.search).toBe("?group=A");
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(writes.pushes()).toEqual([]);
      await expectBackOutOfCatalogue(router);
    });

    it("«Назад» при открытой изменённой шторке — снимок на другую страницу не пишется", async () => {
      const { router, user } = await openCatalogue();
      const writes = historyWrites();
      const drawer = await openDrawer(user);
      await chooseGroupB(user, drawer);
      await waitFor(() => expect(router.state.location.search).toBe("?group=A,B"));
      const before = writes.replaces().length;

      await act(() => router.navigate(-1));
      await waitFor(() => expect(router.state.location.pathname).toBe("/dashboard"));
      await sleep(DEBOUNCE);
      expect(router.state.location.pathname).toBe("/dashboard");
      expect(router.state.location.search).toBe("");
      expect(window.location.search).toBe("");
      expect(writes.replaces().slice(before)).toEqual([]);
    });

    it("нетронутая шторка снята — записи нет", async () => {
      const { api, router, user } = await openCatalogue();
      const me = slowMe(api);
      const writes = historyWrites();
      await openDrawer(user);
      const key = router.state.location.key;

      await revalidate(me);
      await sleep(DEBOUNCE);
      expect(writes.replaces()).toEqual([]);
      expect(writes.pushes()).toEqual([]);
      expect(router.state.location.key).toBe(key);
      expect(router.state.location.search).toBe("?group=A");
      me.release();
    });

    it("«Применить», затем размонтирование — применённое остаётся", async () => {
      const { api, router, user } = await openCatalogue();
      const me = slowMe(api);
      const drawer = await openDrawer(user);
      await chooseGroupB(user, drawer);
      await user.click(within(drawer).getByRole("button", { name: en.portal.ui.apply }));
      await waitFor(() => expect(router.state.location.search).toBe("?group=A,B"));

      await revalidate(me);
      await sleep(DEBOUNCE);
      expect(router.state.location.search).toBe("?group=A,B");
      me.release();
      await screen.findByRole("button", { name: new RegExp(`^${en.portal.ui.filters}`) });
      expect(router.state.location.search).toBe("?group=A,B");
    });
  });
});

describe("фильтры каталога: разное (OPR-02, OPR-05, NFR-14)", () => {
  it("на телефоне расширенные ключи из адреса применяются, считаются в «Фильтры (n)» и снимаются «Сбросить»", async () => {
    mockSmallScreen(true);
    const api = stubCatalog();
    const { router, user } = renderRoute("/catalog?oked=0111&headcountMin=5");

    await waitFor(() => expect(searches(api)).toEqual(["/api/v1/catalog/search?oked=0111&headcountMin=5&updateStatus=active,outdated&sort=recommended&pageSize=10"]));
    const trigger = await screen.findByRole("button", { name: en.portal.ui.filtersCount.replace("{count}", "2") });
    await user.click(trigger);
    await user.click((await screen.findByRole("dialog")).querySelector<HTMLElement>(".mobile-filter-reset")!);

    await waitFor(() => expect(router.state.location.search).toBe(""));
    await waitFor(() => expect(searches(api).at(-1)).toBe("/api/v1/catalog/search?updateStatus=active,outdated&sort=recommended&pageSize=10"));
  });

  it.each([false, true])("таблица — следующий соседний элемент `.catalogue-list-controls` (телефон: %s)", async (phone) => {
    if (phone) mockSmallScreen(true);
    stubCatalog();
    renderRoute("/catalog");

    await screen.findByText("ТОО Сталь");
    const card = document.querySelector(".imbc-card")!;
    if (phone) {
      // На телефоне строка списка лежит в шторке; карточка — прямой потомок экрана, без обёртки.
      expect(card.parentElement?.getAttribute("data-screen")).toBe("OP-02");
    } else {
      const controls = document.querySelector(".catalogue-list-controls")!;
      expect(controls.nextElementSibling).toBe(card);
    }
  });

  it("«Ещё фильтры» открываются, когда расширенный ключ появляется в адресе позже, если пользователь их не закрывал", async () => {
    stubCatalog();
    const { router, user } = renderRoute("/catalog");
    await screen.findByRole("button", { name: new RegExp(`^${text.more}`) });
    expect(more().getAttribute("aria-expanded")).toBe("false");

    await router.navigate("/catalog?tnved=73");
    await waitFor(() => expect(more().getAttribute("aria-expanded")).toBe("true"));

    // Пользователь закрыл панель в этом визите: следующий ключ её не открывает.
    await user.click(more());
    await router.navigate("/catalog");
    await waitFor(() => expect(more().getAttribute("data-extra-count")).toBe("0"));
    await router.navigate("/catalog?kpved=7");
    await waitFor(() => expect(more().getAttribute("data-extra-count")).toBe("1"));
    expect(more().getAttribute("aria-expanded")).toBe("false");
  });

  it("CAT-01: поля «Актуальность данных» нет; выключенный переключатель снимает unresponsive и с ним сворачивается в пустой параметр", async () => {
    const api = stubCatalog();
    const { router, user } = renderRoute("/catalog?updateStatus=active,outdated,unresponsive");
    await user.click(await screen.findByRole("button", { name: new RegExp(`^${text.more}`) }));
    expect(screen.queryByRole("button", { name: en.catalog.filters.updateStatus })).toBeNull();
    await user.click(screen.getByRole("switch", { name: text.inactive }));
    await waitFor(() => expect(router.state.location.search).toBe(""));
    await waitFor(() => expect(searches(api).at(-1)).toBe("/api/v1/catalog/search?updateStatus=active,outdated&sort=recommended&pageSize=20"));
  });

  it("поля ОКЭД, точного сотрудничества и актуальности: подпись не ссылается на нелейбловый элемент", async () => {
    stubCatalog();
    renderRoute("/catalog?tnved=7");
    await screen.findByRole("group", { name: text.advancedGroup });
    for (const field of document.querySelectorAll(".catalogue-advanced-field > label[for]")) {
      const target = document.getElementById(field.getAttribute("for")!);
      expect(target, field.textContent ?? "").toBeTruthy();
      expect(["INPUT", "BUTTON", "SELECT", "TEXTAREA"]).toContain(target!.tagName);
    }
  });

  it("компьютер: каждое изменение фильтра — одна запись истории, текст пишется с задержкой 350 мс", async () => {
    stubCatalog();
    const { router, user } = renderRoute("/catalog?group=A");
    const writes = historyWrites();
    await user.click(await screen.findByRole("button", { name: new RegExp(`^${text.group}`) }));
    await user.click(await screen.findByRole("checkbox", { name: "Group B" }));
    await waitFor(() => expect(router.state.location.search).toBe("?group=A,B"));
    expect(writes.pushes()).toEqual(["?group=A,B"]);

    await user.type(await screen.findByRole("searchbox", { name: text.searchLabel }), "ab");
    expect(router.state.location.search).toBe("?group=A,B");
    await waitFor(() => expect(router.state.location.search).toBe("?group=A,B&q=ab"));
    expect(writes.pushes()).toHaveLength(2);
  });
});
