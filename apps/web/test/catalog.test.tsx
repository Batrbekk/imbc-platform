// Каталог: фильтры в адресе страницы уходят в API в формате catalogFilterSchema (OPR-04, OPR-05).
import {
  type CatalogItem,
  catalogFilterSchema,
  type CatalogPage,
  type CompanyPage,
  type Dashboard,
} from "@imbc/contracts";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, describe, expect, it, type Mock, vi } from "vitest";

import { CataloguePage } from "@/features/catalogue/catalogue-page";
import { catalogParsers } from "@/lib/catalog-params";
import type { Me } from "@/lib/session";
import { dismissAllToasts } from "@/portal/ui/toast-store";

import en from "../messages/en.json";
import kk from "../messages/kk.json";
import ru from "../messages/ru.json";
import { stubApi } from "./support/api";
import { renderRoute } from "./support/render";

vi.mock("@/lib/leave-app", () => ({ leaveApp: vi.fn(), reloadApp: vi.fn() }));

afterEach(() => {
  vi.clearAllMocks();
  // Очередь toast у sonner общая для модуля: уведомления одного теста не доживают до следующего.
  toast.dismiss();
  // Уведомления набора портала тоже живут в модуле: не переносим их в следующий тест.
  dismissAllToasts();
});

// Оператор с пройденными шлюзами входа.
const OPERATOR: Me = {
  user: {
    id: "00000000-0000-4000-8000-000000000001",
    email: "operator@operator.local",
    fullName: "Оператор",
    role: "operator",
    organizationId: "00000000-0000-4000-8000-000000000002",
    organizationType: "operator",
    locale: "kk",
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
  commodityGroups: ["A", "B"],
  mainTnved: "7208",
  certificateTypes: ["ST-KZ"],
  siteSurveyed: true,
  tier: "tier_1",
  verifiedAt: "2026-11-11T20:00:00Z",
  updateStatus: "active",
  pendingChanges: true,
  worksWithCount: 0,
};

const DASHBOARD: Dashboard = {
  total: 1,
  byRegion: [
    { region: "KZ-MAN", count: 1 },
    { region: "KZ-ATY", count: 3 },
  ],
  byCommodityGroup: [],
  siteSurveyed: 0,
  unifiedRegister: 0,
  updateStatus: { active: 0, outdated: 0, unresponsive: 0 },
  tier: { tier_1: 1, tier_2: 0 },
  generatedAt: "2026-11-11T10:00:00Z",
};

function stubCatalog(page: CatalogPage = { items: [ITEM], total: 1, page: 1, pageSize: 25 }) {
  return stubApi({
    "GET /api/auth/me": { body: OPERATOR },
    "GET /api/v1/catalog/search": () => Response.json(page),
    "GET /api/v1/dashboard": { body: DASHBOARD },
  });
}

/** Адреса поисковых запросов к API в порядке вызова. */
const searches = (api: Mock<typeof fetch>) =>
  api.mock.calls.map(([url]) => String(url)).filter((url) => url.startsWith("/api/v1/catalog/search"));

/** Раскрывает «Ещё фильтры»: панель закрыта (inert), пока в адресе нет расширенных ключей. */
async function openMore(user: UserEvent, locale: "en" | "ru" | "kk" = "en") {
  const text = { en, ru, kk }[locale].portal.catalogue;
  await user.click(await screen.findByRole("button", { name: new RegExp(`^${text.more}`) }));
}

describe("каталог (OPR-04, OPR-05)", () => {
  it("исправляет номер исчезнувшей страницы без потери фильтра и без новой записи истории", async () => {
    const api = stubApi({
      "GET /api/auth/me": { body: OPERATOR },
      "GET /api/v1/catalog/search": (url) => {
        const page = Number(url.searchParams.get("page") ?? 1);
        return Response.json({ items: page === 1 ? [ITEM] : [], total: 11, page, pageSize: 20 });
      },
    });
    const { router } = renderRoute("/catalog?q=Steel&page=2", { locale: "en" });

    expect(await screen.findByRole("link", { name: ITEM.nameRu })).toBeTruthy();
    expect(router.state.location.search).toBe("?q=Steel");
    expect(router.state.historyAction).toBe("REPLACE");
    expect(searches(api)).toEqual([
      "/api/v1/catalog/search?q=Steel&sort=recommended&page=2&pageSize=20",
      "/api/v1/catalog/search?q=Steel&sort=recommended&pageSize=20",
    ]);
  });

  it("фильтры из адреса уходят в API тем же query string", async () => {
    const query = "?region=KZ-ATY,KZ-MAN&group=A,B&surveyed=true&sort=verified_at&page=2";
    const api = stubCatalog();
    renderRoute(`/catalog${query}`);

    expect(await screen.findByRole("heading", { name: kk.portal.catalogue.title })).toBeTruthy();
    // P2-09: без «Показать неактивные» в адресе запрос дописывает только активные и устаревшие, остальное — как в адресе.
    await waitFor(() => expect(searches(api)).toEqual([
      "/api/v1/catalog/search?region=KZ-ATY,KZ-MAN&group=A,B&surveyed=true&sort=verified_at&page=2&pageSize=20",
    ]));
    expect(document.title).toBe(`${kk.portal.catalogue.title} · ${kk.common.appName}`);
  });

  it("закодированная запятая в ссылке даёт тот же запрос", async () => {
    const api = stubCatalog();
    const { router } = renderRoute("/catalog?region=KZ-ATY%2CKZ-MAN");

    await waitFor(() => expect(searches(api)).toEqual(["/api/v1/catalog/search?region=KZ-ATY,KZ-MAN&sort=recommended&pageSize=20"]));
    // Оба региона выбраны: в сводке два значения и счётчик на кнопке фильтра.
    const region = await screen.findByRole("button", { name: `${kk.portal.catalogue.region}: KZ-ATY, KZ-MAN` });
    expect(within(region).getByText("2")).toBeTruthy();
    expect(router.state.location.pathname).toBe("/catalog");
  });

  it("селект показывает подпись, а не значение из адреса", async () => {
    stubCatalog();
    const { user } = renderRoute("/catalog?surveyed=true", { locale: "ru" });

    const surveyed = await screen.findByRole("button", {
      name: `${ru.portal.catalogue.survey}: ${ru.portal.catalogue.surveyYes}`,
    });
    expect(surveyed.textContent).toContain(ru.portal.catalogue.surveyYes);
    expect(surveyed.textContent).not.toContain("true");
    // «Единый реестр» — в «Ещё фильтры»: без значения кнопка показывает название поля, «Любое значение» — первый вариант списка.
    await openMore(user, "ru");
    const unified = screen.getByRole("button", { name: ru.portal.catalogue.unifiedRegister });
    expect(unified.textContent).toContain(ru.portal.catalogue.unifiedRegister);
    expect(unified.textContent).not.toContain(ru.portal.catalogue.unifiedAny);
    // CAT-01: «Сотрудничество с крупными операторами» (точное число) дублировало «Сотрудничество с операторами» прототипа.
    expect(screen.queryByRole("button", { name: ru.catalog.filters.worksWith })).toBeNull();
    expect(screen.getByRole("button", { name: ru.portal.catalogue.cooperation })).toBeTruthy();
    // OP-02: сортировка по умолчанию — «Рекомендуемые», как в прототипе; подпись, а не значение recommended.
    const sort = screen.getByRole("button", { name: `Сортировка: ${ru.portal.catalogue.sortRecommended}` });
    expect(sort.textContent).toContain(ru.portal.catalogue.sortRecommended);
    expect(sort.textContent).not.toContain("recommended");
  });

  it("выбор в селекте меняет адрес и сбрасывает страницу", async () => {
    const api = stubCatalog();
    const { router, user } = renderRoute("/catalog?page=3", { locale: "en" });

    await openMore(user);
    await user.click(screen.getByRole("button", { name: en.portal.catalogue.unifiedRegister }));
    await user.click(await screen.findByRole("option", { name: en.portal.catalogue.unifiedNo }));

    await waitFor(() => expect(router.state.location.search).toBe("?unifiedRegister=false"));
    await waitFor(() => expect(searches(api).at(-1)).toBe("/api/v1/catalog/search?unifiedRegister=false&sort=recommended&pageSize=20"));
    expect(screen.getByRole("button", { name: `${en.portal.catalogue.unifiedRegister}: ${en.portal.catalogue.unifiedNo}` }).textContent)
      .toContain(en.portal.catalogue.unifiedNo);
  });

  // «Проверка Adata» прототипа (решение владельца 30.11.2026, delta v1.4): «Есть проверка Adata» уходит в поиск как adata=yes.
  it("«Проверка Adata» в «Ещё фильтры» отбирает компании с опубликованным отчётом", async () => {
    const api = stubCatalog();
    const { router, user } = renderRoute("/catalog", { locale: "en" });
    await openMore(user);
    await user.click(screen.getByRole("button", { name: en.portal.catalogue.adata }));
    await user.click(await screen.findByRole("option", { name: en.portal.catalogue.adataYes }));
    await waitFor(() => expect(router.state.location.search).toBe("?adata=yes"));
    await waitFor(() => expect(searches(api).at(-1)).toBe("/api/v1/catalog/search?adata=yes&sort=recommended&pageSize=20"));
  });

  it("сеанс истёк после смены фильтра — возврат на вход с новыми фильтрами (OPR-05)", async () => {
    let expired = false;
    const unauthorized = () =>
      Response.json({ status: 401, code: "unauthorized", title: "unauthorized" }, { status: 401 });
    stubApi({
      "GET /api/auth/me": () => (expired ? unauthorized() : Response.json(OPERATOR)),
      "GET /api/v1/catalog/search": (url) => {
        if (!url.searchParams.has("unifiedRegister"))
          return Response.json({ items: [], total: 0, page: 1, pageSize: 25 });
        expired = true;
        return unauthorized();
      },
      "GET /api/v1/dashboard": { body: DASHBOARD },
    });
    const { router, user } = renderRoute("/catalog", { locale: "en" });

    await openMore(user);
    await user.click(screen.getByRole("button", { name: en.portal.catalogue.unifiedRegister }));
    await user.click(await screen.findByRole("option", { name: en.portal.catalogue.unifiedNo }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
    expect(router.state.location.search).toBe(
      `?error=session_expired&returnTo=${encodeURIComponent("/catalog?unifiedRegister=false")}`,
    );
  });

  it("CAT-01: «Скопировать ссылку» убрана, фильтры по-прежнему в адресе страницы (OPR-05)", async () => {
    stubCatalog();
    const { router, user } = renderRoute("/catalog?region=KZ-ATY", { locale: "en" });

    await user.type(await screen.findByPlaceholderText(en.portal.catalogue.search), "труба");
    await waitFor(() => expect(router.state.location.search).toBe("?region=KZ-ATY&q=%D1%82%D1%80%D1%83%D0%B1%D0%B0"));
    for (const name of [en.portal.catalogue.copyLink, en.catalog.copyLink]) expect(screen.queryByRole("button", { name })).toBeNull();
  });

  it("быстрый ввод пяти символов — один запрос после задержки, с query string страницы (OPR-05)", async () => {
    const api = stubCatalog();
    const { router, user } = renderRoute("/catalog", { locale: "en" });
    await waitFor(() => expect(searches(api)).toEqual(["/api/v1/catalog/search?sort=recommended&pageSize=20"]));

    await user.type(await screen.findByPlaceholderText(en.portal.catalogue.search), "steel");
    // Пока адрес не записан (задержка 350 мс), новых запросов нет.
    expect(searches(api)).toHaveLength(1);

    await waitFor(() => expect(router.state.location.search).toBe("?q=steel"));
    await waitFor(() => expect(searches(api)).toHaveLength(2));
    expect(searches(api)[1]).toBe("/api/v1/catalog/search?q=steel&sort=recommended&pageSize=20");
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(searches(api)).toHaveLength(2);
  });

  it("поля поиска следуют адресу: «Сбросить» и переход по ссылке меняют их текст (OPR-05)", async () => {
    stubCatalog();
    const { router, user } = renderRoute("/catalog?q=steel&tnved=72", { locale: "en" });

    const query = (await screen.findByPlaceholderText(en.portal.catalogue.search)) as HTMLInputElement;
    // Расширенный ключ в адресе — «Ещё фильтры» открыты сразу.
    const tnved = document.getElementById("catalogue-tnved-prefix") as HTMLInputElement;
    expect(query.value).toBe("steel");
    expect(tnved.value).toBe("72");

    await user.click(screen.getByRole("button", { name: en.portal.ui.reset }));
    await waitFor(() => expect(router.state.location.search).toBe(""));
    expect(query.value).toBe("");
    expect(tnved.value).toBe("");

    // Переход на адрес с другими фильтрами (как «Назад» или ссылка дашборда).
    await router.navigate("/catalog?q=pipe&tnved=7304");
    await waitFor(() => expect(query.value).toBe("pipe"));
    expect(tnved.value).toBe("7304");

    // В поле кода остаются только цифры, как и в адресе.
    await user.clear(tnved);
    await user.type(tnved, "73a0");
    expect(tnved.value).toBe("730");
  });

  it("у фильтров есть доступные имена — текст видимой подписи", async () => {
    stubCatalog();
    renderRoute("/catalog", { locale: "ru" });

    const text = ru.portal.catalogue;
    expect(await screen.findByRole("button", { name: text.survey })).toBeTruthy();
    expect(screen.getByRole("button", { name: text.tierLabel })).toBeTruthy();
    expect(screen.getByRole("button", { name: text.certificate })).toBeTruthy();
    expect(screen.getByRole("button", { name: text.region })).toBeTruthy();
    expect(screen.getByRole("button", { name: `Сортировка: ${text.sortRecommended}` })).toBeTruthy();
    expect(screen.getByRole("searchbox", { name: text.searchLabel })).toBeTruthy();
  });

  it("множественный выбор группы — OR внутри фильтра (OPR-04)", async () => {
    const api = stubCatalog();
    const { router, user } = renderRoute("/catalog?group=A", { locale: "en" });

    await user.click(await screen.findByRole("button", { name: new RegExp(`^${en.portal.catalogue.group}`) }));
    await user.click(await screen.findByRole("checkbox", { name: "Group C" }));

    await waitFor(() => expect(router.state.location.search).toBe("?group=A,C"));
    await waitFor(() => expect(searches(api).at(-1)).toBe("/api/v1/catalog/search?group=A,C&sort=recommended&pageSize=20"));
  });

  it("administrator sees a loading state for group C and can clear Tier alone after the new answer",async()=>{
    const admin:Me={...OPERATOR,user:{...OPERATOR.user,role:"administrator",organizationType:"imbc"}};
    let finish:(r:Response)=>void=()=>{};const pending=new Promise<Response>(resolve=>{finish=resolve});
    const api=stubApi({"GET /api/auth/me":{body:admin},"GET /api/v1/catalog/search":u=>u.searchParams.get("group")==="C"?pending:Response.json({items:[ITEM],total:1,page:1,pageSize:20})});
    const {router,user}=renderRoute("/admin/catalog?tier=tier_2",{locale:"en"});await screen.findByText(ITEM.nameRu);
    await user.click(document.getElementById("catalogue-tier-select")!);await user.click(await screen.findByRole("option",{name:en.portal.catalogue.tierAll}));
    await waitFor(()=>expect(new URLSearchParams(router.state.location.search).has("tier")).toBe(false));
    await router.navigate("/admin/catalog?group=C&tier=tier_2");
    await waitFor(()=>expect(searches(api).at(-1)).toContain("group=C"));
    expect(screen.queryByText(ITEM.nameRu)).toBeNull();expect(screen.queryByText(en.portal.catalogue.emptyTitle)).toBeNull();
    await act(async()=>finish(Response.json({items:[],total:0,page:1,pageSize:20})));
    await screen.findByText(en.portal.catalogue.emptyTitle);
    await user.click(document.getElementById("catalogue-tier-select")!);await user.click(await screen.findByRole("option",{name:en.portal.catalogue.tierAll}));
    await waitFor(()=>expect(router.state.location.search).toBe("?group=C"));
  });
  it("ADM-03: the administrator's company-work filter selects published cooperation without requesting private notes or visits", async () => {
    const admin:Me = {...OPERATOR,user:{...OPERATOR.user,role:"administrator",organizationType:"imbc"}};
    const api=stubApi({"GET /api/auth/me":{body:admin},"GET /api/v1/catalog/search":()=>Response.json({items:[],total:0,page:1,pageSize:20})});
    const {router,user}=renderRoute("/catalog",{locale:"en"});
    await screen.findByRole("button",{name:new RegExp(en.portal.catalogue.more)});
    await user.click(document.getElementById("catalogue-more-button")!);
    await user.click(document.getElementById("catalogue-admin-work-filter")!);
    expect(screen.queryByRole("checkbox",{name:en.privateWork.title.note})).toBeNull();
    expect(screen.queryByRole("checkbox",{name:en.privateWork.title.visit})).toBeNull();
    await user.click(await screen.findByRole("checkbox",{name:en.privateWork.title.cooperation}));
    await waitFor(()=>expect(new URLSearchParams(router.state.location.search).get("worksWith")).toBe("1,2,3"));
    await waitFor(()=>expect(searches(api).at(-1)).toContain("worksWith=1,2,3"));
    expect(searches(api).every(path=>!new URL(path,"http://localhost").searchParams.has("work"))).toBe(true);
    await user.click(screen.getByRole("checkbox",{name:en.privateWork.title.cooperation}));
    await waitFor(()=>expect(new URLSearchParams(router.state.location.search).has("worksWith")).toBe(false));
  });
  it("REV-04: «Статус профиля» — у эксперта IMBC: выбор пишет адрес и запрос, снимается чипом; у оператора поля нет", async () => {
    const EXPERT: Me = { ...OPERATOR, user: { ...OPERATOR.user, role: "expert", organizationType: "imbc", email: "sme@imbc.local" } };
    const api = stubApi({
      "GET /api/auth/me": { body: EXPERT },
      "GET /api/v1/catalog/search": () => Response.json({ items: [], total: 0, page: 1, pageSize: 20 }),
    });
    const { router, user } = renderRoute("/catalog", { locale: "en" });
    const text = en.portal.catalogue;
    await user.click(await screen.findByRole("button", { name: new RegExp(`^${text.profileStatus}`) }));
    await user.click(await screen.findByRole("checkbox", { name: text.profileStatuses.returned }));
    await user.click(await screen.findByRole("checkbox", { name: text.profileStatuses.draft }));
    await waitFor(() => expect(router.state.location.search).toBe("?profileStatus=returned,draft"));
    await waitFor(() => expect(searches(api).at(-1)).toBe("/api/v1/catalog/search?profileStatus=returned,draft&updateStatus=active,outdated&sort=recommended&pageSize=20"));
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: en.portal.catalogue.removeChip.replace("{label}", text.profileStatuses.draft) }));
    await waitFor(() => expect(router.state.location.search).toBe("?profileStatus=returned"));
    cleanup();
    stubCatalog();
    renderRoute("/catalog", { locale: "en" });
    await screen.findByRole("button", { name: new RegExp(`^${text.group}`) });
    expect(screen.queryByRole("button", { name: new RegExp(`^${text.profileStatus}`) })).toBeNull();
  });

  it.each([
    ["director", "imbc"],
    ["observer", "observer"],
  ] as const)("CAT-01: %s — набор «Ещё фильтры» прототипа (без сотрудничества и работы), у ГД нет «Статуса профиля»", async (role, organizationType) => {
    const actor: Me = { ...OPERATOR, user: { ...OPERATOR.user, role, organizationType } };
    const api = stubApi({
      "GET /api/auth/me": { body: actor },
      "GET /api/v1/catalog/search": () => Response.json({ items: [], total: 0, page: 1, pageSize: 20 }),
    });
    const { router, user } = renderRoute(role === "director" ? "/catalog?profileStatus=returned" : "/catalog", { locale: "en" });
    const text = en.portal.catalogue;
    await screen.findByRole("button", { name: new RegExp(`^${text.group}`) });
    expect(screen.queryByRole("button", { name: new RegExp(`^${text.profileStatus}`) })).toBeNull();
    const panel = await screen.findByRole("group", { name: text.advancedGroup, hidden: true });
    expect([...panel.querySelectorAll(".catalogue-advanced-grid > .catalogue-advanced-field > label")].map((label) => label.textContent)).toEqual([
      text.tnvedPrefix, text.kpvedPrefix, text.headcountMax, text.certificateUntil, text.unifiedRegister, text.verifiedOn, text.adata,
    ]);
    expect(screen.getByRole("switch", { name: text.inactive }).getAttribute("aria-checked")).toBe("false");
    if (role !== "director") return;
    // Условие сервера из старой ссылки остаётся видимым и снимается чипом, хотя поля нет (CAT-01).
    await waitFor(() => expect(searches(api).at(-1)).toBe("/api/v1/catalog/search?profileStatus=returned&updateStatus=active,outdated&sort=recommended&pageSize=20"));
    await user.click(screen.getByRole("button", { name: text.removeChip.replace("{label}", text.profileStatuses.returned) }));
    await waitFor(() => expect(router.state.location.search).toBe(""));
  });

  it("«Сбросить» очищает адрес и повторяет поиск без фильтров", async () => {
    const api = stubCatalog();
    const { router, user } = renderRoute("/catalog?region=KZ-ATY&surveyed=false&sort=region");

    await user.click(await screen.findByRole("button", { name: kk.portal.ui.reset }));

    await waitFor(() => expect(router.state.location.search).toBe(""));
    await waitFor(() => expect(searches(api).at(-1)).toBe("/api/v1/catalog/search?sort=recommended&pageSize=20"));
    expect(screen.queryByRole("button", { name: kk.portal.ui.reset })).toBeNull();
  });

  it("дата верификации — в формате языка (LANG-04)", async () => {
    stubCatalog();
    renderRoute("/catalog", { locale: "en" });

    const row = (await screen.findByText("ТОО Сталь")).closest("tr")!;
    const cells = within(row).getAllByRole("cell");
    // Портал пишет дату цифрами dd.MM.yyyy (правило фазы 0а, LANG-04): «Обновлено» — в ячейке «Актуальность».
    const fresh = cells[5]!;
    expect(cells[3]!.textContent).toContain("IMBC verification date: 12.11.2026");
    expect(within(row).queryByText("Steel LLP")).toBeNull(); // OPR-06: одно название, как в прототипе
    expect(within(row).getByText("980540000384")).toBeTruthy();
    expect(within(fresh).getByText(en.portal.catalogue.freshActive)).toBeTruthy();
    expect(within(fresh).getByText(en.catalog.pending)).toBeTruthy();
    expect(screen.getByText("1 company in the selection")).toBeTruthy();
  });

  it("пустой результат отличается от ошибки; постраничный переход (OPR-08)", async () => {
    const api = stubApi({
      "GET /api/auth/me": { body: OPERATOR },
      "GET /api/v1/catalog/search": (url) =>
        Response.json(
          url.searchParams.get("q") === "none"
            ? { items: [], total: 0, page: 1, pageSize: 25 }
            : { items: [ITEM], total: 60, page: Number(url.searchParams.get("page") ?? 1), pageSize: 25 },
        ),
      "GET /api/v1/dashboard": { body: DASHBOARD },
    });
    const { router, user } = renderRoute("/catalog", { locale: "en" });

    expect(await screen.findByText("1 / 3")).toBeTruthy();
    const prev = screen.getByRole("button", { name: en.portal.ui.previousPage });
    expect((prev as HTMLButtonElement).disabled).toBe(true);
    await user.click(screen.getByRole("button", { name: en.portal.ui.nextPage }));
    await waitFor(() => expect(router.state.location.search).toBe("?page=2"));
    expect(await screen.findByText("2 / 3")).toBeTruthy();
    await waitFor(() => expect(searches(api).at(-1)).toBe("/api/v1/catalog/search?sort=recommended&page=2&pageSize=20"));

    await router.navigate("/catalog?q=none");
    expect(await screen.findByText(en.portal.catalogue.emptyTitle)).toBeTruthy();
    // B-35, C-32 (SYS-05): one reset — in the toolbar; the empty state explains, it has no second reset.
    expect(screen.queryByRole("button", { name: en.portal.ui.resetFilters })).toBeNull();
    expect(screen.getAllByRole("button", { name: en.portal.ui.reset })).toHaveLength(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("сбой поиска — сообщение и повтор (OPR-08)", async () => {
    let fail = true;
    const api = stubApi({
      "GET /api/auth/me": { body: OPERATOR },
      "GET /api/v1/catalog/search": () =>
        fail
          ? Response.json({ status: 503, code: "unavailable", title: "unavailable" }, { status: 503 })
          : Response.json({ items: [ITEM], total: 1, page: 1, pageSize: 25 }),
      "GET /api/v1/dashboard": { body: DASHBOARD },
    });
    const { user } = renderRoute("/catalog", { locale: "en" });

    // Сбой отличается от пустого результата: role=alert и «Повторить» (OPR-08).
    expect((await screen.findByRole("alert")).textContent).toContain(en.portal.shell.loadError);
    expect(screen.queryByText(en.portal.catalogue.emptyTitle)).toBeNull();
    fail = false;
    await user.click(screen.getByRole("button", { name: en.portal.shell.retry }));
    expect(await screen.findByText("ТОО Сталь")).toBeTruthy();
    expect(searches(api)).toHaveLength(2);
  });

  it("селект «Уровень»: Tier 1/2/3; «Tier 3» — уровень компании или продукция Tier 3 (OPR-02, прототип tierMatches)", async () => {
    const api = stubCatalog();
    const { router, user } = renderRoute("/catalog?tier=tier_1", { locale: "en" });

    const tier = await screen.findByRole("button", {
      name: `${en.portal.catalogue.tierLabel}: ${en.portal.catalogue.tier.tier_1}`,
    });
    await user.click(tier);
    const options = await screen.findAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual([
      en.portal.catalogue.tierAll,
      en.portal.catalogue.tier.tier_1,
      en.portal.catalogue.tier.tier_2,
      en.portal.catalogue.tier.tier_3,
    ]);
    await user.click(screen.getByRole("option", { name: en.portal.catalogue.tier.tier_2 }));

    await waitFor(() => expect(router.state.location.search).toBe("?tier=tier_2"));
    await waitFor(() => expect(searches(api).at(-1)).toBe("/api/v1/catalog/search?tier=tier_2&sort=recommended&pageSize=20"));
    expect(catalogFilterSchema.parse({ tier: router.state.location.search.slice("?tier=".length) }).tier).toEqual([
      "tier_2",
    ]);
    await user.click(screen.getByRole("button", { name: `${en.portal.catalogue.tierLabel}: ${en.portal.catalogue.tier.tier_2}` }));
    await user.click(await screen.findByRole("option", { name: en.portal.catalogue.tier.tier_3 }));
    // Решение владельца 30.11.2026: у читателя продукции Tier 3 сервер объединяет оба признака через OR.
    await waitFor(() => expect(router.state.location.search).toBe("?tier=tier_3&productTier3=true"));
    await waitFor(() => expect(searches(api).at(-1)).toBe("/api/v1/catalog/search?tier=tier_3&productTier3=true&sort=recommended&pageSize=20"));

  });

  it("неизвестный тир в адресе не ломает страницу: значение отбрасывается до запроса", async () => {
    const api = stubCatalog();
    renderRoute("/catalog?tier=tier_4,tier_2&region=KZ-ATY", { locale: "en" });

    expect(await screen.findByText("ТОО Сталь")).toBeTruthy();
    expect(searches(api)).toEqual(["/api/v1/catalog/search?region=KZ-ATY&tier=tier_2&sort=recommended&pageSize=20"]);
    const tier = screen.getByRole("button", {
      name: `${en.portal.catalogue.tierLabel}: ${en.portal.catalogue.tier.tier_2}`,
    });
    expect(tier.textContent).toContain(en.portal.catalogue.tier.tier_2);
  });

  it("плашка Tier в ячейке «Проверка и Tier» — у каждой строки, и у unresponsive (OPR-06)", async () => {
    stubCatalog({
      items: [
        ITEM,
        {
          ...ITEM,
          profileId: "00000000-0000-4000-8000-000000000011",
          nameRu: "ТОО Труба",
          tier: "tier_2",
          updateStatus: "unresponsive",
          pendingChanges: false,
        },
      ],
      total: 2,
      page: 1,
      pageSize: 25,
    });
    renderRoute("/catalog", { locale: "ru" });

    expect(await screen.findByText("ТОО Труба")).toBeTruthy();
    const headers = screen.getAllByRole("columnheader").map((h) => h.textContent);
    const column = headers.indexOf(ru.portal.catalogue.columns.verification);
    expect(column).toBe(3);
    const tierCell = (name: string) => within(screen.getByText(name).closest("tr")!).getAllByRole("cell")[column]!;
    expect(within(tierCell("ТОО Сталь")).getByText(ru.portal.catalogue.tier.tier_1)).toBeTruthy();
    const unresponsive = tierCell("ТОО Труба");
    expect(within(unresponsive).getByText(ru.portal.catalogue.tier.tier_2)).toBeTruthy();
    expect(within(unresponsive).getByText(ru.portal.catalogue.verified)).toBeTruthy();
    // Длинная подпись остаётся в фильтре: в таблице только короткая плашка.
    expect(within(screen.getByRole("table")).queryByText(ru.catalog.tierValue.tier_2)).toBeNull();
    expect(unresponsive.querySelector('.badge')).toBeTruthy();
    // «Без ответа» — отдельная плашка (UPD-06), не «Требуется обновление».
    const row = screen.getByText("ТОО Труба").closest("tr")!;
    expect(within(row).getByText(ru.portal.catalogue.freshUnresponsive)).toBeTruthy();
    expect(within(row).queryByText(ru.portal.catalogue.freshOutdated)).toBeNull();
  });

  it("пока идёт поиск — скелет на всю ширину таблицы, по числу колонок", async () => {
    stubApi({
      "GET /api/auth/me": { body: OPERATOR },
      "GET /api/v1/catalog/search": () => new Promise<Response>(() => {}) as unknown as Response,
      "GET /api/v1/dashboard": { body: DASHBOARD },
    });
    renderRoute("/catalog", { locale: "en" });

    const skeleton = await screen.findByRole("status", { name: en.portal.ui.loading });
    const rows = skeleton.querySelectorAll("tbody tr");
    expect(rows).toHaveLength(6);
    for (const row of rows) expect(row.querySelectorAll("td")).toHaveLength(8);
  });

  it("ссылка из строки каталога ведёт на /companies/:id, «Назад» возвращает фильтры (OPR-06)", async () => {
    const company: CompanyPage = {
      ...ITEM,
      tnvedCodes: ["7208"],
      headcountTotal: null,
      certificates: [{ type: "ST-KZ", validUntil: null }],
      unifiedRegister: false,
      verifiedAt: "2026-11-11T20:00:00Z",
      companyPhone: null,
      companyEmail: null,
      focalPoint: null,
    };
    const api = stubApi({
      "GET /api/auth/me": { body: OPERATOR },
      "GET /api/v1/catalog/search": () => Response.json({ items: [ITEM], total: 1, page: 1, pageSize: 25 }),
      "GET /api/v1/dashboard": { body: DASHBOARD },
      [`GET /api/v1/catalog/companies/${ITEM.profileId}`]: { body: company },
    });
    const { router, user } = renderRoute("/catalog?region=KZ-ATY&sort=verified_at", { locale: "en" });

    const link = await screen.findByRole("link", { name: ITEM.nameRu });
    expect(link.getAttribute("href")).toBe(`/companies/${ITEM.profileId}`);
    await user.click(link);

    expect(await screen.findByRole("heading", { level: 1, name: ITEM.nameEn })).toBeTruthy();
    expect(router.state.location.pathname).toBe(`/companies/${ITEM.profileId}`);
    // «Назад» — первая ссылка крошек профиля (в меню оболочки ссылка с тем же названием ведёт на /catalog без фильтров).
    const back = within(document.querySelector(".profile-breadcrumbs") as HTMLElement).getByRole("link", {
      name: en.portal.company.root,
    });
    expect(back.getAttribute("href")).toBe("/catalog?region=KZ-ATY&sort=verified_at");

    await user.click(back);
    expect(await screen.findByRole("heading", { name: en.portal.catalogue.title })).toBeTruthy();
    expect(router.state.location.search).toBe("?region=KZ-ATY&sort=verified_at");
    await waitFor(() => expect(searches(api).at(-1)).toBe("/api/v1/catalog/search?region=KZ-ATY&sort=verified_at&pageSize=20"));
  });

  it("регионы фильтра — коды из дашборда с подписями справочника, порядок по подписи (ADM-08)", async () => {
    stubApi({
      "GET /api/auth/me": { body: OPERATOR },
      "GET /api/v1/catalog/search": () => Response.json({ items: [ITEM], total: 1, page: 1, pageSize: 25 }),
      "GET /api/v1/dashboard": { body: DASHBOARD },
      "GET /api/v1/dictionaries/region/choices": {
        body: {
          items: [
            { id: "00000000-0000-4000-8000-000000000031", code: "KZ-ATY", name: "Atyrau region", parentCode: null },
            { id: "00000000-0000-4000-8000-000000000032", code: "KZ-MAN", name: "Aktau region", parentCode: null },
          ],
          total: 2,
          page: 1,
          pageSize: 100,
        },
      },
    });
    const { user } = renderRoute("/catalog", { locale: "en" });

    // Дашборд даёт KZ-ATY, KZ-MAN; по подписям порядок обратный: Aktau, Atyrau.
    await waitFor(() => expect(screen.getByRole("button", { name: en.portal.catalogue.region })).toBeTruthy());
    await user.click(screen.getByRole("button", { name: en.portal.catalogue.region }));
    const panel = await screen.findByRole("checkbox", { name: "Aktau region" });
    const names = within(panel.closest(".thin-scroll") as HTMLElement)
      .getAllByRole("checkbox")
      .map((box) => box.closest("label")!.textContent);
    expect(names).toEqual(["Aktau region", "Atyrau region"]);
  });
});

describe("заголовок и счётчик при неподтверждённом сеансе (OPR-05, OPR-08)", () => {
  it("после 409 catalog_context_changed подзаголовка с числом нет", async () => {
    let stage: "open" | "changed" = "open";
    stubApi({
      // После смены контекста проверка сеанса не завершается: данные поиска прежнего контекста остаются в кэше.
      "GET /api/auth/me": () => (stage === "open" ? Response.json(OPERATOR) : (new Promise<Response>(() => {}) as unknown as Response)),
      "GET /api/v1/catalog/search": () => Response.json({ items: [ITEM], total: 1, page: 1, pageSize: 25 }),
      "GET /api/v1/dashboard": { body: DASHBOARD },
      // 409 приходит от другого чтения каталога (справочник), поиск остаётся в кэше.
      "GET /api/v1/dictionaries/region/choices": () =>
        stage === "open"
          ? Response.json({ items: [], total: 0, page: 1, pageSize: 100 })
          : Response.json({ code: "catalog_context_changed" }, { status: 409 }),
    });
    const { queryClient } = renderRoute("/catalog", { locale: "en" });
    expect(await screen.findByText("1 company in the selection")).toBeTruthy();

    stage = "changed";
    await act(async () => {
      await queryClient.invalidateQueries({ predicate: ({ queryKey }) => queryKey[0] === "catalog" && queryKey.includes("dictionary") && queryKey.includes("region") });
    });
    await waitFor(() => expect(screen.queryByText("1 company in the selection")).toBeNull());
    expect(screen.queryByRole("table")).toBeNull();
  });

  // Страница без оболочки: она сама отвечает за заголовок, пока сеанс не подтверждён.
  const bare = (name: string, me: () => Response | Promise<Response>) =>
    it(name, async () => {
      stubApi({ "GET /api/auth/me": me });
      renderRoute("/catalog", { locale: "en", routes: [{ path: "/catalog", element: <CataloguePage /> }] });
      expect(await screen.findByRole("heading", { level: 1, name: en.portal.catalogue.title })).toBeTruthy();
      expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
      expect(document.title).toBe(`${en.portal.catalogue.title} · ${en.common.appName}`);
      expect(screen.queryByRole("table")).toBeNull();
      expect(screen.queryByRole("button", { name: en.portal.catalogue.copyLink })).toBeNull();
      expect(document.querySelector('section[data-screen="OP-02"] .page-header .section-subtitle')).toBeNull();
      expect(document.querySelector('section[data-screen="OP-02"] .page-header button, section[data-screen="OP-02"] .page-header a')).toBeNull();
    });
  bare("сеанс проверяется — один заголовок, без таблицы и действий", () => new Promise<Response>(() => {}) as unknown as Response);
  bare("403 — один заголовок и сообщение", () => Response.json({ status: 403, code: "forbidden", title: "forbidden" }, { status: 403 }));
  bare("шлюзы входа не пройдены — один заголовок и сообщение", () => Response.json({ ...OPERATOR, gates: { mfa: false, responsibility: false } }));
});

/**
 * Ключи catalogFilterSchema, у которых в интерфейсе пока нет поля. Страница строит запрос из
 * catalogParsers, поэтому такой ключ из адреса в API не уходит. Добавляя поле, перенесите ключ
 * в catalogParsers (src/lib/catalog-params.ts) и в SAMPLES ниже.
 */
const KEYS_WITHOUT_CONTROL: string[] = [
];

/** Значение каждого ключа, который знает интерфейс, — не по умолчанию, в формате адреса. */
const SAMPLES: Record<keyof typeof catalogParsers, string> = {
  register: "published",
  profileStatus: "under_review,returned",
  q: "металл",
  region: "KZ-ATY,KZ-MAN",
  group: "A,none",
  type: "A-01,A-02",
  cert: "ST-KZ,ISO",
  surveyed: "true",
  eondiris: "yes",
  tier: "tier_1,tier_2",
  productTier3: "true",
  agarYear: "2026",
  agarStatus: "under_assessment",
  unifiedRegister: "false",
  tnved: "7308",
  kpved: "25.1",
  oked: "25.11,25.12",
  worksWith: "0,2",
  work: "notes,visits",
  headcountMin: "0",
  headcountMax: "120",
  certValidUntil: "2026-12-30",
  certAnyStatus: "true",
  verifiedFrom: "2026-01-01",
  verifiedTo: "2026-12-31",
  updateStatus: "active,outdated",
  adata: "yes",
  assessment: "20-40,80-100",
  sort: "verified_at",
  dir: "desc",
  page: "2",
  pageSize: "50",
};

describe("контракт адреса каталога и catalogFilterSchema (OPR-05)", () => {
  it("каждый ключ схемы либо обрабатывает интерфейс, либо явно назван ключом без поля", () => {
    const handled = Object.keys(catalogParsers);
    const schema = Object.keys(catalogFilterSchema.shape);
    expect(schema.filter((key) => !handled.includes(key) && !KEYS_WITHOUT_CONTROL.includes(key))).toEqual([]);
    // Списки не устаревают: ключ не в обоих сразу, и в каждом — только ключи схемы.
    expect(handled.filter((key) => !schema.includes(key))).toEqual([]);
    expect(KEYS_WITHOUT_CONTROL.filter((key) => !schema.includes(key) || handled.includes(key))).toEqual([]);
  });

  it("адрес с каждым известным ключом даёт в API тот же запрос; схема разбирает его без ошибок", async () => {
    const query = `?${new URLSearchParams(SAMPLES)}`;
    expect(catalogFilterSchema.safeParse(Object.fromEntries(new URLSearchParams(SAMPLES))).success).toBe(true);
    const api = stubCatalog();
    renderRoute(`/catalog${query}`);

    await waitFor(() => expect(searches(api)).toHaveLength(1));
    const sent = new URL(searches(api)[0], window.location.origin).searchParams;
    expect([...sent].sort()).toEqual(Object.entries(SAMPLES).sort());
  });

  it("ключи без поля в интерфейсе в запрос не попадают", async () => {
    const api = stubCatalog();
    renderRoute("/catalog?region=KZ-ATY&unknown=25.1");

    await waitFor(() => expect(searches(api)).toEqual(["/api/v1/catalog/search?region=KZ-ATY&sort=recommended&pageSize=20"]));
  });

  it("selects multiple translated commodity types while sending stable dictionary codes and resetting the page", async () => {
    const api = stubApi({
      "GET /api/auth/me": { body: OPERATOR },
      "GET /api/v1/catalog/search": { body: { items: [ITEM], total: 1, page: 1, pageSize: 25 } },
      "GET /api/v1/dashboard": { body: DASHBOARD },
      "GET /api/v1/dictionaries/commodity_type/choices": {
        body: {
          items: [
            { id: "00000000-0000-4000-8000-000000000021", code: "A-01", name: "Pipes", parentCode: "A" },
            { id: "00000000-0000-4000-8000-000000000022", code: "A-02", name: "Fittings", parentCode: "A" },
          ],
          total: 2,
          page: 1,
          pageSize: 100,
        },
      },
    });
    const { router, user } = renderRoute("/catalog?page=3", { locale: "en" });
    await user.click(await screen.findByRole("button", { name: en.portal.catalogue.type }));
    await user.click(await screen.findByRole("checkbox", { name: "Pipes" }));
    await user.click(await screen.findByRole("checkbox", { name: "Fittings" }));
    await waitFor(() => expect(router.state.location.search).toBe("?type=A-01,A-02"));
    await waitFor(() => expect(searches(api).at(-1)).toBe("/api/v1/catalog/search?type=A-01,A-02&sort=recommended&pageSize=20"));
  });

  it("keeps an invalid copied range visible, then searches after correction", async () => {
    const api = stubCatalog();
    const { router, user } = renderRoute("/catalog?headcountMin=80&headcountMax=20", { locale: "en" });
    expect((await screen.findByRole("alert")).textContent).toContain(en.catalog.filters.invalid);
    expect(searches(api)).toEqual([]);
    // CAT-01: «Minimum headcount» has no field any more; the copied bound is a chip under «Other Selection Criteria».
    expect(screen.getByRole("spinbutton", { name: en.catalog.filters.headcountMin })).toHaveProperty("value","80");
    const summary = document.querySelector("[data-catalogue-extra-summary]") as HTMLElement;
    expect(within(summary).getByText(en.portal.catalogue.otherConditions)).toBeTruthy();
    await user.click(within(summary).getByRole("button", { name: `Clear: ${en.catalog.filters.headcountMin}: 80` }));
    await waitFor(() => expect(router.state.location.search).toBe("?headcountMax=20"));
    await waitFor(() => expect(searches(api).at(-1)).toBe("/api/v1/catalog/search?headcountMax=20&sort=recommended&pageSize=20"));
    expect(screen.queryByText(en.catalog.filters.invalid)).toBeNull();
  });

  it("OP-02: the product cell has no group / HS code line (prototype); site survey is shown under the tier", async () => {
    stubCatalog();
    renderRoute("/catalog", { locale: "en" });
    const row = (await screen.findByRole("link", { name: ITEM.nameRu })).closest("tr")!;
    expect(row.textContent).not.toContain("HS Code");
    expect(within(row).getByText(en.portal.catalogue.surveyed)).toBeTruthy();
  });
});
