// Каркас профиля компании (OP-03): крошки, шапка, якорная навигация, липкая панель, действия и ссылки по ролям
// (OPR-09, OPR-11, OPR-13, GEN-08). Разделы-содержимое — задача 8; здесь только рамка.
import {
  catalogInternalCompanySchema,
  catalogObserverCompanySchema,
  catalogPublicCompanySchema,
  companyPageSchema,
  SECTION_KINDS,
} from "@imbc/contracts";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OPERATOR_PROFILE_TABS as PROFILE_TABS, profileView } from "@/features/company-profile/profile-data";
import { meKey, type Me } from "@/lib/session";

import en from "../messages/en.json";
import kk from "../messages/kk.json";
import ru from "../messages/ru.json";
import { problem, stubApi } from "./support/api";
import { mockSmallScreen } from "./support/media";
import { renderRoute } from "./support/render";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ID = uuid(10);
const API = `/api/v1/catalog/companies/${ID}`;
const company = en.portal.company;
const privateFixtures = { [`GET /api/v1/operator/companies/${ID}/work`]: { body: {cooperation:null,legacyPending:false,review:null,items:[],counts:{cooperation:0,visit:0,note:0}} },
  // «Взаимодействия» директора: число визитов и заметок операторов (обе части хранилища уже сложены сервером).
  [`GET /api/v1/profiles/${ID}/operator-activity/summary`]: { body: { visits: 3, notes: 0 } } };

type Role = "operator" | "observer" | "expert" | "director" | "administrator";

function me(role: Role): Me {
  const type = role === "operator" || role === "observer" ? role : "imbc";
  return {
    user: {
      id: uuid(1),
      email: `${role}@example.local`,
      fullName: null,
      role,
      organizationId: uuid(2),
      organizationType: type,
      locale: "en",
    },
    gates: { mfa: true, responsibility: true },
    homePath: "/dashboard",
    otpDelivery: "email",
  };
}

const none = { kk: null, ru: null, en: null };
const line = (name: string) => ({
  identityId: uuid(30),
  source: "manual" as const,
  nameEn: name,
  nameRu: null,
  commodityTypeId: null,
  tnVedCode: null,
  tnVedEntryId: null,
  kpved: [],
  capacityQuantity: null,
  capacityUnitId: null,
  capacityText: null,
  inCountryValueShare: null,
  enstruCode: null,
  enstruName: null,
  unifiedRegisterRegistrationNumber: null,
  unifiedRegisterActive: null,
  unifiedRegisterIncludedOn: null,
  productionSiteIdentityId: null,
  note: null,
  certificateIdentityIds: [],
});
const mainInformation = (over: Record<string, unknown> = {}) => ({
  legalInformation: {
    legalName: "Synthetic Works LLP",
    alternativeName: null,
    legalForm: null,
    directorFullName: null,
    stateRegisteredOn: null,
    legalAddress: null,
    founders: [],
    oked: [],
  },
  website: null,
  companyPhone: null,
  contactEmail: null,
  registry: { registered: true, firstInclusionOn: null },
  regions: [
    { id: uuid(40), code: "KZ-ATY", names: { kk: "Атырау облысы", ru: "Атырауская область", en: "Atyrau Region" } },
    { id: uuid(41), code: "KZ-MAN", names: none },
  ],
  sites: [],
  ...over,
});
const sections = (main = mainInformation()) => ({
  main_information: main,
  contacts: {
    contacts: [
      { fullName: "Synthetic Person A", position: null, email: "a@example.local", phone: null, roleId: null, role: null },
      { fullName: "Synthetic Person B", position: null, email: "b@example.local", phone: null, roleId: null, role: null },
    ],
  },
  personnel: {
    managersCount: null,
    engineersCount: null,
    productionWorkersCount: null,
    nonresidentCount: null,
    totalHeadcount: null,
    organisationCharts: [],
    cvs: [],
  },
  products: {
    lines: [line("Synthetic product")],
    selectedReferences: { commodityTypes: [], tnVed: [], kpved: [], units: [] },
    extract: null,
  },
  production: { areaSqm: null, workshopCount: null, utilisationPercent: null, processes: [], photos: [], equipment: [] },
  certificates: {
    certificates: [
      {
        identityId: uuid(31),
        group: "company",
        certificateType: null,
        customTypeName: "Synthetic certificate",
        notHeld: false,
        number: null,
        issuingBody: null,
        issuedOn: null,
        expiresOn: null,
        verified: true,
        validity: "valid",
        file: null,
      },
    ],
  },
  documents: {
    documents: [{ identityId: uuid(32), documentType: null, customName: "Synthetic document", verified: true, file: null }],
  },
});
const base = (over: Record<string, unknown> = {}) => ({
  profileId: ID,
  bin: "900000000001",
  nameEn: "Synthetic Works LLP",
  nameRu: "ТОО «Синтетик Воркс»",
  region: "KZ-ATY",
  commodityGroups: [],
  tnvedCodes: [],
  mainTnved: null,
  headcountTotal: null,
  certificates: [],
  siteSurveyed: false,
  tier: "tier_2",
  unifiedRegister: false,
  worksWithCount: 0,
  updateStatus: "active",
  pendingChanges: false,
  verifiedAt: "2026-11-11T20:00:00Z",
  companyPhone: null,
  companyEmail: null,
  contractVersion: 2,
  view: "public",
  legalName: "Synthetic Works LLP",
  suppliedNameEn: null,
  profileRegisteredAt: "2026-11-01T00:00:00.000Z",
  regions: ["KZ-ATY", "KZ-MAN"],
  verifiedSections: sections(),
  ...over,
});
const operatorCard = (over: Record<string, unknown> = {}) => catalogPublicCompanySchema.parse(base(over));
const observerCard = (over: Record<string, unknown> = {}) => catalogObserverCompanySchema.parse(base(over));
const internalCard = (published: ReturnType<typeof operatorCard> | null) =>
  catalogInternalCompanySchema.parse({
    contractVersion: 2,
    view: "internal",
    profileId: ID,
    organizationId: uuid(3),
    bin: "900000000001",
    profileStatus: "verified",
    profileRegisteredAt: "2026-11-01T00:00:00.000Z",
    verifiedAt: "2026-11-11T20:00:00Z",
    published,
    selectedSections: SECTION_KINDS.map((kind, i) => {
      if (published) {
        const verified = published.verifiedSections;
        const data = kind === "contacts" ? {contacts: verified.contacts.contacts.map(({roleId, fullName, email, phone, position}) =>
          ({roleId, fullName, email, phone, position, isFocalPoint: false}))} : verified[kind];
        return {kind, revisionId: uuid(50 + i), basis: "verified", state: "verified", data};
      }
      return kind === "main_information"
        ? { kind, revisionId: uuid(50), basis: "working", state: "working", data: mainInformation() }
        : { kind, revisionId: null, basis: "missing", state: null, data: null };
    }),
  });

function open(role: Role, body: unknown, entry = `/companies/${ID}`, options: { locale?: "en" | "ru" } = {}) {
  stubApi({...privateFixtures, "GET /api/auth/me": { body: me(role) }, [`GET ${API}`]: { body } });
  return renderRoute(entry, { locale: options.locale ?? "en" });
}

const mainNav = () => document.querySelector('[data-profile-tabs="main"]') as HTMLElement;
const stickyBar = () => document.querySelector("[data-profile-sticky-bar]") as HTMLElement;
const mainTab = (tab: string) => mainNav().querySelector(`[data-profile-tab="${tab}"]`) as HTMLElement;
const current = (nav: HTMLElement) => nav.querySelector('[aria-current="location"]')?.getAttribute("data-profile-tab");

// Вёрстки в jsdom нет: положение шапки, панели и разделов подменяется (прототип: profileSyncSticky, profileAnchorOffset).
const layout = { shell: 60, headerBottom: 300, barHeight: 50, sections: {} as Record<string, number> };
let scrollTo: ReturnType<typeof vi.spyOn>;
const box = (top: number, height: number) =>
  ({ x: 0, y: top, top, bottom: top + height, left: 0, right: 100, width: 100, height, toJSON: () => ({}) }) as DOMRect;
function stubLayout(sectionTops: Record<string, number> = { about: 0, products: 400, production: 900, docs: 1500, contacts: 2000, work: 2560 }) {
  layout.shell = 60;
  layout.headerBottom = 300;
  layout.barHeight = 50;
  layout.sections = sectionTops;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this.id === "portal-header") return box(0, layout.shell);
    if (this.hasAttribute("data-profile-main-header")) return box(layout.headerBottom - 200, 200);
    if (this.hasAttribute("data-profile-sticky-bar")) return box(layout.shell, layout.barHeight);
    const tab = this.getAttribute("data-profile-section");
    if (tab) return box(layout.sections[tab]! - window.scrollY, 400);
    return box(0, 0);
  });
}
const scrollWindow = (y: number) => {
  Object.defineProperty(window, "scrollY", { configurable: true, writable: true, value: y });
  act(() => {
    window.dispatchEvent(new Event("scroll"));
  });
};

beforeEach(() => {
  scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  Object.defineProperty(window, "scrollY", { configurable: true, writable: true, value: 0 });
  Object.defineProperty(document.documentElement, "scrollHeight", { configurable: true, value: 6000 });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Object.defineProperty(window, "scrollY", { configurable: true, writable: true, value: 0 });
  delete (document.documentElement as { scrollHeight?: number }).scrollHeight;
});

describe("профиль компании: рамка по прототипу (OPR-09)", () => {
  // OPR-10, решение 06.12.2026: серая плашка обследования различает «не проводилось» и «нет действующего».
  it.each([
    [false, en.portal.company.surveyNever],
    [true, en.portal.company.surveyUnconfirmed],
    [undefined, en.portal.company.surveyUnconfirmed],
  ])("плашка обследования: записи есть = %s", async (recorded, label) => {
    stubLayout();
    open("operator", operatorCard(recorded === undefined ? {} : { siteSurveyRecorded: recorded }));
    await screen.findByRole("heading", { level: 1 });
    const statuses = document.querySelector(".profile-meta .profile-statuses") as HTMLElement;
    const texts = Array.from(statuses.children).map((badge) => badge.textContent);
    expect(texts).toContain(label);
    expect(document.querySelector(".profile-unconfirmed")?.textContent).toBe(label);
    expect(texts).not.toContain(label === en.portal.company.surveyNever ? en.portal.company.surveyUnconfirmed : en.portal.company.surveyNever);
  });

  it("разметка шапки по прототипу", async () => {
    stubLayout();
    const { user } = open("operator", operatorCard({ pendingChanges: true }));

    const page = (await screen.findByRole("heading", { level: 1 })).closest("section") as HTMLElement;
    expect(page.matches('section[data-screen="OP-03"].profile-page')).toBe(true);
    expect(page.getAttribute("data-company")).toBe(ID);

    // Крошки: ссылка «Производители» → каталог, разделитель, название.
    const crumbs = page.firstElementChild as HTMLElement;
    expect(crumbs.matches("nav.profile-breadcrumbs")).toBe(true);
    expect(crumbs.getAttribute("aria-label")).toBe(company.breadcrumbs);
    const [root, separator, current] = Array.from(crumbs.children);
    expect(root?.tagName).toBe("A");
    expect(root?.getAttribute("href")).toBe("/catalog");
    expect(root?.textContent).toBe(company.root);
    expect(separator?.getAttribute("aria-hidden")).toBe("true");
    expect(separator?.textContent).toBe("/");
    expect(current?.classList.contains("truncate")).toBe(true);
    expect(current?.textContent).toBe("Synthetic Works LLP");

    // Шапка: .profile-header-main > .profile-header-context > .profile-identity > аватар и заголовок.
    const header = page.querySelector("header.profile-header[data-profile-main-header]") as HTMLElement;
    expect(header).toBeTruthy();
    const identity = header.querySelector(".profile-header-main > .profile-header-context > .profile-identity") as HTMLElement;
    expect(identity.querySelector("span.profile-avatar")?.textContent).toContain("SW");
    const title = identity.querySelector("h1.profile-title") as HTMLElement;
    expect(title.textContent).toBe("Synthetic Works LLP");
    expect(title.getAttribute("title")).toBe("Synthetic Works LLP");

    // Строка мета: «БИН» + копирование, регионы подписями справочника профиля (код — запасной), плашки в порядке прототипа.
    const meta = identity.querySelector(".profile-meta") as HTMLElement;
    const [bin, regions, statuses] = Array.from(meta.children);
    expect(bin?.textContent).toContain(`${en.portal.company.kv.bin} 900000000001`);
    expect(regions?.textContent).toBe("Atyrau Region, KZ-MAN");
    expect(statuses?.classList.contains("profile-statuses")).toBe(true);
    expect(Array.from(statuses!.children).map((badge) => badge.textContent)).toEqual([
      company.verifiedImbc,
      en.portal.catalogue.tier.tier_2,
      company.eondirisData,
      en.portal.catalogue.freshActive,
      company.surveyUnconfirmed,
      en.company.pending,
    ]);
    expect(Array.from(statuses!.children).map((badge) => badge.className.match(/badge--(\w+)/)?.[1])).toEqual([
      "success",
      "info",
      "info",
      "success",
      "neutral",
      "warning",
    ]);

    await user.click(within(meta).getByRole("button", { name: en.portal.catalogue.copyBin }));
    expect(await navigator.clipboard.readText()).toBe("900000000001");

    // Навигация: пять ссылок-якорей, счётчики только у продукции, документов и контактов.
    const nav = header.querySelector("nav.profile-tabs") as HTMLElement;
    expect(nav).toBe(mainNav());
    expect(nav.getAttribute("aria-label")).toBe(company.sections);
    const links = Array.from(nav.querySelectorAll("a"));
    expect(links.map((link) => link.id)).toEqual(PROFILE_TABS.map((_, index) => `profile-tab-${index}`));
    expect(links.map((link) => link.getAttribute("href"))).toEqual(PROFILE_TABS.map((tab) => `#sec-${tab}`));
    expect(links.map((link) => link.getAttribute("data-fa"))).toEqual(PROFILE_TABS.map(() => "profile-anchor"));
    expect(links.map((link) => link.getAttribute("data-fv"))).toEqual([...PROFILE_TABS]);
    expect(links.map((link) => link.textContent)).toEqual([
      company.tab.about,
      `${company.tab.products} (1)`,
      company.tab.production,
      `${company.tab.docs} (2)`,
      `${company.tab.contacts} (2)`,
      company.tab.work,
    ]);
    expect(links[0]!.getAttribute("aria-current")).toBe("location");
    expect(nav.querySelectorAll("[aria-current]")).toHaveLength(1);

    // Пять разделов-якорей после блока ссылок.
    const sectionList = Array.from(page.querySelectorAll(".profile-content > section.profile-anchor-section"));
    expect(sectionList.map((section) => section.id)).toEqual(PROFILE_TABS.map((tab) => `sec-${tab}`));
    expect(sectionList.map((section) => section.getAttribute("data-profile-section"))).toEqual([...PROFILE_TABS]);
    expect(sectionList.map((section) => section.getAttribute("aria-label"))).toEqual([
      company.tab.about,
      company.tab.products,
      company.tab.production,
      company.tab.docs,
      company.tab.contacts,
      company.tab.work,
    ]);
  });

  it("регион из кода, когда у профиля нет подписей; счётчики и статусы старой карточки (profileView)", () => {
    const legacy = companyPageSchema.parse(base());
    const view = profileView(legacy, "en");
    expect(view.verified).toBeNull();
    expect(view.regions).toEqual(["KZ-ATY"]);
    expect(view.counts).toEqual({ products: 0, docs: 0, contacts: 0 });
    expect(view.name).toBe("Synthetic Works LLP");
    const full = profileView(operatorCard(), "ru");
    expect(full.name).toBe("ТОО «Синтетик Воркс»");
    expect(full.regions).toEqual(["Атырауская область", "KZ-MAN"]);
    expect(full.counts).toEqual({ products: 1, docs: 2, contacts: 2 });
    expect(full.verified?.main_information.registry.registered).toBe(true);
  });

  it("?tab= прокручивает к разделу и отмечает вкладку (OPR-09)", async () => {
    stubLayout();
    open("operator", operatorCard(), `/companies/${ID}?tab=docs`);
    await screen.findByRole("heading", { level: 1 });

    // Положение раздела (1500) − (шапка оболочки 60 + панель 50 + 16).
    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith({ top: 1500 - (60 + 50 + 16), behavior: "auto" }));
    expect(current(mainNav())).toBe("docs");
    expect(current(stickyBar())).toBe("docs");
    expect(document.documentElement.style.length).toBe(0);
    const page = document.querySelector('section[data-screen="OP-03"]') as HTMLElement;
    expect(page.style.getPropertyValue("--topbar-height")).toBe("60px");
    expect(page.style.getPropertyValue("--profile-sticky-bar-height")).toBe("50px");
  });

  it("?tab=bad — «Сведения» и прокрутка к началу страницы", async () => {
    stubLayout();
    open("operator", operatorCard(), `/companies/${ID}?tab=bad`);
    await screen.findByRole("heading", { level: 1 });
    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "auto" }));
    expect(current(mainNav())).toBe("about");
  });

  it("на телефоне панели нет в отступе, а prefers-reduced-motion отключает плавность", async () => {
    stubLayout();
    mockSmallScreen(true);
    open("operator", operatorCard(), `/companies/${ID}?tab=products`);
    await screen.findByRole("heading", { level: 1 });
    // 400 − (60 + 0 + 16): на телефоне липкой панели нет (profileStickyHeight).
    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith({ top: 400 - 76, behavior: "auto" }));
    const page = document.querySelector('section[data-screen="OP-03"]') as HTMLElement;
    expect(page.style.getPropertyValue("--profile-sticky-bar-height")).toBe("0px");
  });

  it("прокрутка меняет активную вкладку; щелчок по вкладке прокручивает без смены адреса", async () => {
    stubLayout();
    const { user, router } = open("operator", operatorCard());
    await screen.findByRole("heading", { level: 1 });
    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "auto" }));
    expect(current(mainNav())).toBe("about");

    // Окно ушло на 1450: раздел «Документы» (1500 − 1450 = 50) уже выше отступа 126.
    scrollWindow(1450);
    await waitFor(() => expect(current(mainNav())).toBe("docs"));
    expect(current(stickyBar())).toBe("docs");
    // Конец страницы — последний раздел.
    scrollWindow(5400);
    await waitFor(() => expect(current(mainNav())).toBe("work"));
    scrollWindow(0);
    await waitFor(() => expect(current(mainNav())).toBe("about"));

    scrollTo.mockClear();
    const before = router.state.location;
    await user.click(mainTab("production"));
    expect(scrollTo).toHaveBeenCalledWith({ top: 900 - 126, behavior: "smooth" });
    expect(current(mainNav())).toBe("production");
    // Адрес и состояние перехода не тронуты: «назад» к каталогу сохраняет фильтры (location.state.from).
    expect(router.state.location).toBe(before);
    expect(router.state.location.hash).toBe("");

    // Цель держится: пока прокрутка идёт, положение окна вкладку не меняет; колесо цель снимает.
    scrollWindow(0);
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    });
    expect(current(mainNav())).toBe("production");
    act(() => {
      window.dispatchEvent(new Event("wheel"));
    });
    await waitFor(() => expect(current(mainNav())).toBe("about"));
  });

  it("prefers-reduced-motion: щелчок прокручивает без плавности", async () => {
    stubLayout();
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
      onchange: null,
    })) as typeof window.matchMedia;
    try {
      const { user } = open("operator", operatorCard());
      await screen.findByRole("heading", { level: 1 });
      scrollTo.mockClear();
      await user.click(mainTab("contacts"));
      expect(scrollTo).toHaveBeenCalledWith({ top: 2000 - 126, behavior: "auto" });
    } finally {
      window.matchMedia = original;
    }
  });

  it("липкая панель inert, пока шапка видна (a11y)", async () => {
    stubLayout();
    open("operator", operatorCard());
    await screen.findByRole("heading", { level: 1 });
    const bar = stickyBar();
    expect(bar.matches("div.profile-sticky-bar")).toBe(true);
    // Шапка в окне: панель скрыта, недоступна для фокуса и чтения с экрана.
    await waitFor(() => expect(scrollTo).toHaveBeenCalled());
    expect(bar.getAttribute("data-visible")).toBe("false");
    expect(bar.hasAttribute("inert")).toBe(true);
    expect(bar.getAttribute("aria-hidden")).toBe("true");
    // Структура панели.
    const inner = bar.querySelector(":scope > .profile-sticky-inner") as HTMLElement;
    expect(inner.querySelector(".profile-sticky-identity > span.profile-sticky-avatar")).toBeTruthy();
    expect(inner.querySelector(".profile-sticky-identity > span.profile-sticky-name")?.getAttribute("title")).toBe("Synthetic Works LLP");
    const compact = inner.querySelector("nav.profile-tabs.profile-sticky-tabs") as HTMLElement;
    expect(compact.getAttribute("data-profile-tabs")).toBe("compact");
    expect(Array.from(compact.querySelectorAll("a")).map((link) => link.id)).toEqual(
      PROFILE_TABS.map((_, index) => `profile-sticky-tab-${index}`),
    );
    expect(inner.querySelector(".profile-primary.profile-sticky-request")).toBeTruthy();

    // Шапка ушла под шапку оболочки.
    layout.headerBottom = 20;
    scrollWindow(700);
    await waitFor(() => expect(bar.getAttribute("data-visible")).toBe("true"));
    expect(bar.hasAttribute("inert")).toBe(false);
    expect(bar.getAttribute("aria-hidden")).toBe("false");

    // Фокус внутри панели при скрытии переходит на ту же вкладку основной навигации (панель не держит фокус).
    // Окно на 700: раздел «Продукция» (400) выше отступа — он активен.
    expect(current(mainNav())).toBe("products");
    const stickyProducts = compact.querySelector('[data-profile-tab="products"]') as HTMLElement;
    stickyProducts.focus();
    expect(document.activeElement).toBe(stickyProducts);
    layout.headerBottom = 300;
    scrollWindow(0);
    await waitFor(() => expect(bar.getAttribute("data-visible")).toBe("false"));
    expect(bar.hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe(mainTab("products"));
  });

  it("слушатели и наблюдатели снимаются со страницей", async () => {
    stubLayout();
    const watched: Element[] = [];
    const disconnect = vi.fn();
    class Observer {
      observe(target: Element) {
        watched.push(target);
      }
      unobserve() {}
      disconnect = disconnect;
    }
    vi.stubGlobal("ResizeObserver", Observer);
    const types = ["scroll", "resize", "wheel", "touchstart", "keydown"];
    const added: [string, unknown][] = [];
    const removed: [string, unknown][] = [];
    const add = window.addEventListener.bind(window);
    const remove = window.removeEventListener.bind(window);
    vi.spyOn(window, "addEventListener").mockImplementation((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
      if (types.includes(type)) added.push([type, listener]);
      add(type, listener, options);
    });
    vi.spyOn(window, "removeEventListener").mockImplementation((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) => {
      if (types.includes(type)) removed.push([type, listener]);
      remove(type, listener, options);
    });
    open("operator", operatorCard());
    await screen.findByRole("heading", { level: 1 });
    await waitFor(() => expect(watched.length).toBeGreaterThanOrEqual(3));
    // Шапка, панель и шапка оболочки (на неё смотрит ещё и сама оболочка — поэтому не равенство списков).
    for (const element of [document.querySelector("[data-profile-main-header]"), stickyBar(), document.getElementById("portal-header")])
      expect(watched).toContain(element);
    const mine = added.filter(([type]) => ["scroll", "wheel", "touchstart", "keydown"].includes(type));
    expect(mine.length).toBeGreaterThanOrEqual(4);

    cleanup();
    expect(disconnect).toHaveBeenCalled();
    for (const entry of added) expect(removed).toContainEqual(entry);
  });
});

describe("действия шапки по ролям (GEN-08, OPR-13)", () => {
  const request = () => screen.queryByRole("button", { name: company.requestData });
  const pdf = () => screen.queryByRole("button", { name: company.downloadPdf });

  it("оператор: только «Запросить данные», без PDF (OP-03, прототип); запрос — шторкой поверх профиля (OPR-26)", async () => {
    const { router, user } = open("operator", operatorCard());
    await screen.findByRole("heading", { level: 1 });
    const link = request()!;
    expect(link.tagName).toBe("BUTTON");
    expect(link.classList.contains("profile-primary")).toBe(true);
    expect(link.getAttribute("data-fa")).toBe("profile-request");
    expect(link.querySelector("i.ph-paper-plane-tilt")).toBeTruthy();
    // OPUX-02: оператору доступны и запрос, и PDF опубликованного профиля.
    expect(pdf()).toBeTruthy();
    // То же действие — в панели (в дереве доступности она скрыта).
    const bar = within(stickyBar());
    expect(bar.getByText(company.requestData, { selector: ".profile-sticky-request" })).toBeTruthy();
    expect(stickyBar().querySelector('[data-fa="profile-pdf-download"]')).toBeTruthy();
    await user.click(link);
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByText(en.portalInquiries.newManufacturer)).toBeTruthy();
    // Получатель — эта компания, раздел предвыбран: «Основные сведения» (`profileRequest(company, 'Общие сведения')`).
    await dialog.findByText(en.portalInquiries.binValue.replace("{bin}", operatorCard().bin));
    expect(document.querySelector("#final-request-section")?.textContent).toContain(en.portalInquiries.selectSection);
    expect(router.state.location.pathname).toBe(`/companies/${ID}`);
  });

  it("оператор: «Уточнить данные» в шапках карточек открывает запрос с разделом карточки", async () => {
    const { user } = open("operator", operatorCard());
    await screen.findByRole("heading", { level: 1 });
    const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>("button.profile-section-clarify"));
    expect(buttons.map((b) => b.getAttribute("data-fv")?.split("|")[1])).toEqual([
      "about", "products", "production", "documents", "contacts",
    ]);
    expect(buttons.every((b) => b.hasAttribute("data-mobile-desktop-only") && b.textContent === company.clarify)).toBe(true);
    await user.click(buttons[3]!);
    await screen.findByRole("dialog");
    expect(document.querySelector("#final-request-section")?.textContent).toContain(en.portalInquiries.cards.documents);
  });

  it("наблюдатель: только PDF", async () => {
    open("observer", observerCard());
    await screen.findByRole("heading", { level: 1 });
    expect(pdf()).toBeTruthy();
    expect(request()).toBeNull();
    expect(document.querySelector("button.profile-section-clarify")).toBeNull();
    expect(stickyBar().querySelector(".profile-sticky-request")?.getAttribute("data-fa")).toBe("profile-pdf-download");
  });

  it("director: PDF опубликованной карточки (`profilePdf` прототипа), без публикации — нет; запроса нет", async () => {
    open("director", internalCard(operatorCard()));
    await screen.findByRole("heading", { level: 1 });
    expect(request()).toBeNull();
    expect(pdf()?.getAttribute("data-fa")).toBe("profile-pdf-download");
    cleanup();
    open("director", internalCard(null));
    await screen.findByRole("heading", { level: 1 });
    expect(pdf()).toBeNull();
    expect(request()).toBeNull();
  });

  it.each(["expert"] as const)("%s: ни запроса, ни PDF — ни с публикацией, ни без", async (role) => {
    for (const card of [internalCard(operatorCard()), internalCard(null)]) {
      open(role, card);
      await screen.findByRole("heading", { level: 1 });
      expect(request()).toBeNull();
      expect(pdf()).toBeNull();
      expect(document.querySelector('[data-fa="profile-pdf-download"]')).toBeNull();
      expect(document.querySelector('[data-fa="profile-request"]')).toBeNull();
      cleanup();
    }
  });
});

describe("IMBC-16: actual SME profile inspection history",()=>{
 it("opens a dated historical site, pages to another actual result, and removes the recording link on mobile",async()=>{
  const root='/api/v1/profiles/'+ID+'/site-surveys/',row={id:uuid(205),visitStartedOn:'2026-11-03',result:'no',site:{siteId:uuid(203),revisionId:uuid(204),address:'First accepted address',city:null},origin:'planned'};
  const note='Expert signed-off site observation';
  const calls:number[]=[];
  stubApi({...privateFixtures,'GET /api/auth/me':{body:me('expert')},['GET '+API]:{body:internalCard(operatorCard())},
    ['GET '+root+'field-history']:(url)=>{const offset=Number(new URL(url,'https://fixture.local').searchParams.get('offset'));calls.push(offset);
      return Response.json({profileId:ID,limit:10,offset,total:11,items:offset?[{...row,id:uuid(206),site:null,origin:'unknown'}]:[row]});},
    ['GET '+root+row.id]:{body:{id:row.id,profileId:ID,organizationId:uuid(210),visitStartedOn:row.visitStartedOn,visitEndedOn:null,result:'no',expiresOn:null,comment:note,source:'expert',recordedBy:uuid(1),recordedByName:'Synthetic SME',recordedAt:'2026-11-03T00:00:00.000000Z',updatedAt:'2026-11-03T00:00:00.000000Z',reportFileId:null,reportFileVersionId:null,reportFileVersionNumber:null,report:null,needsReconciliation:false}}});
  const {user}=renderRoute('/companies/'+ID+'?tab=history',{locale:'en'});
  await screen.findByText(/First accepted address/);
  const host=within(document.querySelector('[data-module="inspection-history"]') as HTMLElement);
  expect(host.getByRole('link',{name:en.smeField.recordAction}).getAttribute('href')).toBe('/imbc/profiles/'+ID+'/inspections/new');
  await user.click(host.getByRole('button',{name:en.smeField.details}));expect(await within(await screen.findByRole('dialog',{name:en.smeField.inspection})).findByText(note)).toBeTruthy();await user.keyboard('{Escape}');
  await user.click(host.getByRole('button',{name:en.siteSurvey.next}));await host.findByText(en.smeField.unspecifiedOrigin);expect(calls).toContain(10);
  cleanup();mockSmallScreen(true);renderRoute('/companies/'+ID+'?tab=history',{locale:'en'});await screen.findByText(/First accepted address/);expect(screen.queryByRole('link',{name:en.smeField.recordAction})).toBeNull();
 });
});

describe("OP-03: private organization work in the actual company profile", () => {
  const work = `/api/v1/operator/companies/${ID}/work`;
  const entry = (id:number,own:boolean) => ({ id:uuid(id), kind:"note", date:"2026-01-02", createdAt:"2026-01-02T08:00:00Z", updatedAt:null, own, authorName:own?"Author":"Colleague", version:1, text:own?"Synthetic owner note":"Synthetic colleague note", cooperation:null, attachments:[] });
  function mount(role:Role,small=false){mockSmallScreen(small); const fetcher=stubApi({...privateFixtures,"GET /api/auth/me":{body:me(role)}, [`GET ${API}`]:{body:role==="operator"?operatorCard():observerCard()}, [`GET ${work}`]:{body:{cooperation:false, legacyPending:false,review:null,items:[entry(66,true),entry(67,false)],counts:{cooperation:0,visit:0,note:2}}}}); const app=renderRoute(`/companies/${ID}?tab=work`,{locale:"en"});return {...app,fetcher};}
  it("QA-11: an empty visit makes no write; a chosen date makes one visit", async () => {
    const { user, fetcher } = mount("operator");
    await screen.findByText("Synthetic colleague note");
    const section = document.querySelector('[data-work-section="visit"]') as HTMLElement;
    await user.click(within(section).getByRole("button", { name: en.privateWork.add.visit }));
    const panel = within(await screen.findByRole("dialog"));
    const date = panel.getByRole("textbox", { name: /Visit date/ }) as HTMLInputElement;
    expect(date.value).toBe("");
    const comment = panel.getByRole("textbox", { name: en.privateWork.comment }) as HTMLTextAreaElement;
    await user.type(comment, "Site inspection");
    const writes = () => fetcher.mock.calls.filter(([url, init]) => String(url) === work && init?.method === "POST");
    await user.click(panel.getByRole("button", { name: "Save" }));
    expect(writes()).toHaveLength(0);
    expect(date.getAttribute("aria-invalid")).toBe("true");
    const error = within(date.closest(".form-field") as HTMLElement).getByText(en.privateWork.visitDateRequired);
    expect(date.getAttribute("aria-describedby")).toBe(error.id);
    expect(document.activeElement).toBe(date);
    expect(comment.value).toBe("Site inspection");
    await user.type(date, "2999-01-02");
    await user.click(panel.getByRole("button", { name: "Save" }));
    expect(writes()).toHaveLength(0);
    expect(panel.getByText(en.privateWork.visitDateFuture).id).toBe(date.getAttribute("aria-describedby"));
    expect(panel.queryByText(en.privateWork.visitDateRequired)).toBeNull();
    await user.clear(date);
    await user.type(date, "2025-01-02");
    expect(date.getAttribute("aria-describedby")).toBeNull();
    await user.click(panel.getByRole("button", { name: "Save" }));
    expect(writes()).toHaveLength(1);
    expect(JSON.parse(String(writes()[0]?.[1]?.body))).toMatchObject({ kind: "visit", date: "2025-01-02", text: "Site inspection" });
  });
  it("P1-06: the author edits or deletes an own note; a colleague's note has no actions",async()=>{const {user}=mount("operator");await screen.findByText("Synthetic colleague note");expect(mainTab("work")).toBeTruthy();const section=document.querySelector('[data-profile-section="work"]')!;expect(Array.from(section.querySelectorAll('[data-work-section]'),el=>el.getAttribute('data-work-section'))).toEqual(['cooperation','visit','note']);expect(document.querySelector('.profile-work-quick')).toBeTruthy();expect(document.querySelector(`[data-work-record="${uuid(67)}"] .profile-work-record-actions`)).toBeNull();const own=document.querySelector(`[data-work-record="${uuid(66)}"]`)!;expect(own.querySelector('.profile-work-author-me')).toBeTruthy();expect(Array.from(own.querySelectorAll('button'),b=>b.getAttribute('aria-label'))).toEqual([en.privateWork.edit,en.privateWork.delete]);await user.click(within(own as HTMLElement).getByRole('button',{name:en.privateWork.delete}));const dialog=await screen.findByRole('alertdialog');expect(within(dialog).queryByRole('textbox')).toBeNull();});
  it("P1-06: saves the author's corrected note with the version it was read at and shows it after the reload",async()=>{
    const entries:Record<string,unknown>[]=[entry(66,true),entry(67,false)], calls:{url:string;data:unknown}[]=[];
    stubApi({...privateFixtures,"GET /api/auth/me":{body:me("operator")},[`GET ${API}`]:{body:operatorCard()},[`GET ${work}`]:()=>Response.json({cooperation:null,legacyPending:false,review:null,items:entries,counts:{cooperation:0,visit:0,note:entries.length}}),[`PATCH ${work}/${uuid(66)}`]:(u,init)=>{const data=JSON.parse(String(init?.body));calls.push({url:u.pathname,data});const n={...entries[0]!,text:data.text,version:2,updatedAt:"2026-01-03T08:00:00Z"};entries[0]=n;return Response.json(n);}});
    const {user}=renderRoute(`/companies/${ID}?tab=work`,{locale:'en'});const own=(await screen.findByText('Synthetic owner note')).closest('[data-work-record]') as HTMLElement;await user.click(within(own).getByRole('button',{name:en.privateWork.edit}));const panel=await screen.findByRole('dialog');expect(within(panel).getByRole('heading',{name:en.privateWork.editTitle.note})).toBeTruthy();const box=within(panel).getByRole('textbox') as HTMLTextAreaElement;expect(box.value).toBe('Synthetic owner note');await user.clear(box);await user.type(box,'Corrected owner note');await user.click(within(panel).getByRole('button',{name:'Save'}));await screen.findByText('Corrected owner note');expect(calls).toEqual([{url:`${work}/${uuid(66)}`,data:{kind:'note',text:'Corrected owner note',attachmentIds:[],expectedVersion:1}}]);expect(screen.queryByText('Synthetic owner note')).toBeNull();expect(screen.getByText('Synthetic colleague note')).toBeTruthy();const after=screen.getByText('Corrected owner note').closest('[data-work-record]')!;expect(after.querySelector('.profile-work-author-me')).toBeTruthy();expect(after.querySelector('.profile-work-edited')).toBeTruthy();
  });
  // P1-05 (owner's decision 05.12.2026, instead of the IMBC pre-moderation of 29.11.2026): the own mark counts at once,
  // so the card has no «Решение IMBC», «Запрошено» or «Подтверждённая отметка IMBC» even if an earlier review is returned.
  it("shows the own cooperation status without an IMBC decision stage, and the private visibility captions", async()=>{
    stubApi({...privateFixtures,"GET /api/auth/me":{body:me('operator')},[`GET ${API}`]:{body:operatorCard()},[`GET ${work}`]:{body:{cooperation:false,legacyPending:true,review:{requested:false,confirmed:true,decision:'waiting'},items:[],counts:{cooperation:0,visit:0,note:0}}}});renderRoute(`/companies/${ID}?tab=work`,{locale:'en'});
    await screen.findByText(en.privateWork.banner);
    expect(document.querySelector('[data-cooperation-review]')).toBeNull();
    for(const gone of ['Awaiting IMBC review','IMBC decision','Requested status','Status confirmed by IMBC'])expect(screen.queryByText(gone,{exact:false})).toBeNull();
    await waitFor(()=>expect(document.querySelector('.profile-work-current')?.textContent).toContain(en.privateWork.no));
    expect(screen.getByText(en.privateWork.audiencePrivate)).toBeTruthy();expect(screen.getByText(en.privateWork.desc.note)).toBeTruthy();
  });
  it("refreshes the public «N из 3» at once after the own mark is saved (OPR-19/20)", async()=>{
    let count=1;const entries:unknown[]=[];
    stubApi({...privateFixtures,"GET /api/auth/me":{body:me('operator')},[`GET ${API}`]:{body:operatorCard({worksWithCount:1})},
      [`GET ${work}`]:()=>Response.json({cooperation:entries.length?true:null,legacyPending:false,review:null,items:entries,counts:{cooperation:entries.length,visit:0,note:0}}),
      [`POST ${work}`]:()=>{const n={...entry(70,true),kind:'cooperation',cooperation:true,text:''};entries.unshift(n);count=2;return Response.json(n,{status:201});},
      [`GET /api/v1/profiles/${ID}/operator-cooperation`]:()=>Response.json({profileId:ID,organizationName:'Synthetic operator',confirmedMajorCount:count,mark:null})});
    const {user}=renderRoute(`/companies/${ID}?tab=work`,{locale:'en'});
    await screen.findByText(en.privateWork.banner);
    await waitFor(()=>expect(document.querySelector('[data-work-section="cooperation"] button')).toBeTruthy());
    const card=document.querySelector('[data-work-section="cooperation"]') as HTMLElement;
    await user.click(await within(card).findByRole('button',{name:en.privateWork.add.cooperation}));
    const panel=await screen.findByRole('dialog');
    await user.click(within(panel).getByRole('button',{name:en.privateWork.save}));
    const group=within(panel).getByRole('radiogroup'), yes=within(group).getByRole('radio',{name:en.privateWork.yes});
    expect(within(panel).getByText(en.privateWork.cooperationRequired).id).toBe(group.getAttribute('aria-describedby'));
    expect(document.activeElement).toBe(yes);
    await user.click(yes);
    expect(within(panel).queryByText(en.privateWork.cooperationRequired)).toBeNull();
    await user.click(within(panel).getByRole('button',{name:en.privateWork.save}));
    await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(()=>expect(document.body.textContent).toContain(en.company.worksWithValue.replace('{count}','2')));
  });
  it("saves from the actual profile editor and keeps the same operation key after an unknown response",async()=>{
    const entries=[entry(66,true)], calls:{key:string|null;context:string|null;data:unknown}[]=[];
    stubApi({...privateFixtures,"GET /api/auth/me":{body:me("operator")},[`GET ${API}`]:{body:operatorCard()},[`GET ${work}`]:()=>Response.json({cooperation:null,legacyPending:false,review:null,items:entries,counts:{cooperation:0,visit:0,note:entries.length}}),[`POST ${work}`]:(_u,init)=>{const h=new Headers(init?.headers),data=JSON.parse(String(init?.body));calls.push({key:h.get('idempotency-key'),context:h.get('x-imbc-work-context'),data});if(calls.length===1)return new Response(null,{status:503});const n={...entry(69,true),text:data.text};entries.unshift(n);return Response.json(n,{status:201});}});
    const {user}=renderRoute(`/companies/${ID}`,{locale:'en'});await screen.findByText('Synthetic owner note');const history=document.querySelector('[data-work-section="note"]') as HTMLElement;await user.click(within(history).getByRole('button',{name:'Add note'}));let panel=await screen.findByRole('dialog');
    await user.click(within(panel).getByRole('button',{name:en.privateWork.save}));
    const note=within(panel).getByRole('textbox');
    expect(within(panel).getByText(en.privateWork.noteRequired).id).toBe(note.getAttribute('aria-describedby'));
    expect(document.activeElement).toBe(note);
    expect(calls).toHaveLength(0);
    await user.type(note,'Shared only in our tenant');
    expect(within(panel).queryByText(en.privateWork.noteRequired)).toBeNull();
    await user.click(within(panel).getByRole('button',{name:'Save'}));await within(panel).findByText('Could not save. Please try again');panel=screen.getByRole('dialog');await user.click(within(panel).getByRole('button',{name:'Save'}));await screen.findByText('Shared only in our tenant');expect(calls).toHaveLength(2);expect(calls[0]?.key).toMatch(/^[0-9a-f-]{36}$/);expect(calls[0]).toEqual(calls[1]);expect(calls[0]?.data).toEqual({kind:'note',text:'Shared only in our tenant',attachmentIds:[]});expect(screen.queryByRole('dialog')).toBeNull();
  });
  it("keeps the full private history read-only on mobile and excludes it from the observer profile",async()=>{mount("operator",true);await screen.findByText("Synthetic colleague note");expect(document.querySelector('[data-work-section] button')).toBeNull();expect(document.querySelector('.profile-work-quick-actions')).toBeNull();cleanup();mount("observer");await screen.findByRole('heading',{level:1});expect(mainTab('work')).toBeNull();expect(document.querySelector('[data-work-section]')).toBeNull();});
});

describe("«Работа с компанией» по ролям (GEN-08)", () => {
  const block = () => document.querySelector("section.imbc-card.sme-block") as HTMLElement | null;
  const links = () =>
    Array.from(block()?.querySelectorAll(".sme-buttons > a") ?? []).map((a) => [a.textContent, a.getAttribute("href")]);

  it("оператор: блока ссылок нет, как в прототипе — работа с компанией в своём разделе, запросы шторкой", async () => {
    open("operator", operatorCard(), `/companies/${ID}`);
    await screen.findByRole("heading", { level: 1 });
    expect(block()).toBeNull();
    expect(document.querySelectorAll("h2.section-title")).toHaveLength(0);
    // Решение владельца 30.11.2026: записи прежних страниц перенесены в «Работу с компанией» (миграция 0107) —
    // строки «Записи прежних разделов» и ссылок на прежние страницы больше нет.
    expect(document.querySelector("[data-operator-legacy-links]")).toBeNull();
    for (const page of ["operator-notes", "operator-visits", "operator-cooperation"])
      expect(document.querySelector(`a[href$="/${page}"]`), page).toBeNull();
    expect(screen.queryByText(en.portal.company.legacyRecords, { exact: false })).toBeNull();
    expect(document.querySelector(`.profile-content a[href^="/operator/requests"]`)).toBeNull();
  });

  it("expert: «Панель специалиста IMBC» — статус, обследование и Tier, ссылки на записи строкой", async () => {
    open("expert", internalCard(operatorCard()));
    await screen.findByRole("heading", { level: 1 });
    expect(within(block()!).getByRole("heading", { name: en.portal.company.smePanel.title })).toBeTruthy();
    expect(within(block()!).getByText(en.portal.company.smePanel.published)).toBeTruthy();
    expect(links()).toEqual([[en.smeField.recordAction, `/imbc/profiles/${ID}/inspections/new`]]);
    expect(within(block()!).getByRole("button", { name: en.smeTier.title })).toBeTruthy();
    const records = Array.from(block()!.querySelectorAll(".sme-panel-links > a")).map((a) => [a.textContent, a.getAttribute("href")]);
    // P1-05 (05.12.2026): operator notes and visits are the operator organisation's only — no links for IMBC.
    expect(records).toEqual([
      [en.operatorCooperation.title, `/imbc/profiles/${ID}/operator-cooperation`],
      [en.diligence.open, `/imbc/profiles/${ID}/due-diligence`],
      [en.siteSurvey.openSurveys, `/imbc/profiles/${ID}/site-surveys`],
      [en.imbcRecords.open, `/imbc/profiles/${ID}/records`],
      [en.agarCdp.open, `/imbc/profiles/${ID}/agar-cdp`],
    ]);
  });

  it("директор: блока нет, те же страницы — в последнем разделе «Взаимодействия» (directorProfile прототипа, OPR-22)", async () => {
    open("director", internalCard(operatorCard({ pendingChanges: true })));
    await screen.findByRole("heading", { level: 1 });
    expect(block()).toBeNull();
    const d = en.directorProfile;
    expect(Array.from(document.querySelectorAll("[data-profile-tabs=main] a"), (a) => a.getAttribute("data-fv")).at(-1)).toBe("interactions");
    const section = document.querySelector('[data-profile-section="interactions"]') as HTMLElement;
    expect(within(section).getByRole("heading", { level: 2, name: d.title })).toBeTruthy();
    const rows = () => Array.from(section.querySelectorAll(".kv-row"), (row) => [
      row.querySelector(".kv-label")?.textContent,
      row.querySelector("[data-director-count]")?.textContent ?? null,
      row.querySelector("a")?.getAttribute("href") ?? row.querySelector(".kv-value")?.textContent,
    ]);
    // Числа визитов и заметок (RM 28.11: ГД «читает сводные показатели»). P1-05 (05.12.2026): самих записей ГД не
    // читает — ссылки «Открыть» нет.
    await waitFor(() => expect(rows()).toEqual([
      [d.majorOperators, null, `/imbc/profiles/${ID}/operator-cooperation`],
      [d.visits, "3", "3"],
      [d.notes, "0", "0"],
      [d.pending, null, d.pending],
    ]));
    expect(section.querySelector('a[href*="operator-activity"]')).toBeNull();
    const summary = (vi.mocked(fetch).mock.calls as [unknown, RequestInit | undefined][]).find(([url]) => String(url).endsWith("/operator-activity/summary"));
    expect(new Headers(summary?.[1]?.headers).get("x-imbc-work-context")).toBeTruthy();
    const internal = section.querySelector("[data-director-internal-links]") as HTMLElement;
    expect(Array.from(internal.querySelectorAll("a"), (a) => [a.textContent, a.getAttribute("href")])).toEqual([
      [en.diligence.open, `/imbc/profiles/${ID}/due-diligence`],
      [en.siteSurvey.openSurveys, `/imbc/profiles/${ID}/site-surveys`],
      [en.imbcRecords.open, `/imbc/profiles/${ID}/records`],
      [en.agarCdp.open, `/imbc/profiles/${ID}/agar-cdp`],
    ]);
  });

  it("наблюдатель и оператор на телефоне: блока нет", async () => {
    open("observer", observerCard());
    await screen.findByRole("heading", { level: 1 });
    expect(block()).toBeNull();
    cleanup();

    mockSmallScreen(true);
    open("operator", operatorCard());
    await screen.findByRole("heading", { level: 1 });
    expect(block()).toBeNull();
  });
});

describe("MAN-06/MAN-09: название, не подтверждённое источником", () => {
  it("в шапке профиля рядом с БИН — пометка, если вместо названия показан БИН", async () => {
    open("operator", operatorCard({ nameRu: "900000000001", nameEn: "900000000001", legalName: null }));
    await screen.findByRole("heading", { level: 1, name: "900000000001" });
    const header = document.querySelector("[data-profile-main-header]") as HTMLElement;
    expect(within(header).getByText(en.portal.catalogue.nameUnconfirmed)).toBeTruthy();
  });
  it("обычное название пометки не получает", async () => {
    open("operator", operatorCard());
    await screen.findByRole("heading", { level: 1 });
    expect(document.querySelector("[data-name-unconfirmed]")).toBeNull();
  });
});

describe("опубликованная карточка и внутренние редакции", () => {
  const publishedAddress = "Published catalogue address";
  const pendingAddress = "Internal address submitted for review";
  function distinctEditions() {
    const published = operatorCard();
    published.verifiedSections.main_information.legalInformation.legalAddress = publishedAddress;
    const card = internalCard(published);
    const main = card.selectedSections.find(s => s.kind === "main_information");
    if (!main?.data) throw new Error("Missing synthetic main section");
    main.data.legalInformation.legalAddress = pendingAddress;
    main.data.legalInformation.legalName = null;
    main.basis = "pending";
    main.state = "submitted";
    return { published, card };
  }

  it("показывает администратору опубликованный адрес и отправленный на проверку отдельно", async () => {
    open("administrator", distinctEditions().card);
    const internal = await screen.findByRole("region", {name: "Current profile revisions"});
    const about = screen.getByRole("region", {name: company.tab.about});
    expect(screen.getByRole("heading", {name: "Published registry profile"})).toBeTruthy();
    expect(screen.getByRole("link", {name: "Current profile revisions"}).getAttribute("href")).toBe("#" + internal.id);
    expect(within(about).getByText(publishedAddress)).toBeTruthy();
    expect(within(about).queryByText(pendingAddress)).toBeNull();
    expect(within(internal).getByText(pendingAddress).previousElementSibling?.textContent).toBe(en.profileEditor.legalAddress);
    expect(within(internal).getByText(en.profile.company).nextElementSibling?.textContent).toBe("—");
    expect(within(internal).queryByText(publishedAddress)).toBeNull();
    expect(within(internal).getByText(en.internalProfileSections.pending)).toBeTruthy();
    expect(within(internal).getAllByText(en.internalProfileSections.verified)).toHaveLength(6);
  });

  it.each(["expert", "director", "operator", "observer"] as const)("%s видит только опубликованную редакцию", async role => {
    const {published, card} = distinctEditions();
    open(role, role === "operator" || role === "observer" ? published : card);
    await screen.findByText(publishedAddress);
    expect(screen.queryByText(pendingAddress)).toBeNull();
    expect(screen.queryByRole("region", {name: "Current profile revisions"})).toBeNull();
    expect(screen.queryByRole("link", {name: "Current profile revisions"})).toBeNull();
  });

  it("производителю недоступен запрос каталожной карточки", async () => {
    const account = me("administrator");
    const read = vi.fn(() => Response.json(distinctEditions().card));
    stubApi({
      "GET /api/auth/me": {body: {...account, user: {...account.user, role: "manufacturer", organizationType: "manufacturer"}}},
      [`GET ${API}`]: read,
    });
    const {router} = renderRoute(`/companies/${ID}`, {locale: "en"});
    await waitFor(() => expect(router.state.location.pathname).toBe("/manufacturer/overview"));
    expect(read).not.toHaveBeenCalled();
    expect(screen.queryByText(pendingAddress)).toBeNull();
  });

  it("убирает внутреннюю редакцию до ответа на запрос из нового сеанса наблюдателя", async () => {
    const {published, card} = distinctEditions();
    const next = me("observer");
    next.user.id = uuid(99);
    let switched = false;
    let deliver!: (response: Response) => void;
    const publicRead = new Promise<Response>(resolve => { deliver = resolve; });
    stubApi({
      "GET /api/auth/me": () => Response.json(switched ? next : me("administrator")),
      [`GET ${API}`]: () => switched ? publicRead : Response.json(card),
    });
    const {queryClient} = renderRoute(`/companies/${ID}`, {locale: "en"});
    await screen.findByText(pendingAddress);
    switched = true;
    await act(async () => { queryClient.setQueryData(meKey, next); });
    await waitFor(() => expect(screen.queryByText(pendingAddress)).toBeNull());
    expect(screen.queryByText(publishedAddress)).toBeNull();
    await act(async () => { deliver(Response.json(published)); });
    await screen.findByText(publishedAddress);
    expect(screen.queryByText(pendingAddress)).toBeNull();
  });
});

describe("внутренняя карточка без публикации и состояния", () => {
  it("показывает администратору рабочий черновик у компании без публикации", async () => {
    const card=internalCard(null);
    const main=card.selectedSections.find(s=>s.kind==="main_information")!;
    if (!main.data) throw new Error("Missing synthetic main section");
    main.data.legalInformation.legalAddress="Synthetic admin-only draft address";
    open("administrator",card);
    const sections=await screen.findByRole("region",{name:"Profile sections"});
    expect(within(sections).getByText("Synthetic admin-only draft address")).toBeTruthy();
    expect(within(sections).getByText("Current draft")).toBeTruthy();
    expect(within(sections).getAllByText("No data submitted")).toHaveLength(6);
  });
  // Ответ Абая 13.11 №26: эксперт и директор читают неопубликованный профиль целиком — та же рамка OP-03 по текущим
  // редакциям внутреннего чтения; признаков публикации (Tier, актуальность, «N из 3», PDF) у неё нет.
  const unpublished = () => {
    const card = internalCard(null);
    card.profileStatus = "returned";
    const main = card.selectedSections.find((s) => s.kind === "main_information")!;
    if (main.kind !== "main_information" || !main.data) throw new Error("Missing synthetic main section");
    main.data.legalInformation.legalAddress = "Synthetic returned draft address";
    const contacts = card.selectedSections.findIndex((s) => s.kind === "contacts");
    card.selectedSections[contacts] = { kind: "contacts", revisionId: uuid(51), basis: "candidate", state: "submitted", data: { contacts: [
      { fullName: "Synthetic Focal", position: "Lead", email: "focal@example.local", phone: "+77000000000", roleId: null, isFocalPoint: true },
      { fullName: "Synthetic Staff", position: null, email: "staff@example.local", phone: null, roleId: null, isFocalPoint: false },
    ] } };
    const products = card.selectedSections.findIndex((s) => s.kind === "products");
    card.selectedSections[products] = { kind: "products", revisionId: uuid(52), basis: "working", state: "working",
      data: { lines: [line("Synthetic product")], selectedReferences: { commodityTypes: [], tnVed: [], kpved: [], units: [] }, extract: null } };
    return card;
  };
  it("директор: неопубликованный профиль — полная рамка с разделами, статус анкеты, без PDF (ответ Абая 13.11 №26)", async () => {
    open("director", unpublished(), `/companies/${ID}?tab=docs`);
    const title = await screen.findByRole("heading", { level: 1, name: "Synthetic Works LLP" });
    const page = title.closest('section[data-screen="OP-03"]') as HTMLElement;
    expect(page.querySelector("nav.profile-breadcrumbs")).toBeTruthy();
    expect(Array.from(page.querySelectorAll("[data-profile-section]"), (n) => n.getAttribute("data-profile-section")))
      .toEqual(["about", "products", "production", "docs", "contacts", "interactions"]);
    expect(Array.from(page.querySelectorAll(".profile-header .profile-statuses .badge, .profile-header .profile-statuses > *"), (n) => n.textContent))
      .toContain(en.profile.statusValue.returned);
    expect(page.querySelector(".profile-header")?.textContent).not.toContain(company.verifiedImbc);
    expect(within(page).getByText("Synthetic returned draft address")).toBeTruthy();
    expect(within(page).getByText(en.company.notPublished)).toBeTruthy();
    expect(within(page).queryByText(company.kv.tier)).toBeNull();
    expect(within(page).getByText("Synthetic product")).toBeTruthy();
    // Контактное лицо — первым, затем контакты раздела.
    const contacts = page.querySelector('[data-profile-section="contacts"]') as HTMLElement;
    expect(within(contacts).getByText("Synthetic Focal")).toBeTruthy();
    expect(within(contacts).getByText("Synthetic Staff")).toBeTruthy();
    const interactions = page.querySelector('[data-profile-section="interactions"]') as HTMLElement;
    const major = Array.from(interactions.querySelectorAll(".kv-row")).find((row) =>
      row.querySelector(".kv-label")?.textContent === en.directorProfile.majorOperators)!;
    expect(major.querySelector("a")).toBeNull();
    expect(document.querySelector('[data-fa="profile-pdf-download"]')).toBeNull();
    expect(document.title).toBe(`Synthetic Works LLP · ${en.common.appName}`);
  });
  it("эксперт: неопубликованный профиль — панель специалиста со статусом анкеты, без «Изменить Tier»; раздел истории проверок", async () => {
    open("expert", unpublished());
    await screen.findByRole("heading", { level: 1, name: "Synthetic Works LLP" });
    const block = document.querySelector("section.imbc-card.sme-block") as HTMLElement;
    expect(within(block).getByText(en.profile.statusValue.returned)).toBeTruthy();
    expect(within(block).queryByText(en.portal.company.smePanel.published)).toBeNull();
    expect(within(block).queryByRole("button", { name: en.smeTier.title })).toBeNull();
    expect(document.querySelector('[data-profile-section="history"]')).toBeTruthy();
    expect(screen.getByText("Synthetic returned draft address")).toBeTruthy();
  });
  it("IMBC-11: внутренняя карточка говорит сотруднику IMBC, почему операторы не видят компанию", async () => {
    stubApi({
      ...privateFixtures,
      "GET /api/auth/me": { body: me("director") },
      [`GET ${API}`]: { body: internalCard(null) },
      [`GET /api/v1/profiles/${ID}/due-diligence/visibility`]: {
        body: { profileId: ID, visibleToOperators: false, hiddenReason: "no_diligence_result", diligenceResult: null },
      },
    });
    renderRoute(`/companies/${ID}`, { locale: "en" });
    await screen.findByRole("heading", { level: 1, name: "Synthetic Works LLP" });
    const notice = await waitFor(() => {
      const node = document.querySelector<HTMLElement>("[data-catalog-visibility]");
      expect(node).not.toBeNull();
      return node!;
    });
    expect(notice.textContent).toContain(en.catalogVisibility.reason.no_diligence_result);
    // The director reads the reason; only an SME can set the result (imbc_records.edit).
    expect(notice.querySelector("a")).toBeNull();
  });

  it("IMBC-11, REV-07: карточка видимой компании подтверждает сотруднику IMBC, что операторы её видят; оператору блока нет", async () => {
    const visibility = vi.fn(() =>
      Response.json({ profileId: ID, visibleToOperators: true, hiddenReason: null, diligenceResult: "green" }),
    );
    stubApi({
      ...privateFixtures,
      "GET /api/auth/me": { body: me("expert") },
      [`GET ${API}`]: { body: internalCard(operatorCard()) },
      [`GET /api/v1/profiles/${ID}/due-diligence/visibility`]: visibility,
    });
    renderRoute(`/companies/${ID}`, { locale: "kk" });
    const notice = await waitFor(() => {
      const node = document.querySelector<HTMLElement>('[data-catalog-visibility="visible"]');
      expect(node).not.toBeNull();
      return node!;
    });
    expect(notice.textContent).toBe(kk.catalogVisibility.visible);
    expect(notice.closest('[data-profile-section="about"]')).not.toBeNull();
    expect(notice.querySelector("a")).toBeNull();
    cleanup();

    visibility.mockClear();
    open("operator", operatorCard());
    await screen.findByRole("heading", { level: 1, name: "Synthetic Works LLP" });
    expect(document.querySelector("[data-catalog-visibility]")).toBeNull();
    expect(visibility).not.toHaveBeenCalled();
  });

  it("загрузка — скелет в шапке и четыре карточки; один заголовок вкладки", async () => {
    stubApi({...privateFixtures,
      "GET /api/auth/me": { body: me("operator") },
      [`GET ${API}`]: () => new Promise<Response>(() => {}),
    });
    renderRoute(`/companies/${ID}`, { locale: "ru" });
    await waitFor(() => expect(document.querySelector(".profile-page .skeleton-line")).toBeTruthy());
    expect(document.querySelectorAll(".skeleton-grid .skeleton-card")).toHaveLength(4);
    expect(document.title).toBe(`${ru.company.title} · ${ru.common.appName}`);
    expect(document.querySelectorAll("title")).toHaveLength(1);
    expect(screen.queryAllByRole("heading", { level: 1 })).toHaveLength(0);
  });
});

describe("ширина страницы и состояния (OPR-09)", () => {
  /** Рамка страницы — прямой потомок контейнера маршрута `#view-final`, без обёртки `max-w-5xl` между ними. */
  const expectFullWidth = () => {
    const view = document.getElementById("view-final") as HTMLElement;
    const frame = view.querySelector("section.profile-page, section[data-screen='OP-03']") as HTMLElement;
    expect(frame.parentElement).toBe(view);
    expect(view.querySelector(".max-w-5xl")).toBeNull();
  };

  it("профиль на всю ширину во всех состояниях", async () => {
    open("operator", operatorCard());
    await screen.findByRole("heading", { level: 1 });
    expectFullWidth();
    cleanup();

    open("director", internalCard(null));
    await screen.findByRole("heading", { level: 1 });
    expectFullWidth();
    cleanup();

    stubApi({...privateFixtures, "GET /api/auth/me": { body: me("operator") }, [`GET ${API}`]: problem(404, "not_found") });
    renderRoute(`/companies/${ID}`, { locale: "en" });
    // Не найдено: карточка прототипа и ссылка «Вернуться в каталог» на /catalog.
    expect((await screen.findByRole("link", { name: company.backToCatalogue })).getAttribute("href")).toBe("/catalog");
    expectFullWidth();
    cleanup();

    stubApi({...privateFixtures,
      "GET /api/auth/me": { body: me("operator") },
      [`GET ${API}`]: () => Response.json({ status: 503, code: "unavailable", title: "unavailable" }, { status: 503 }),
    });
    renderRoute(`/companies/${ID}`, { locale: "en" });
    await screen.findByRole("alert");
    expectFullWidth();
    cleanup();

    stubApi({...privateFixtures, "GET /api/auth/me": { body: me("operator") }, [`GET ${API}`]: () => new Promise<Response>(() => {}) });
    renderRoute(`/companies/${ID}`, { locale: "en" });
    await waitFor(() => expect(document.querySelector(".profile-page .skeleton-line")).toBeTruthy());
    expectFullWidth();
  });
});

describe("короткая страница и высота шапки оболочки", () => {
  it("страница без прокрутки: активна «Сведения», а не последний раздел", async () => {
    stubLayout();
    // Документ не прокручивается: высота равна нулю, окно не сдвинуто.
    Object.defineProperty(document.documentElement, "scrollHeight", { configurable: true, value: 100 });
    open("operator", operatorCard());
    await screen.findByRole("heading", { level: 1 });
    await waitFor(() => expect(scrollTo).toHaveBeenCalled());
    scrollWindow(0);
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    });
    expect(current(mainNav())).toBe("about");
  });

  it("--topbar-height следует за высотой шапки оболочки на каждом кадре", async () => {
    stubLayout();
    open("operator", operatorCard());
    await screen.findByRole("heading", { level: 1 });
    const page = document.querySelector('section[data-screen="OP-03"]') as HTMLElement;
    await waitFor(() => expect(page.style.getPropertyValue("--topbar-height")).toBe("60px"));
    layout.shell = 98;
    scrollWindow(10);
    await waitFor(() => expect(page.style.getPropertyValue("--topbar-height")).toBe("98px"));
  });
});

describe("одна загрузка PDF на страницу (OPR-13)", () => {
  const PDF = `${API}/pdf`;
  const barButton = () => stickyBar().querySelector('[data-fa="profile-pdf-download"]') as HTMLElement;
  const showBar = async () => {
    layout.headerBottom = 20;
    scrollWindow(700);
    await waitFor(() => expect(stickyBar().getAttribute("data-visible")).toBe("true"));
  };
  const hideBar = async () => {
    layout.headerBottom = 300;
    scrollWindow(0);
    await waitFor(() => expect(stickyBar().getAttribute("data-visible")).toBe("false"));
  };

  it("щелчок по кнопке шапки, затем панели — один запрос", async () => {
    stubLayout();
    let release!: (response: Response) => void;
    const api = stubApi({...privateFixtures,
      "GET /api/auth/me": { body: me("observer") },
      [`GET ${API}`]: { body: observerCard() },
      [`GET ${PDF}`]: () => new Promise<Response>((resolve) => (release = resolve)),
    });
    const { user } = renderRoute(`/companies/${ID}`, { locale: "en" });
    await user.click(await screen.findByRole("button", { name: company.downloadPdf }));
    await waitFor(() => expect(api.mock.calls.filter(([url]) => url === PDF)).toHaveLength(1));
    await showBar();
    // Скачивание идёт: кнопка панели занята тем же состоянием и щелчок запроса не добавляет.
    expect(barButton().hasAttribute("disabled")).toBe(true);
    await user.click(barButton());
    expect(api.mock.calls.filter(([url]) => url === PDF)).toHaveLength(1);
    // «Подготавливаем…» — одно, под панелью, которая на виду.
    expect(document.querySelectorAll('[role="status"][data-download-message]')).toHaveLength(1);
    expect(stickyBar().querySelector("[data-download-message]")).toBeTruthy();
    release(new Response("x", { status: 500 }));
    await waitFor(() => expect(document.querySelectorAll('[role="alert"]')).toHaveLength(1));
  });

  it("сбой после возврата наверх виден: одна ошибка под кнопкой шапки, не в скрытой панели", async () => {
    stubLayout();
    stubApi({...privateFixtures,
      "GET /api/auth/me": { body: me("observer") },
      [`GET ${API}`]: { body: observerCard() },
      [`GET ${PDF}`]: async () => {
        await new Promise((resolve) => setTimeout(resolve, 30));
        return new Response("x", { status: 500 });
      },
    });
    const { user } = renderRoute(`/companies/${ID}`, { locale: "en" });
    await screen.findByRole("heading", { level: 1 });
    await showBar();
    await user.click(barButton());
    await hideBar();
    const alert = await screen.findByRole("alert");
    expect(document.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(stickyBar().contains(alert)).toBe(false);
    expect(alert.textContent).toBe(en.catalogDownload.failed);
  });

  it("телефон: панель скрыта стилем, поэтому сообщение остаётся под кнопкой шапки, даже когда шапка ушла вверх (NFR-14, OPR-13)", async () => {
    stubLayout();
    mockSmallScreen(true);
    stubApi({...privateFixtures,
      "GET /api/auth/me": { body: me("observer") },
      [`GET ${API}`]: { body: observerCard() },
      [`GET ${PDF}`]: () => new Promise<Response>(() => {}),
    });
    const { user } = renderRoute(`/companies/${ID}`, { locale: "en" });
    await user.click(await screen.findByRole("button", { name: company.downloadPdf }));
    layout.headerBottom = 20;
    scrollWindow(700);
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    });
    expect(stickyBar().getAttribute("data-visible")).toBe("false");
    const messages = document.querySelectorAll('[role="status"][data-download-message]');
    expect(messages).toHaveLength(1);
    expect(stickyBar().contains(messages[0]!)).toBe(false);
  });
});

describe("шапка оболочки схлопывается во время прокрутки к разделу (OPR-09)", () => {
  // Оболочка сжимает `#portal-header` (98 → 44 px) после первой прокрутки: отступ якоря, посчитанный заранее,
  // оказывается больше нужного, и по окончании удержания цели вкладка сбивается на предыдущий раздел.
  const callbacks: (() => void)[] = [];
  const stubObserver = () => {
    callbacks.length = 0;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          callbacks.push(callback);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  };
  const resizeShell = (height: number) => {
    layout.shell = height;
    act(() => {
      for (const callback of callbacks) callback();
    });
  };
  const bothNavs = (tab: string) => {
    expect(current(mainNav())).toBe(tab);
    expect(current(stickyBar())).toBe(tab);
  };

  it("?tab=docs: поправка отступа и вкладка не сбивается", async () => {
    stubLayout();
    stubObserver();
    layout.shell = 98;
    open("operator", operatorCard(), `/companies/${ID}?tab=docs`);
    await screen.findByRole("heading", { level: 1 });
    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith({ top: 1500 - (98 + 50 + 16), behavior: "auto" }));

    resizeShell(44);
    await waitFor(() => expect(scrollTo).toHaveBeenLastCalledWith({ top: 1500 - (44 + 50 + 16), behavior: "auto" }));
    scrollWindow(1500 - (44 + 50 + 16));
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    });
    bothNavs("docs");
  });

  it("щелчок по вкладке с верха страницы: та же поправка", async () => {
    stubLayout();
    stubObserver();
    layout.shell = 98;
    const { user } = open("operator", operatorCard());
    await screen.findByRole("heading", { level: 1 });
    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "auto" }));
    scrollTo.mockClear();
    await user.click(mainTab("docs"));
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 1500 - (98 + 50 + 16), behavior: "smooth" });

    resizeShell(44);
    await waitFor(() => expect(scrollTo).toHaveBeenLastCalledWith({ top: 1500 - (44 + 50 + 16), behavior: "smooth" }));
    scrollWindow(1500 - (44 + 50 + 16));
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    });
    bothNavs("docs");
  });

  const frame = () =>
    act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    });

  // Порядок настоящего браузера: мгновенная прокрутка приходит к цели раньше, чем оболочка успевает схлопнуть шапку.
  it("?tab=docs: шапка схлопнулась уже после того, как раздел достигнут, — поправка всё равно делается", async () => {
    stubLayout();
    stubObserver();
    layout.shell = 98;
    open("operator", operatorCard(), `/companies/${ID}?tab=docs`);
    await screen.findByRole("heading", { level: 1 });
    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith({ top: 1500 - (98 + 50 + 16), behavior: "auto" }));
    scrollWindow(1500 - (98 + 50 + 16));
    await frame();
    scrollTo.mockClear();

    // Высота шапки меняется с переходом: поправка идёт за каждым промежуточным значением до конечного.
    for (const height of [90, 76, 61, 50, 44]) resizeShell(height);
    expect(scrollTo).toHaveBeenCalledTimes(5);
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 1500 - (44 + 50 + 16), behavior: "auto" });
    await frame();
    bothNavs("docs");
    scrollWindow(1500 - (44 + 50 + 16));
    await frame();
    bothNavs("docs");
  });

  it("раздел достигнут, человек прокрутил страницу сам — схлопнувшаяся шапка страницу не возвращает", async () => {
    stubLayout();
    stubObserver();
    layout.shell = 98;
    open("operator", operatorCard(), `/companies/${ID}?tab=docs`);
    await screen.findByRole("heading", { level: 1 });
    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith({ top: 1500 - (98 + 50 + 16), behavior: "auto" }));
    scrollWindow(1500 - (98 + 50 + 16));
    await frame();
    // Полоса прокрутки: ни колеса, ни касания, ни клавиш.
    scrollWindow(700);
    await frame();
    scrollTo.mockClear();

    resizeShell(44);
    await frame();
    expect(scrollTo).not.toHaveBeenCalled();
    bothNavs("products");
  });

  it("колесо во время удержания снимает цель: поправки нет", async () => {
    stubLayout();
    stubObserver();
    layout.shell = 98;
    open("operator", operatorCard(), `/companies/${ID}?tab=docs`);
    await screen.findByRole("heading", { level: 1 });
    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith({ top: 1500 - (98 + 50 + 16), behavior: "auto" }));
    act(() => {
      window.dispatchEvent(new Event("wheel"));
    });
    scrollTo.mockClear();
    resizeShell(44);
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    });
    expect(scrollTo).not.toHaveBeenCalled();
  });

  // m4: страницу сдвинула не шапка (полоса прокрутки, find-in-page) — поправка не тянет её обратно к разделу.
  it("во время удержания страницу увели полосой прокрутки за раздел — смена высоты шапки не поправляет (OPR-09)", async () => {
    stubLayout();
    stubObserver();
    layout.shell = 98;
    open("operator", operatorCard(), `/companies/${ID}?tab=docs`);
    await screen.findByRole("heading", { level: 1 });
    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith({ top: 1500 - (98 + 50 + 16), behavior: "auto" }));
    // Цель ещё не достигнута (удержание идёт), а страницу утащили ниже раздела: ни колеса, ни касания, ни клавиш.
    scrollWindow(2600);
    await frame();
    scrollTo.mockClear();

    resizeShell(44);
    await frame();
    expect(scrollTo).not.toHaveBeenCalled();
    resizeShell(98);
    await frame();
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("раздел достигнут, полоса прокрутки и смена высоты шапки в одном кадре — поправки нет (OPR-09)", async () => {
    stubLayout();
    stubObserver();
    layout.shell = 98;
    open("operator", operatorCard(), `/companies/${ID}?tab=docs`);
    await screen.findByRole("heading", { level: 1 });
    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith({ top: 1500 - (98 + 50 + 16), behavior: "auto" }));
    scrollWindow(1500 - (98 + 50 + 16));
    await frame();
    scrollTo.mockClear();

    // Кадр прокрутки ещё не пришёл, а наблюдатель размера уже сообщил о новой высоте шапки.
    scrollWindow(700);
    resizeShell(44);
    await frame();
    expect(scrollTo).not.toHaveBeenCalled();
  });
});

describe("возврат во вкладку: профиль остаётся на месте (OPR-09, R18)", () => {
  // Повторное подтверждение сеанса (`refetchOnWindowFocus: "always"`) показывает скелет и монтирует рамку заново:
  // позиция той же записи истории восстанавливается, `?tab=` второй раз не применяется.
  const DOCS = { top: 1500 - (60 + 50 + 16), behavior: "auto" };
  const frame = () =>
    act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    });
  const meResponse = () =>
    new Response(JSON.stringify(me("operator")), { status: 200, headers: { "content-type": "application/json" } });
  /** Me отвечает сразу; после `hold()` — когда тест отпустит (`release()`). */
  function stubSlowMe() {
    const pending: (() => void)[] = [];
    let held = false;
    stubApi({...privateFixtures,
      "GET /api/auth/me": () =>
        held ? new Promise<Response>((resolve) => pending.push(() => resolve(meResponse()))) : meResponse(),
      [`GET ${API}`]: { body: operatorCard() },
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
  async function revalidate(me: ReturnType<typeof stubSlowMe>) {
    me.hold();
    act(() => {
      window.dispatchEvent(new Event("visibilitychange"));
    });
    // Скелет: рамка размонтирована. Страница схлопнулась — браузер прижал прокрутку к нулю.
    await waitFor(() => expect(document.querySelector('section[data-screen="OP-03"]')).toBeNull());
    scrollWindow(0);
    await frame();
    await act(async () => {
      me.release();
    });
    await screen.findByRole("heading", { level: 1 });
  }
  const calls = (value: unknown) => scrollTo.mock.calls.filter(([arg]: unknown[]) => JSON.stringify(arg) === JSON.stringify(value)).length;

  it("та же запись истории: позиция восстанавливается, к «Документам» не прокручивает", async () => {
    stubLayout();
    const slow = stubSlowMe();
    renderRoute(`/companies/${ID}?tab=docs`, { locale: "en" });
    await screen.findByRole("heading", { level: 1 });
    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith(DOCS));
    scrollWindow(700);
    await frame();
    scrollTo.mockClear();

    await revalidate(slow);
    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith({ top: 700, behavior: "auto" }));
    await frame();
    await frame();
    expect(calls(DOCS)).toBe(0);
    expect(calls({ top: 0, behavior: "auto" })).toBe(0);
  });

  it("другая запись истории: `?tab=` применяется", async () => {
    stubLayout();
    stubSlowMe();
    const { router } = renderRoute(`/companies/${ID}?tab=docs`, { locale: "en" });
    await screen.findByRole("heading", { level: 1 });
    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith(DOCS));
    scrollWindow(700);
    await frame();
    // Ушли и вернулись ссылкой — новая запись истории с тем же адресом.
    await act(() => router.navigate("/no-such-page"));
    Object.defineProperty(window, "scrollY", { configurable: true, writable: true, value: 0 });
    scrollTo.mockClear();
    await act(() => router.navigate(`/companies/${ID}?tab=docs`));
    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith(DOCS));
    expect(calls({ top: 700, behavior: "auto" })).toBe(0);
  });

  it("StrictMode, первый вход: `?tab=` применяется один раз", async () => {
    stubLayout();
    stubApi({...privateFixtures, "GET /api/auth/me": { body: me("operator") }, [`GET ${API}`]: { body: operatorCard() } });
    renderRoute(`/companies/${ID}?tab=docs`, { locale: "en", strict: true });
    await screen.findByRole("heading", { level: 1 });
    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith(DOCS));
    await frame();
    await frame();
    expect(calls(DOCS)).toBe(1);
    expect(current(mainNav())).toBe("docs");
  });
});

describe("delta v1.4: короткое название и форма собственности в шапке (MAN-06)", () => {
  it("название без формы, форма — плашкой рядом с БИН, на языке интерфейса", async () => {
    open("operator", operatorCard({ nameRu: "Синтетик Воркс", nameEn: "Synthetic Works", legalForm: "LLP", legalFormShort: "ТОО" }), undefined, { locale: "ru" });
    await screen.findByRole("heading", { level: 1, name: "Синтетик Воркс" });
    const header = document.querySelector("[data-profile-main-header]") as HTMLElement;
    const badge = header.querySelector(".profile-meta [data-legal-form='LLP']") as HTMLElement;
    expect(badge.textContent).toBe("ТОО");
  });
  it("без формы плашки нет", async () => {
    open("operator", operatorCard({ legalForm: null }));
    await screen.findByRole("heading", { level: 1 });
    expect(document.querySelector("[data-profile-main-header] [data-legal-form]")).toBeNull();
  });
  it("в английском интерфейсе — LLP", async () => {
    open("operator", operatorCard({ nameEn: "Synthetic Works", legalForm: "LLP" }));
    await screen.findByRole("heading", { level: 1, name: "Synthetic Works" });
    expect(document.querySelector("[data-profile-main-header] [data-legal-form]")?.textContent).toBe("LLP");
  });
});
