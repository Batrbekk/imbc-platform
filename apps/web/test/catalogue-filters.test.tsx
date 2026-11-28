// Панель фильтров каталога OP-02: селекты, чипы, «Ещё фильтры», переключатель, шторка на телефоне (OPR-02, OPR-03, OPR-04, OPR-05, NFR-14).
import type { CatalogItem, CatalogPage, Dashboard } from "@imbc/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, type Mock, onTestFinished, vi } from "vitest";

import { advancedCount, catalogueFilterCount, EMPTY_ADVANCED, EMPTY_FILTERS } from "@/features/catalogue/catalogue-filters";
import type { CatalogueFilters } from "@/lib/catalog-params";
import type { Me } from "@/lib/session";

import en from "../messages/en.json";
import { stubApi } from "./support/api";
import { mockSmallScreen } from "./support/media";
import { renderRoute as render } from "./support/render";

const renderRoute = (entry: string) => render(entry, { locale: "en" });

vi.mock("@/lib/leave-app", () => ({ leaveApp: vi.fn(), reloadApp: vi.fn() }));

afterEach(() => {
  vi.clearAllMocks();
  toast.dismiss();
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
    // Селект без значения: только подпись поля; точное значение — в поле «Сотрудничество с крупными операторами».
    expect(await screen.findByRole("button", { name: `${en.catalog.filters.worksWith}: 2 of 3` })).toBeTruthy();
    const select = screen.getByRole("button", { name: text.cooperation });
    expect(select.getAttribute("data-fa")).toBe("choice-open");
  });

  it("«Показать неактивные» ↔ updateStatus: по умолчанию включён, параметра нет", async () => {
    const api = stubCatalog();
    const { router, user } = renderRoute("/catalog");

    const toggle = await screen.findByRole("switch", { name: text.inactive });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(toggle.getAttribute("data-fa")).toBe("catalogue-inactive");
    expect(toggle.classList.contains("catalogue-switch")).toBe(true);
    expect(toggle.querySelector(".catalogue-switch-thumb")).toBeTruthy();
    await waitFor(() => expect(searches(api)).toEqual(["/api/v1/catalog/search?pageSize=20"]));

    await user.click(toggle);
    await waitFor(() => expect(router.state.location.search).toBe("?updateStatus=active,outdated"));
    expect(screen.getByRole("switch", { name: text.inactive }).getAttribute("aria-checked")).toBe("false");
    await waitFor(() =>
      expect(searches(api).at(-1)).toBe("/api/v1/catalog/search?updateStatus=active,outdated&pageSize=20"),
    );

    await user.click(screen.getByRole("switch", { name: text.inactive }));
    await waitFor(() => expect(router.state.location.search).toBe(""));
    expect(screen.getByRole("switch", { name: text.inactive }).getAttribute("aria-checked")).toBe("true");

    await router.navigate("/catalog?updateStatus=outdated");
    await waitFor(() => expect(screen.getByRole("switch", { name: text.inactive }).getAttribute("aria-checked")).toBe("false"));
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
      expect(searches(api).at(-1)).toBe("/api/v1/catalog/search?verifiedFrom=2026-11-12&verifiedTo=2026-11-12&pageSize=20"),
    );
    // Границы разные — поле даты пусто, точные значения видны в полях «с» и «по».
    await router.navigate("/catalog?verifiedFrom=2026-11-01&verifiedTo=2026-11-12");
    await waitFor(() => expect((document.getElementById("catalogue-verified-on") as HTMLInputElement).value).toBe(""));
    expect((screen.getByLabelText(en.catalog.filters.verifiedFrom) as HTMLInputElement).value).toBe("2026-11-01");
    expect((screen.getByLabelText(en.catalog.filters.verifiedTo) as HTMLInputElement).value).toBe("2026-11-12");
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

  it("поля, которых нет в прототипе, остаются в «Ещё фильтры»: ОКЭД, численность «от», флажок истёкших сертификатов", async () => {
    stubCatalog();
    const { router, user } = renderRoute("/catalog?headcountMin=5");

    const panel = await screen.findByRole("group", { name: text.advancedGroup });
    expect(within(panel).getByRole("button", { name: en.catalog.filters.oked })).toBeTruthy();
    expect(within(panel).getByRole("button", { name: en.catalog.filters.updateStatus })).toBeTruthy();
    expect((within(panel).getByLabelText(en.catalog.filters.headcountMin) as HTMLInputElement).value).toBe("5");
    const expired = within(panel).getByLabelText(en.catalog.filters.certAnyStatus) as HTMLInputElement;
    expect(expired.type).toBe("checkbox");
    await user.click(expired);
    await waitFor(() => expect(param(router.state.location.search, "certAnyStatus")).toBe("true"));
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
      ["tnved", "kpved", "oked", "worksWith", "headcountMin", "headcountMax", "certValidUntil", "certAnyStatus", "unifiedRegister", "verifiedFrom", "verifiedTo", "updateStatus"].sort(),
    );
    expect(Object.keys(EMPTY_FILTERS)).not.toEqual(expect.arrayContaining(["q", "sort", "page", "pageSize"]));
    expect(catalogueFilterCount({ ...base, region: ["KZ-ATY"], q: "x", sort: "region" })).toBe(1);
  });
});

describe("шторка фильтров на телефоне (NFR-14)", () => {
  /**
   * В браузере `pushState` от nuqs и `navigate(-1)` роутера видят одну историю; у memory-роутера своя. Чтобы «Назад» в тесте
   * вёл туда же, где он повёл бы в браузере, запись nuqs (pushState + replace-навигация) повторяется в роутере как push.
   */
  function mirrorNuqsPushes(router: ReturnType<typeof renderRoute>["router"]) {
    let pushed = false;
    const original = window.history.pushState;
    const spy = vi.spyOn(window.history, "pushState").mockImplementation(function (this: History, ...args) {
      pushed = true;
      return Reflect.apply(original, this, args);
    });
    onTestFinished(() => spy.mockRestore());
    const navigate = router.navigate.bind(router) as (to: unknown, options?: { replace?: boolean }) => Promise<void>;
    (router as { navigate: unknown }).navigate = (to: unknown, options?: { replace?: boolean }) => {
      if (typeof to !== "number" && pushed && options?.replace) {
        pushed = false;
        return navigate(to, { ...options, replace: false });
      }
      return navigate(to, options);
    };
  }

  /** Каталог с `?group=A`, открытый со страницы дашборда: «Назад» за пределами каталога ведёт на `/dashboard`. */
  async function openCatalogue() {
    const media = mockSmallScreen(true);
    const api = stubCatalog();
    const rendered = renderRoute("/dashboard");
    mirrorNuqsPushes(rendered.router);
    await rendered.router.navigate("/catalog?group=A");
    await waitFor(() => expect(searches(api).at(-1)).toBe("/api/v1/catalog/search?group=A&pageSize=10"));
    return { api, media, ...rendered };
  }
  const openDrawer = async (user: ReturnType<typeof renderRoute>["user"]) => {
    await user.click(await screen.findByRole("button", { name: new RegExp(`^${en.portal.ui.filters}`) }));
    return screen.findByRole("dialog");
  };
  const chooseGroupB = async (user: ReturnType<typeof renderRoute>["user"], drawer: HTMLElement) => {
    await user.click(within(drawer).getByRole("button", { name: new RegExp(`^${text.group}`) }));
    await user.click(await screen.findByRole("checkbox", { name: "Group B" }));
    await user.click(screen.getByRole("button", { name: en.portal.ui.done }));
  };
  const expectBackOutOfCatalogue = async (router: ReturnType<typeof renderRoute>["router"]) => {
    await router.navigate(-1);
    await waitFor(() => expect(router.state.location.pathname).toBe("/dashboard"));
  };

  it("закрытие шторки без «Применить» возвращает фильтры и адрес; «Назад» уходит из каталога (Escape)", async () => {
    const { api, router, user } = await openCatalogue();
    const drawer = await openDrawer(user);
    await user.click(within(drawer).getByRole("button", { name: new RegExp(`^${text.group}`) }));
    await user.click(await screen.findByRole("checkbox", { name: "Group B" }));
    await waitFor(() => expect(router.state.location.search).toBe("?group=A,B"));
    await waitFor(() => expect(searches(api).at(-1)).toBe("/api/v1/catalog/search?group=A,B&pageSize=10"));

    await user.click(screen.getByRole("button", { name: en.portal.ui.done }));
    await user.keyboard("{Escape}");

    await waitFor(() => expect(router.state.location.search).toBe("?group=A"));
    await waitFor(() => expect(searches(api).at(-1)).toBe("/api/v1/catalog/search?group=A&pageSize=10"));
    expect(screen.queryByRole("dialog")).toBeNull();
    // Один шаг назад: адрес до каталога, а не «?group=A» и не «?group=A,B».
    await expectBackOutOfCatalogue(router);
  });

  it.each([
    ["крестик", () => screen.getByRole("button", { name: en.portal.ui.close })],
    ["фон", () => document.querySelector<HTMLElement>(".mobile-filter-backdrop")!],
  ])("отмена шторки: %s — тот же откат на один шаг", async (_name, target) => {
    const { router, user } = await openCatalogue();
    const drawer = await openDrawer(user);
    await chooseGroupB(user, drawer);
    await waitFor(() => expect(router.state.location.search).toBe("?group=A,B"));

    await user.click(target());

    await waitFor(() => expect(router.state.location.search).toBe("?group=A"));
    await expectBackOutOfCatalogue(router);
  });

  it("два изменения за сеанс и отмена — всё равно один шаг назад", async () => {
    const { api, router, user } = await openCatalogue();
    const drawer = await openDrawer(user);
    await chooseGroupB(user, drawer);
    await user.click(within(drawer).getByRole("switch", { name: text.inactive }));
    await waitFor(() => expect(router.state.location.search).toBe("?group=A,B&updateStatus=active,outdated"));

    await user.keyboard("{Escape}");

    await waitFor(() => expect(router.state.location.search).toBe("?group=A"));
    await waitFor(() => expect(searches(api).at(-1)).toBe("/api/v1/catalog/search?group=A&pageSize=10"));
    await expectBackOutOfCatalogue(router);
  });

  it("отмена без изменений ничего не откатывает: «Назад» сразу уходит из каталога", async () => {
    const { router, user } = await openCatalogue();
    await openDrawer(user);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(router.state.location.search).toBe("?group=A");
    await expectBackOutOfCatalogue(router);
  });

  it("два переключения, вернувшие прежний адрес, и отмена — один шаг назад", async () => {
    const { router, user } = await openCatalogue();
    const drawer = await openDrawer(user);
    await user.click(within(drawer).getByRole("switch", { name: text.inactive }));
    await user.click(within(drawer).getByRole("switch", { name: text.inactive }));
    await waitFor(() => expect(router.state.location.search).toBe("?group=A"));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await expectBackOutOfCatalogue(router);
  });

  it("отмена сразу после ввода текста: отложенная запись не доходит ни до каталога, ни до другой страницы", async () => {
    const { api, router, user } = await openCatalogue();
    const drawer = await openDrawer(user);
    await chooseGroupB(user, drawer);
    await waitFor(() => expect(router.state.location.search).toBe("?group=A,B"));
    const before = searches(api).length;

    // Текст набран после изменения (запись — replace), отмена — сразу, без ожидания задержки 350 мс.
    await user.type(screen.getByRole("searchbox", { name: text.searchLabel }), "ab");
    await user.keyboard("{Escape}");
    await new Promise((resolve) => setTimeout(resolve, 1200));

    expect(router.state.location.pathname).toBe("/catalog");
    expect(router.state.location.search).toBe("?group=A");
    expect(searches(api).slice(before).some((url) => url.includes("q="))).toBe(false);
    await expectBackOutOfCatalogue(router);
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(router.state.location.pathname).toBe("/dashboard");
    expect(router.state.location.search).toBe("");
    expect(window.location.search).toBe("");
  });

  it("шаг назад после отмены не срабатывает, если пользователь уже открыл другую страницу", async () => {
    const { router, user } = await openCatalogue();
    const drawer = await openDrawer(user);
    await chooseGroupB(user, drawer);
    await waitFor(() => expect(router.state.location.search).toBe("?group=A,B"));
    await user.type(screen.getByRole("searchbox", { name: text.searchLabel }), "ab");
    await user.keyboard("{Escape}");

    await router.navigate("/companies/00000000-0000-4000-8000-000000000099");
    await new Promise((resolve) => setTimeout(resolve, 1200));

    expect(router.state.location.pathname).toBe("/companies/00000000-0000-4000-8000-000000000099");
    expect(router.state.location.search).toBe("");
  });

  it("переход на ширину компьютера при открытой шторке — отмена: адрес и запрос возвращаются, шаг назад выходит из каталога", async () => {
    const { api, media, router, user } = await openCatalogue();
    const drawer = await openDrawer(user);
    await chooseGroupB(user, drawer);
    await waitFor(() => expect(router.state.location.search).toBe("?group=A,B"));

    media.set(false);

    await waitFor(() => expect(router.state.location.search).toBe("?group=A"));
    await waitFor(() => expect(searches(api).at(-1)).toBe("/api/v1/catalog/search?group=A&pageSize=20"));
    await expectBackOutOfCatalogue(router);
  });

  it("поиск в строке шторки идёт через сеанс шторки: отмена снимает набранный текст, записи истории нет", async () => {
    const { api, router, user } = await openCatalogue();
    await openDrawer(user);
    await user.type(screen.getByRole("searchbox", { name: text.searchLabel }), "ab");

    await user.keyboard("{Escape}");

    // Набранный текст не дошёл до адреса (записи истории от него нет), отмена оставляет адрес снимка.
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(vi.mocked(window.history.pushState).mock.calls).toEqual([]);
    expect(router.state.location.pathname).toBe("/catalog");
    expect(router.state.location.search).toBe("?group=A");
    expect(searches(api).some((url) => url.includes("q="))).toBe(false);
    await waitFor(() =>
      expect((screen.getByRole("searchbox", { name: text.searchLabel }) as HTMLInputElement).value).toBe(""),
    );
    await expectBackOutOfCatalogue(router);
  });

  it("шторка: «Применить» оставляет изменения; следующие изменения заменяют запись, а не добавляют", async () => {
    mockSmallScreen(true);
    stubCatalog();
    const { router, user } = renderRoute("/catalog");
    const writes = historyWrites();
    await user.click(await screen.findByRole("button", { name: new RegExp(`^${en.portal.ui.filters}`) }));
    const drawer = await screen.findByRole("dialog");
    const toggle = within(drawer).getByRole("switch", { name: text.inactive });

    await user.click(toggle);
    await waitFor(() => expect(router.state.location.search).toBe("?updateStatus=active,outdated"));
    expect(writes.pushes()).toEqual(["?updateStatus=active,outdated"]);
    await user.click(within(drawer).getByRole("switch", { name: text.inactive }));
    await waitFor(() => expect(router.state.location.search).toBe(""));
    expect(writes.pushes()).toHaveLength(1);
    expect(writes.replaces().at(-1)).toBe("");

    await user.click(within(drawer).getByRole("switch", { name: text.inactive }));
    await user.click(within(drawer).getByRole("button", { name: en.portal.ui.apply }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(router.state.location.search).toBe("?updateStatus=active,outdated"));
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
    await waitFor(() => expect(searches(api).at(-1)).toBe("/api/v1/catalog/search?q=pipe&sort=region&pageSize=10"));
    // «Сбросить» шторку не закрывает.
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("на телефоне кнопки «Выгрузить» и «Создать подписку» скрыты: у элементов data-mobile-desktop-only", async () => {
    mockSmallScreen(true);
    stubCatalog();
    renderRoute("/catalog");

    const exportButton = await screen.findByRole("button", { name: en.catalogDownload.catalog });
    expect(exportButton.closest("[data-mobile-desktop-only]")).toBeTruthy();
    const subscribe = screen.getByRole("button", { name: en.exportSubscriptions.subscribe });
    expect(subscribe.closest("[data-mobile-desktop-only]")).toBeTruthy();
    // Ссылка на подписки остаётся.
    expect(screen.getByRole("link", { name: en.exportSubscriptions.title }).closest("[data-mobile-desktop-only]")).toBeNull();
  });
});

describe("фильтры каталога: разное (OPR-02, OPR-05, NFR-14)", () => {
  it("на телефоне расширенные ключи из адреса применяются, считаются в «Фильтры (n)» и снимаются «Сбросить»", async () => {
    mockSmallScreen(true);
    const api = stubCatalog();
    const { router, user } = renderRoute("/catalog?oked=0111&headcountMin=5");

    await waitFor(() => expect(searches(api)).toEqual(["/api/v1/catalog/search?oked=0111&headcountMin=5&pageSize=10"]));
    const trigger = await screen.findByRole("button", { name: en.portal.ui.filtersCount.replace("{count}", "2") });
    await user.click(trigger);
    await user.click((await screen.findByRole("dialog")).querySelector<HTMLElement>(".mobile-filter-reset")!);

    await waitFor(() => expect(router.state.location.search).toBe(""));
    await waitFor(() => expect(searches(api).at(-1)).toBe("/api/v1/catalog/search?pageSize=10"));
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

  it("все три статуса через «Актуальность» сворачиваются в пустой параметр", async () => {
    const api = stubCatalog();
    const { router, user } = renderRoute("/catalog");
    await user.click(await screen.findByRole("button", { name: new RegExp(`^${text.more}`) }));
    await user.click(screen.getByRole("button", { name: en.catalog.filters.updateStatus }));
    await user.click(await screen.findByRole("checkbox", { name: en.catalog.status.active }));
    await user.click(await screen.findByRole("checkbox", { name: en.catalog.status.outdated }));
    await waitFor(() => expect(router.state.location.search).toBe("?updateStatus=active,outdated"));
    await user.click(await screen.findByRole("checkbox", { name: en.catalog.status.unresponsive }));

    await waitFor(() => expect(router.state.location.search).toBe(""));
    await waitFor(() => expect(searches(api).at(-1)).toBe("/api/v1/catalog/search?pageSize=20"));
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
});
