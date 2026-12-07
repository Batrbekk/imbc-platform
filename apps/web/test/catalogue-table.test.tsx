// Каталог OP-02: размер страницы, ячейки по прототипу, сортировка, меню строки, внутренняя выдача, телефон (OPR-05, OPR-06, OPR-08, GEN-08, NFR-14).
import type { CatalogPage, InternalCatalogPage } from "@imbc/contracts";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, type Mock, vi } from "vitest";

import type { Me } from "@/lib/session";
import { dismissAllToasts } from "@/portal/ui/toast-store";

import en from "../messages/en.json";
import kk from "../messages/kk.json";
import ru from "../messages/ru.json";
import { stubApi } from "./support/api";
import { mockSmallScreen } from "./support/media";
import { renderRoute } from "./support/render";

vi.mock("@/lib/leave-app", () => ({ leaveApp: vi.fn(), reloadApp: vi.fn() }));

afterEach(() => {
  vi.clearAllMocks();
  toast.dismiss();
  // Уведомления набора портала тоже живут в модуле: не переносим их в следующий тест.
  dismissAllToasts();
});

const user = (role: Me["user"]["role"], organizationType: Me["user"]["organizationType"]): Me => ({
  user: {
    id: "00000000-0000-4000-8000-000000000001",
    email: `${role}@${organizationType}.local`,
    fullName: "Пользователь",
    role,
    organizationId: "00000000-0000-4000-8000-000000000002",
    organizationType,
    locale: "ru",
  },
  gates: { mfa: true, responsibility: true },
  homePath: "/dashboard",
  otpDelivery: "email",
});
const OPERATOR = user("operator", "operator");
const OBSERVER = user("observer", "observer");
const EXPERT = user("expert", "imbc");

const ID = "00000000-0000-4000-8000-000000000010";
const ITEM = {
  profileId: ID,
  bin: "980540000384",
  nameEn: "Steel LLP",
  nameRu: "ТОО Сталь",
  region: "KZ-ATY",
  regions: ["KZ-ATY", "KZ-MAN"],
  view: "public",
  commodityGroups: ["A", "B"],
  mainTnved: "7208",
  certificateTypes: ["ST-KZ"],
  siteSurveyed: true,
  tier: "tier_1",
  verifiedAt: "2026-11-11T20:00:00Z",
  updateStatus: "active",
  pendingChanges: false,
  worksWithCount: 0,
  productSummary: {
    count: 3,
    first: {
      nameRu: "Труба стальная",
      nameEn: "Steel pipe",
      commodityType: { code: "A-01", names: { kk: null, ru: "Трубы", en: "Pipes" } },
    },
  },
};
const publicPage = (items: object[] = [ITEM], total = items.length) =>
  ({ contractVersion: 2, view: "public", items, total, page: 1, pageSize: 20 }) as unknown as CatalogPage;

const DICTIONARIES = {
  "GET /api/v1/dictionaries/region/choices": {
    body: {
      items: [
        { id: "00000000-0000-4000-8000-000000000021", code: "KZ-ATY", name: "Атырауская область", parentCode: null },
        { id: "00000000-0000-4000-8000-000000000022", code: "KZ-MAN", name: "Мангистауская область", parentCode: null },
        { id: "00000000-0000-4000-8000-000000000023", code: "KZ-AKM", name: "Акмолинская область", parentCode: null },
      ],
      total: 3,
      page: 1,
      pageSize: 100,
    },
  },
  "GET /api/v1/dictionaries/certificate_type/choices": {
    body: {
      items: [{ id: "00000000-0000-4000-8000-000000000024", code: "ST-KZ", name: "Сертификат СТ-KZ", parentCode: null }],
      total: 1,
      page: 1,
      pageSize: 100,
    },
  },
};
const DASHBOARD = {
  total: 1,
  byRegion: [{ region: "KZ-ATY", count: 1 }],
  byCommodityGroup: [],
  siteSurveyed: 0,
  unifiedRegister: 0,
  updateStatus: { active: 0, outdated: 0, unresponsive: 0 },
  tier: { tier_1: 1, tier_2: 0 },
  generatedAt: "2026-11-11T10:00:00Z",
};

function stub(me: Me, page: CatalogPage | InternalCatalogPage = publicPage(), extra: Record<string, never> = {}) {
  return stubApi({
    "GET /api/auth/me": { body: me },
    "GET /api/v1/catalog/search": () => Response.json(page),
    "GET /api/v1/dashboard": { body: DASHBOARD },
    ...DICTIONARIES,
    ...extra,
  });
}
const searches = (api: Mock<typeof fetch>) =>
  api.mock.calls.map(([url]) => String(url)).filter((url) => url.startsWith("/api/v1/catalog/search"));
const rowOf = async (name: string) => (await screen.findByText(name)).closest("tr")!;

describe("размер страницы (OPR-06)", () => {
  it("pageSize по умолчанию уходит в API, но не в адрес", async () => {
    const api = stub(OPERATOR);
    const { router } = renderRoute("/catalog?region=KZ-ATY", { locale: "ru" });
    await waitFor(() => expect(searches(api)).toEqual(["/api/v1/catalog/search?region=KZ-ATY&updateStatus=active,outdated&sort=recommended&pageSize=20"]));
    expect(router.state.location.search).toBe("?region=KZ-ATY");
  });

  it("на телефоне по умолчанию 10", async () => {
    mockSmallScreen(true);
    const api = stub(OPERATOR);
    const { router } = renderRoute("/catalog?region=KZ-ATY", { locale: "ru" });
    await waitFor(() => expect(searches(api)).toEqual(["/api/v1/catalog/search?region=KZ-ATY&updateStatus=active,outdated&sort=recommended&pageSize=10"]));
    expect(router.state.location.search).toBe("?region=KZ-ATY");
  });

  it("выбранный размер страницы попадает в адрес, в запрос и в ссылку; страница сбрасывается", async () => {
    const api = stub(OPERATOR, publicPage([ITEM], 90));
    const { router, user: actor } = renderRoute("/catalog?page=3", { locale: "ru" });
    await waitFor(() => expect(searches(api)).toEqual(["/api/v1/catalog/search?updateStatus=active,outdated&sort=recommended&page=3&pageSize=20"]));
    // Без выбора размера адрес (ссылка на выборку, OPR-05) его не содержит.
    expect(router.state.location.search).toBe("?page=3");

    await actor.click(await screen.findByRole("button", { name: /^20$/ }));
    await actor.click(await screen.findByRole("option", { name: "50" }));

    await waitFor(() => expect(router.state.location.search).toBe("?pageSize=50"));
    await waitFor(() => expect(searches(api).at(-1)).toBe("/api/v1/catalog/search?updateStatus=active,outdated&sort=recommended&pageSize=50"));
    // Один запрос на смену размера: промежуточного «?page=3&pageSize=50» нет.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(searches(api)).toEqual(["/api/v1/catalog/search?updateStatus=active,outdated&sort=recommended&page=3&pageSize=20", "/api/v1/catalog/search?updateStatus=active,outdated&sort=recommended&pageSize=50"]);
    expect(router.state.location.search).toBe("?pageSize=50");
  });

  it("неизвестный размер из адреса отбрасывается", async () => {
    const api = stub(OPERATOR);
    renderRoute("/catalog?pageSize=30", { locale: "ru" });
    await waitFor(() => expect(searches(api)).toEqual(["/api/v1/catalog/search?updateStatus=active,outdated&sort=recommended&pageSize=20"]));
  });
});

it("offers one ST-KZ certificate filter alongside dictionary entries, even for a legacy spelling", async () => {
  const api = stub(OPERATOR, publicPage(), {
    "GET /api/v1/dictionaries/certificate_type/choices": { body: {
      items: ["Other", "CT-KZ", "API"].map((code, i) => ({ id: "00000000-0000-4000-8000-00000000000" + i, code, name: code, parentCode: null })),
      total: 3, page: 1, pageSize: 100,
    } },
  } as never);
  const {user} = renderRoute("/catalog", {locale:"ru"});
  await rowOf(ITEM.nameRu);
  await user.click(document.querySelector<HTMLButtonElement>("#catalogue-cert-select")!);
  expect(screen.queryByRole("option", {name:"CT-KZ"})).toBeNull();
  expect(screen.getByRole("option", {name:"Other"})).toBeTruthy();
  await user.click(screen.getByRole("option", {name:"СТ-KZ"}));
  await waitFor(() => expect(searches(api).at(-1)).toContain("cert=ST-KZ"));
});

describe("ячейки по прототипу (OPR-06)", () => {
  it("desktop cards reuse the result page, keep the view in the address and open the profile without reading files", async () => {
    const api = stub(OPERATOR);
    const { router, user: actor } = renderRoute("/catalog?region=KZ-ATY", { locale: "ru" });
    await rowOf(ITEM.nameRu);
    const toggle = screen.getByRole("group", { name: ru.portal.catalogue.view.label });
    expect(toggle.getAttribute("data-slot")).toBeNull(); // OP-02 styles target the native two-button view toggle.
    expect(toggle.querySelector(":scope > button[data-fv='cards'] i.ph-squares-four")).toBeTruthy();
    expect(within(toggle).getByRole("button", { name: ru.portal.catalogue.view.table }).getAttribute("aria-pressed")).toBe("true");
    await actor.click(within(toggle).getByRole("button", { name: ru.portal.catalogue.view.cards }));
    const card = await screen.findByRole("article");
    expect(screen.queryByRole("table")).toBeNull();
    expect(within(card).queryByRole("img")).toBeNull();
    expect(within(card).getByText("Трубы")).toBeTruthy();
    expect(within(card).getByText(ru.portal.catalogue.view.items.replace("{count}", "3"))).toBeTruthy();
    await waitFor(() => expect(card.textContent).toContain("Атырауская область, Мангистауская область"));
    expect(within(card).getByRole("button", { name: ru.portal.catalogue.copyBin })).toBeTruthy();
    expect(within(card).getByRole("link", { name: ITEM.nameRu }).getAttribute("href")).toBe(`/companies/${ID}`);
    expect(searches(api)).toEqual(["/api/v1/catalog/search?region=KZ-ATY&updateStatus=active,outdated&sort=recommended&pageSize=20"]);
    expect(api.mock.calls.some(([url]) => /\/v1\/(companies|files|catalog\/companies)\//.test(String(url)))).toBe(false);
    await waitFor(() => expect(router.state.location.search).toBe("?region=KZ-ATY&view=cards"));
    await actor.click(within(card).getByRole("link", { name: ru.portal.ui.rowActions.profile }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/companies/${ID}`));
    expect(router.state.location.state).toEqual({ from: "?region=KZ-ATY&view=cards" });
  });

  it("регион, продукция и сертификаты подписаны справочниками и ведут во вкладки профиля", async () => {
    stub(OPERATOR);
    renderRoute("/catalog", { locale: "ru" });
    const row = await rowOf("ТОО Сталь");
    await waitFor(() => expect(within(row).getByText("Атырауская область")).toBeTruthy());
    expect(within(row).queryByText("KZ-ATY")).toBeNull();
    expect(within(row).getByText(ru.portal.catalogue.moreRegions.replace("{count}", "1"))).toBeTruthy();
    // Продукция: вид из сводки, название подзаголовком, остальные позиции — ссылкой.
    expect(within(row).getByText("Трубы")).toBeTruthy();
    expect(within(row).getByText("Труба стальная").className).toContain("catalogue-product-description");
    const more = within(row).getByRole("link", { name: ru.portal.catalogue.moreProducts.replace("{count}", "2") });
    expect(more.getAttribute("href")).toBe(`/companies/${ID}?tab=products`);
    // OP-02: строки «Группа · ТН ВЭД» в ячейке прототипа нет.
    expect(row.textContent).not.toContain("ТН ВЭД");
    // Сертификаты.
    const certificates = await within(row).findByRole("link", { name: "Сертификат СТ-KZ" });
    expect(certificates.getAttribute("href")).toBe(`/companies/${ID}?tab=docs`);
    // Название и БИН.
    expect(within(row).queryByText("Steel LLP")).toBeNull(); // OPR-06: одно название, как в прототипе
    expect(within(row).getByRole("button", { name: ru.portal.catalogue.copyBin })).toBeTruthy();
    expect(within(row).getByText(ru.portal.catalogue.surveyed)).toBeTruthy();
  });

  it("название на английском для интерфейса en; название не повторяет вид", async () => {
    stub(OPERATOR, publicPage([{ ...ITEM, productSummary: { count: 1, first: { nameRu: "Трубы", nameEn: "Pipes", commodityType: ITEM.productSummary.first.commodityType } } }]));
    renderRoute("/catalog", { locale: "en" });
    const row = await rowOf("ТОО Сталь");
    expect(within(row).getByText("Pipes")).toBeTruthy();
    expect(row.querySelector(".catalogue-product-description")).toBeNull();
    expect(within(row).queryByText(/More items/)).toBeNull();
  });

  it("без productSummary — вид товара «—», без строки групп и кода (OP-02)", async () => {
    const { productSummary: _omit, ...withoutSummary } = ITEM;
    void _omit;
    stub(OPERATOR, publicPage([withoutSummary]));
    renderRoute("/catalog", { locale: "ru" });
    const row = await rowOf("ТОО Сталь");
    const cell = row.querySelectorAll("td")[3]!;
    expect(cell.textContent).toBe("—");
  });

  it("MAN-06/MAN-09: если источники не вернули название, рядом с БИН — «Название не подтверждено источником»", async () => {
    stub(OPERATOR, publicPage([{ ...ITEM, nameRu: ITEM.bin, nameEn: ITEM.bin }, { ...ITEM, profileId: "00000000-0000-4000-8000-000000000011" }]));
    renderRoute("/catalog", { locale: "ru" });
    const unnamed = (await screen.findAllByText(ITEM.bin)).map((n) => n.closest("tr")!).find((tr) => tr.querySelector("a")?.textContent === ITEM.bin)!;
    expect(within(unnamed).getByText(ru.portal.catalogue.nameUnconfirmed)).toBeTruthy();
    expect(within(await rowOf("ТОО Сталь")).queryByText(ru.portal.catalogue.nameUnconfirmed)).toBeNull();
  });

  it("без ответа — отдельная плашка, дата — «Обновлено» из verifiedAt", async () => {
    stub(OPERATOR, publicPage([{ ...ITEM, updateStatus: "unresponsive", pendingChanges: true }]));
    renderRoute("/catalog", { locale: "ru" });
    const cell = (await rowOf("ТОО Сталь")).querySelectorAll("td")[6] as HTMLElement;
    expect(within(cell).getByText(ru.portal.catalogue.freshUnresponsive)).toBeTruthy();
    expect(cell.textContent).toContain("Обновлено 12.11.2026");
    expect(cell.querySelectorAll(".catalogue-update-date")).toHaveLength(2);
  });
});

describe("сортировка по заголовкам (OPR-06)", () => {
  it("OP-02: сортируют шесть столбцов прототипа, повторное нажатие меняет направление; «Форма» — без сортировки", async () => {
    const api = stub(OPERATOR);
    const { router, user: actor } = renderRoute("/catalog", { locale: "en" });
    await rowOf("ТОО Сталь");

    const header = (name: string) => screen.getAllByRole("columnheader").find((h) => h.textContent === name)!;
    // «Рекомендуемые» по умолчанию: у столбцов направления нет, в API — sort=recommended.
    for (const key of ["name", "region", "product", "verification", "certificates", "fresh"] as const)
      expect(header(en.portal.catalogue.columns[key]).getAttribute("aria-sort")).toBe("none");
    expect(within(header(en.portal.catalogue.columns.legalForm)).queryByRole("button")).toBeNull();
    expect(searches(api).at(-1)).toBe("/api/v1/catalog/search?updateStatus=active,outdated&sort=recommended&pageSize=20");

    await actor.click(within(header(en.portal.catalogue.columns.region)).getByRole("button"));
    await waitFor(() => expect(router.state.location.search).toBe("?sort=region"));
    await waitFor(() => expect(searches(api).at(-1)).toBe("/api/v1/catalog/search?updateStatus=active,outdated&sort=region&pageSize=20"));
    expect(header(en.portal.catalogue.columns.region).getAttribute("aria-sort")).toBe("ascending");

    // Повторное нажатие — по убыванию, третье — снова по возрастанию.
    await actor.click(within(header(en.portal.catalogue.columns.region)).getByRole("button"));
    await waitFor(() => expect(router.state.location.search).toBe("?sort=region&dir=desc"));
    await waitFor(() => expect(searches(api).at(-1)).toBe("/api/v1/catalog/search?updateStatus=active,outdated&sort=region&dir=desc&pageSize=20"));
    expect(header(en.portal.catalogue.columns.region).getAttribute("aria-sort")).toBe("descending");
    await actor.click(within(header(en.portal.catalogue.columns.region)).getByRole("button"));
    await waitFor(() => expect(router.state.location.search).toBe("?sort=region"));

    // Другой столбец — по возрастанию; «Проверка и Tier» — sort=tier.
    await actor.click(within(header(en.portal.catalogue.columns.verification)).getByRole("button"));
    await waitFor(() => expect(router.state.location.search).toBe("?sort=tier"));
    expect(header(en.portal.catalogue.columns.verification).getAttribute("aria-sort")).toBe("ascending");
    expect(screen.getByRole("button", { name: `Sort: ${en.portal.catalogue.columns.verification}` })).toBeTruthy();
  });

  it("OP-02: список «Сортировка» — «Рекомендуемые» и шесть столбцов (по алфавиту, как `F.choice` прототипа); старая ссылка verified_at — «Актуальность»", async () => {
    stub(OPERATOR);
    const { router, user: actor } = renderRoute("/catalog?sort=verified_at", { locale: "en" });
    await rowOf("ТОО Сталь");
    const header = (name: string) => screen.getAllByRole("columnheader").find((h) => h.textContent === name)!;
    expect(header(en.portal.catalogue.columns.fresh).getAttribute("aria-sort")).toBe("descending");
    await actor.click(screen.getByRole("button", { name: `Sort: ${en.portal.catalogue.columns.fresh}` }));
    const options = (await screen.findAllByRole("option")).map((option) => option.textContent?.trim());
    const c = en.portal.catalogue.columns;
    expect(options).toEqual([en.portal.catalogue.sortRecommended, c.name, c.region, c.product, c.verification, c.certificates, c.fresh].sort((a, b) => a.localeCompare(b, "en")));
    await actor.click(screen.getByRole("option", { name: en.portal.catalogue.sortRecommended }));
    await waitFor(() => expect(router.state.location.search).toBe(""));
  });
});

describe("меню строки (GEN-08)", () => {
  const open = async (actor: ReturnType<typeof renderRoute>["user"]) =>
    actor.click(await screen.findByRole("button", { name: ru.portal.ui.rowActions.forRow.replace("{name}", "ТОО Сталь") }));

  it("оператор: «Запросить данные» открывает шторку запроса поверх каталога (OPR-26)", async () => {
    stub(OPERATOR);
    const { router, user: actor } = renderRoute("/catalog?region=KZ-ATY", { locale: "ru" });
    await open(actor);
    expect(screen.getByRole("menuitem", { name: ru.portal.ui.rowActions.profile })).toBeTruthy();
    await actor.click(screen.getByRole("menuitem", { name: ru.portal.ui.rowActions.requestData }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(ru.portalInquiries.newManufacturer)).toBeTruthy();
    expect(router.state.location.pathname).toBe("/catalog");
    expect(router.state.location.search).toBe("?region=KZ-ATY");
  });

  it("«Открыть профиль» возвращает фильтры через state.from", async () => {
    stub(OPERATOR);
    const { router, user: actor } = renderRoute("/catalog?region=KZ-ATY", { locale: "ru" });
    await open(actor);
    await actor.click(screen.getByRole("menuitem", { name: ru.portal.ui.rowActions.profile }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/companies/${ID}`));
    expect(router.state.location.state).toEqual({ from: "?region=KZ-ATY" });
  });

  it("наблюдатель: только «Открыть профиль»", async () => {
    stub(OBSERVER);
    const { user: actor } = renderRoute("/catalog", { locale: "ru" });
    await open(actor);
    expect(screen.getByRole("menuitem", { name: ru.portal.ui.rowActions.profile })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: ru.portal.ui.rowActions.requestData })).toBeNull();
  });

  it("эксперт: только «Открыть профиль»", async () => {
    stub(EXPERT, {
      contractVersion: 2, view: "internal", total: 1, page: 1, pageSize: 20,
      items: [{ ...ITEM, view: "internal", productSummary: undefined, profileStatus: "published", published: true }],
    } as unknown as InternalCatalogPage);
    const { user: actor } = renderRoute("/catalog", { locale: "ru" });
    await open(actor);
    expect(screen.getByRole("menuitem", { name: ru.portal.ui.rowActions.profile })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: ru.portal.ui.rowActions.requestData })).toBeNull();
  });

  it("оператор на телефоне: пункта «Запросить данные» нет", async () => {
    mockSmallScreen(true);
    stub(OPERATOR);
    const { user: actor } = renderRoute("/catalog", { locale: "ru" });
    await open(actor);
    expect(screen.getByRole("menuitem", { name: ru.portal.ui.rowActions.profile })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: ru.portal.ui.rowActions.requestData })).toBeNull();
  });
});

describe("внутренняя выдача эксперта (OPR-06, IMBC-22)", () => {
  const internal = (over: object) =>
    ({
      contractVersion: 2, view: "internal", total: 1, page: 1, pageSize: 20,
      items: [{ ...ITEM, view: "internal", productSummary: undefined, profileStatus: "draft", published: false, ...over }],
    }) as unknown as InternalCatalogPage;

  it("пустые tier и updateStatus — «—», без «Проверен» при verifiedAt null", async () => {
    stub(EXPERT, internal({ tier: null, updateStatus: null, verifiedAt: null, nameEn: null, siteSurveyed: null, pendingChanges: false }));
    renderRoute("/catalog", { locale: "ru" });
    const row = await rowOf("ТОО Сталь");
    const verification = row.querySelectorAll("td")[4] as HTMLElement;
    expect(within(verification).queryByText(ru.portal.catalogue.verified)).toBeNull();
    expect(verification.querySelector(".badge")).toBeNull();
    expect(verification.textContent).toBe("—");
    const fresh = row.querySelectorAll("td")[6] as HTMLElement;
    expect(fresh.textContent).toBe("—");
  });

  it("строка с датой проверки — «Проверен»", async () => {
    stub(EXPERT, internal({ tier: "tier_2" }));
    renderRoute("/catalog", { locale: "ru" });
    const verification = (await rowOf("ТОО Сталь")).querySelectorAll("td")[4] as HTMLElement;
    expect(within(verification).getByText(ru.portal.catalogue.verified)).toBeTruthy();
    expect(within(verification).getByText(ru.portal.catalogue.tier.tier_2)).toBeTruthy();
  });

  it("эксперт без dashboard.read получает регионы из справочника", async () => {
    const api = stub(EXPERT, internal({}));
    const { user: actor } = renderRoute("/catalog", { locale: "ru" });
    await actor.click(await screen.findByRole("button", { name: ru.portal.catalogue.region }));
    const options = await screen.findAllByRole("checkbox");
    // Фильтр показывает варианты по подписи (дизайн: `sortedOptions`), а не в порядке справочника.
    expect(options.map((o) => o.closest("label")!.textContent)).toEqual([
      "Акмолинская область",
      "Атырауская область",
      "Мангистауская область",
    ]);
    expect(api.mock.calls.some(([url]) => String(url) === "/api/v1/dashboard")).toBe(false);
  });
});

describe("телефон: карточки вместо таблицы (NFR-14)", () => {
  it("список карточек, ссылка открытия, поле «БИН» с копированием", async () => {
    mockSmallScreen(true);
    stub(OPERATOR);
    renderRoute("/catalog?region=KZ-ATY&view=cards", { locale: "ru" });

    const link = await screen.findByRole("link", { name: /ТОО Сталь/ });
    const main = document.querySelector("#main-content")!;
    expect(main.querySelector("table")).toBeNull();
    expect(main.querySelector(".view-toggle")).toBeNull();
    expect(main.querySelector("article")).toBeNull();
    const card = main.querySelector("ul.mobile-card-list > li.mobile-row-card")!;
    expect(card).toBeTruthy();
    expect(main.querySelector("[data-mobile-cards-viewport]")?.contains(card)).toBe(true);
    expect(link.getAttribute("href")).toBe(`/companies/${ID}`);
    expect(link.getAttribute("data-fa")).toBe("company-open");
    const bin = within(card as HTMLElement);
    expect(bin.getByText(ru.catalog.columns.bin)).toBeTruthy();
    expect(bin.getByRole("button", { name: ru.portal.catalogue.copyBin })).toBeTruthy();
    await waitFor(() => expect(bin.getByText("Атырауская область")).toBeTruthy());
    expect(bin.getByText("Трубы")).toBeTruthy();
    expect(bin.getByText(ru.portal.catalogue.verified)).toBeTruthy();
  });

  it("пустой результат — карточка «Производители не найдены»", async () => {
    mockSmallScreen(true);
    stub(OPERATOR, publicPage([], 0));
    renderRoute("/catalog?q=none", { locale: "ru" });
    expect(await screen.findByText(ru.portal.catalogue.emptyTitle)).toBeTruthy();
    expect(document.querySelector("li.mobile-row-card")?.textContent).toContain(ru.portal.catalogue.emptyTitle);
  });

  it("загрузка — заготовки карточек", async () => {
    mockSmallScreen(true);
    stubApi({
      "GET /api/auth/me": { body: OPERATOR },
      "GET /api/v1/catalog/search": () => new Promise<Response>(() => {}) as unknown as Response,
      "GET /api/v1/dashboard": { body: DASHBOARD },
      ...DICTIONARIES,
    });
    renderRoute("/catalog", { locale: "ru" });
    const skeleton = await screen.findByRole("status", { name: ru.portal.ui.loading });
    expect(skeleton.querySelectorAll("li.mobile-row-card[aria-hidden]")).toHaveLength(3);
    expect(document.querySelector("#main-content table")).toBeNull();
  });

  it("карточка по прототипу: регион — всё содержимое ячейки; второй значок — Tier у непроверенной строки", async () => {
    mockSmallScreen(true);
    stub(EXPERT, {
      contractVersion: 2, view: "internal", total: 1, page: 1, pageSize: 10,
      items: [{ ...ITEM, view: "internal", productSummary: undefined, profileStatus: "draft", published: false, verifiedAt: null, tier: "tier_2" }],
    } as unknown as InternalCatalogPage);
    renderRoute("/catalog", { locale: "ru" });
    const card = (await screen.findByRole("link", { name: /ТОО Сталь/ })).closest("li")! as HTMLElement;
    expect(within(card).getByText(ru.portal.catalogue.moreRegions.replace("{count}", "1"))).toBeTruthy();
    const badges = [...card.querySelectorAll(".mobile-card-statuses .badge")].map((b) => b.textContent);
    expect(badges).toEqual([ru.portal.catalogue.freshActive, ru.portal.catalogue.tier.tier_2]);
    expect(within(card).queryByText(ru.portal.catalogue.verified)).toBeNull();
  });
});

describe("справочники недоступны", () => {
  it("регион без подписи — «—», не код (SYS-07); сертификат — обозначением; таблица работает", async () => {
    stubApi({
      "GET /api/auth/me": { body: OPERATOR },
      "GET /api/v1/catalog/search": () => Response.json(publicPage()),
      "GET /api/v1/dashboard": { body: DASHBOARD },
    });
    renderRoute("/catalog", { locale: "ru" });
    const row = await rowOf("ТОО Сталь");
    expect(within(row).queryByText("KZ-ATY")).toBeNull();
    expect(row.querySelectorAll("td")[2]!.textContent).toMatch(/^—/);
    expect(within(row).getByRole("link", { name: "ST-KZ" }).getAttribute("href")).toBe(`/companies/${ID}?tab=docs`);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("регион пока справочник грузится (SYS-07)", () => {
  it("строк нет, пока справочник регионов не ответил: код не мелькает", async () => {
    const waiting: ((value: Response) => void)[] = [];
    stubApi({
      "GET /api/auth/me": { body: OPERATOR },
      "GET /api/v1/catalog/search": () => Response.json(publicPage()),
      "GET /api/v1/dashboard": { body: DASHBOARD },
      ...DICTIONARIES,
      "GET /api/v1/dictionaries/region/choices": () => new Promise<Response>((resolve) => { waiting.push(resolve); }) as unknown as Response,
    });
    renderRoute("/catalog", { locale: "ru" });
    await screen.findByRole("status", { name: ru.portal.ui.loading });
    expect(screen.queryByText("KZ-ATY")).toBeNull();
    await waitFor(() => expect(waiting.length).toBeGreaterThan(0));
    for (const resolve of waiting) resolve(Response.json(DICTIONARIES["GET /api/v1/dictionaries/region/choices"].body));
    const row = await rowOf("ТОО Сталь");
    expect(within(row).getByText("Атырауская область")).toBeTruthy();
    expect(screen.queryByText("KZ-ATY")).toBeNull();
  });
});

describe("загрузка на компьютере", () => {
  it("скелет таблицы — 6 строк по 8 ячеек", async () => {
    stubApi({
      "GET /api/auth/me": { body: OPERATOR },
      "GET /api/v1/catalog/search": () => new Promise<Response>(() => {}) as unknown as Response,
      "GET /api/v1/dashboard": { body: DASHBOARD },
      ...DICTIONARIES,
    });
    renderRoute("/catalog", { locale: "ru" });
    const skeleton = await screen.findByRole("status", { name: ru.portal.ui.loading });
    const rows = skeleton.querySelectorAll("tbody tr");
    expect(rows).toHaveLength(6);
    for (const row of rows) expect(row.querySelectorAll("td")).toHaveLength(8);
  });
});

describe("форма собственности отдельной колонкой (delta v1.4, MAN-06, OPR-06)", () => {
  const KAZ = { ...ITEM, nameRu: "КазСтрой", nameEn: "KazStroy", legalForm: "LLP" };
  const NONE = { ...ITEM, profileId: "00000000-0000-4000-8000-000000000012", bin: "980540000385", nameRu: "Без формы", nameEn: "Без формы", legalForm: null };

  it("колонка «Форма» сразу после названия: короткая запись на языке интерфейса, без формы — «—»", async () => {
    for (const [locale, messages, form] of [["ru", ru, "ТОО"], ["kk", kk, "ЖШС"], ["en", en, "LLP"]] as const) {
      stub(OPERATOR, publicPage([KAZ, NONE]));
      renderRoute("/catalog", { locale });
      const row = await rowOf("КазСтрой");
      const headers = screen.getAllByRole("columnheader").map((h) => h.textContent);
      expect(headers.indexOf(messages.portal.catalogue.columns.legalForm)).toBe(1);
      expect(headers.indexOf(messages.portal.catalogue.columns.name)).toBe(0);
      const cell = row.querySelectorAll("td")[1] as HTMLElement;
      expect(cell.textContent).toBe(form);
      expect(cell.querySelector("[data-legal-form='LLP']")?.getAttribute("title")).toContain(form);
      // Название — без формы: она не повторяется ни в ссылке, ни в ячейке названия.
      expect(within(row.querySelectorAll("td")[0] as HTMLElement).getByRole("link", { name: "КазСтрой" })).toBeTruthy();
      expect((await rowOf("Без формы")).querySelectorAll("td")[1]?.textContent).toBe("—");
      cleanup();
    }
  });

  it("у внутренней выдачи эксперта та же колонка", async () => {
    stub(EXPERT, {
      contractVersion: 2, view: "internal", total: 1, page: 1, pageSize: 20,
      items: [{ ...KAZ, view: "internal", profileStatus: "draft", published: false, tier: null, siteSurveyed: null, updateStatus: null, verifiedAt: null }],
    } as unknown as InternalCatalogPage);
    renderRoute("/catalog", { locale: "ru" });
    expect((await rowOf("КазСтрой")).querySelectorAll("td")[1]?.textContent).toBe("ТОО");
  });

  it("на телефоне — первое поле карточки «Форма»", async () => {
    mockSmallScreen(true);
    stub(OPERATOR, publicPage([KAZ, NONE]));
    renderRoute("/catalog", { locale: "ru" });
    await screen.findByRole("link", { name: /КазСтрой/ });
    const [first, second] = [...document.querySelectorAll("#main-content ul.mobile-card-list > li.mobile-row-card")] as HTMLElement[];
    const labels = (card: HTMLElement) => [...card.querySelectorAll("dt")].map((dt) => dt.textContent);
    expect(labels(first!)[0]).toBe(ru.portal.catalogue.columns.legalForm);
    expect(within(first!).getByText("ТОО")).toBeTruthy();
    expect(labels(second!)[0]).toBe(ru.portal.catalogue.columns.legalForm);
  });
});
