// Оболочка рабочих страниц: интерфейс прячет недоступное, решает сервер (GEN-08, GEN-10).
import { can, type Dashboard, type OwnProfile, ROLES, roleHome } from "@imbc/contracts";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { useEffect } from "react";
import type { NonIndexRouteObject, RouteObject } from "react-router";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { leaveApp } from "@/lib/leave-app";
import type { Me } from "@/lib/session";
import { routes } from "@/router";

import en from "../messages/en.json";
import kk from "../messages/kk.json";
import ru from "../messages/ru.json";
import { problem, stubApi } from "./support/api";
import { overview } from "./support/profile-fixtures";
import { renderRoute } from "./support/render";

vi.mock("@/lib/leave-app", () => ({ leaveApp: vi.fn(), reloadApp: vi.fn() }));

afterEach(() => {
  vi.clearAllMocks();
});

// В jsdom у <dialog> нет showModal и close: открытие — атрибут open, закрытие — событие close.
const dialogProto = HTMLDialogElement.prototype;
const dialogMethods = { showModal: dialogProto.showModal, close: dialogProto.close };
beforeAll(() => {
  dialogProto.showModal = function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  dialogProto.close = function (this: HTMLDialogElement) {
    if (!this.hasAttribute("open")) return;
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  };
});
afterAll(() => {
  dialogProto.showModal = dialogMethods.showModal;
  dialogProto.close = dialogMethods.close;
});

/** Пункты меню роли в шапке портала. */
const menu = () => Array.from(document.querySelectorAll<HTMLAnchorElement>("#desktop-role-nav a"));
const menuHrefs = () => menu().map((link) => link.getAttribute("href"));
/** Подсвеченный пункт — класс active и aria-current="page", как syncActiveNavigation прототипа. */
const activeHrefs = () =>
  menu()
    .filter((link) => link.classList.contains("active") && link.getAttribute("aria-current") === "page")
    .map((link) => link.getAttribute("href"));
/** Открывает меню аккаунта в шапке и возвращает его панель. */
async function openAccountMenu(user: ReturnType<typeof renderRoute>["user"]) {
  await user.click(document.getElementById("shell-account-btn")!);
  const panel = document.getElementById("account-menu")!;
  expect(panel.hidden).toBe(false);
  return panel;
}

const HOME: Record<Me["user"]["role"], string> = {
  manufacturer: "/manufacturer/overview",
  administrator: "/admin/overview",
  expert: "/imbc/overview",
  director: "/dashboard",
  operator: "/dashboard",
  observer: "/dashboard",
};

const ACCOUNT_ID = "00000000-0000-4000-8000-000000000001";
const ORGANIZATION_ID = "00000000-0000-4000-8000-000000000002";

function me(role: Me["user"]["role"], gates: Me["gates"] = { mfa: true, responsibility: true }): Me {
  return {
    user: {
      id: ACCOUNT_ID,
      email: `${role}@${role}.local`,
      fullName: null,
      role,
      organizationId: ORGANIZATION_ID,
      organizationType: role === "manufacturer" || role === "operator" || role === "observer" ? role : "imbc",
      locale: "kk",
    },
    gates,
    homePath: HOME[role],
    otpDelivery: "email",
  };
}

const EMPTY_PAGE = { items: [], total: 0, page: 1, pageSize: 25 };

/** Вложенная страница под /catalog/:id: открывшись, она запросила бы API. */
function CompanyProbe() {
  useEffect(() => {
    void fetch("/api/v1/catalog/123");
  }, []);
  return <h1>company</h1>;
}

/** Настоящие корень и оболочка (их lazy из router.tsx) со страницей /catalog/:id и стартовыми страницами. */
function withCompanyPage(): RouteObject[] {
  const root = routes[0] as NonIndexRouteObject;
  const shell = root.children!.find((route) => route.lazy && route.children)!;
  const pages = shell.children!.filter((route) => route.path !== "catalog");
  return [
    {
      ...root,
      children: [
        {
          ...shell,
          children: [{ path: "catalog/:id", caseSensitive: true, element: <CompanyProbe /> }, ...pages],
        } as RouteObject,
        ...root.children!.filter((route) => route.path === "*"),
      ],
    },
  ];
}

const OWN_PROFILE = "/api/v1/profiles/own";
const OWN_SECTIONS = "/api/v1/profiles/own/sections";
const ADMIN_ACCOUNTS = "/api/v1/admin/accounts";
const SME_AGAR_INBOX = `/api/v1/imbc/agar-requests?expectedAccountId=${ACCOUNT_ID}&expectedOrganizationId=${ORGANIZATION_ID}`;
/** Все запросы к /api/v1 — без исключений. */
const apiCalls = (api: ReturnType<typeof stubApi>) =>
  api.mock.calls.map(([url]) => String(url)).filter((url) => url.startsWith("/api/v1/"));

/** Запросы стартовой страницы роли: после перехода с закрытой страницы других запросов к /api/v1 нет. */
/** Колокольчик читает ленту уведомлений на языке интерфейса (0094). */
const bellRead = (locale = "kk") => `/api/v1/notifications/feed?limit=12&offset=0&lang=${locale}`;
const BELL_READ = bellRead();
// Owner's remarks 03.12.2026 (item 7): the overview takes its type choices from its own answer, so it no longer reads the
// commodity type dictionary on start. The operator's overview also reads its operational summary (OP-01: inquiries,
// subscriptions, exports, news) once the overview has answered.
const OPERATOR_SUMMARY = [
  "/api/v1/inquiries?direction=all&sort=date&order=desc&offset=0&limit=2",
  "/api/v1/catalog/subscriptions/workspace?expectedAccountId=00000000-0000-4000-8000-000000000001&expectedOrganizationId=00000000-0000-4000-8000-000000000002&lang=kk&state=active&sort=createdOn&order=desc&offset=0&limit=2",
  "/api/v1/catalog/subscriptions/history?expectedAccountId=00000000-0000-4000-8000-000000000001&expectedOrganizationId=00000000-0000-4000-8000-000000000002&lang=kk&sort=date&order=desc&offset=0&limit=1",
  "/api/v1/news?language=kk&offset=0&limit=3",
];
// P2-09: «Показать неактивные» по умолчанию выключен — к общей сводке (типы, регионы, AGAR) добавляется выборка активных.
const ACTIVE = (path: string) => `${path}?updateStatus=active%2Coutdated&lang=kk`;
const START_REQUESTS: Record<Me["user"]["role"], string[]> = {
  manufacturer: ["/api/v1/profiles/own/portal", OWN_SECTIONS, "/api/v1/inquiries/badge"],
  expert: ["/api/v1/sme/overview", "/api/v1/sme/catalog-overview?lang=kk", ACTIVE("/api/v1/sme/catalog-overview"), "/api/v1/sme/tasks?tab=all&limit=1"],
  // Delta v1.4: the administrator's overview also shows the published manufacturer analytics.
  administrator: ["/api/v1/admin/portal/overview", "/api/v1/dashboard/overview?lang=kk", ACTIVE("/api/v1/dashboard/overview")],
  director: ["/api/v1/dashboard/overview?lang=kk", ACTIVE("/api/v1/dashboard/overview"), "/api/v1/dashboard/director-summary"],
  operator: ["/api/v1/dashboard/overview?lang=kk", ACTIVE("/api/v1/dashboard/overview"), "/api/v1/inquiries/badge", ...OPERATOR_SUMMARY],
  observer: ["/api/v1/dashboard/overview?lang=kk", ACTIVE("/api/v1/dashboard/overview")],
};
async function expectStartRequestsOnly(api: ReturnType<typeof stubApi>, role: Me["user"]["role"], entry?: string, locale = "kk") {
  const expected = START_REQUESTS[role].map((url) => url.replace("lang=kk", "lang=" + locale));
  // Every dashboard with the published map uses the same localized region dictionary as its catalogue.
  if (role !== "manufacturer") expected.push(`/api/v1/dictionaries/region/choices?lang=${locale}&q=&pageSize=100`);
  await waitFor(() => expect(apiCalls(api).sort(), entry).toEqual([...expected, bellRead(locale)].sort()));
}
const DASHBOARD: Dashboard = {
  total: 0,
  byRegion: [],
  byCommodityGroup: [],
  siteSurveyed: 0,
  unifiedRegister: 0,
  updateStatus: { active: 0, outdated: 0, unresponsive: 0 },
  tier: { tier_1: 0, tier_2: 0 },
  generatedAt: "2026-11-11T10:00:00Z",
};

const OVERVIEW = { ...DASHBOARD, production: { products: 0, groups: [], types: [] } };

const OWN_PROFILE_BODY: OwnProfile = {
  profileId: "00000000-0000-4000-8000-000000000010",
  organizationName: "ТОО «Тест»",
  bin: "240100000001",
  status: "draft",
  hasPendingChanges: false,
  updateStatus: null,
  tier: null,
  completenessPct: 0,
  registeredAt: "2026-11-11T10:00:00Z",
  verifiedAt: null,
};

function stubWorkspace(user: Me) {
  return stubApi({
    "GET /api/auth/me": { body: user },
    "GET /api/v1/catalog/search": { body: EMPTY_PAGE },
    "GET /api/v1/dashboard": { body: DASHBOARD },
    "GET /api/v1/dashboard/overview": { body: OVERVIEW },
    "GET /api/v1/sme/catalog-overview": { body: OVERVIEW },
    "GET /api/v1/sme/overview": {body:{free:0,mine:0,pendingDiligence:0,unanswered:0,upcoming:[],recent:[],agar:{year:2026,total:0,rosterLoaded:false,counts:{under_assessment:0,recommendations_issued:0,in_implementation:0,ceased:0}}}},
    "GET /api/v1/sme/tasks": {body:{items:[],total:0,offset:0,limit:20,tabs:{all:0,mine:0,free:0,done:0},owners:[]}},
    "GET /api/v1/dashboard/director-summary": {body:{verification:{total:0,verified:0,unverified:0},inquiries:{total:0,waiting:0,replied:0},surveys:{current:0,previous:0},generatedAt:DASHBOARD.generatedAt}},
    "GET /api/v1/dictionaries/commodity_type/choices": {body:{items:[],total:0,page:1,pageSize:100}},
    [`GET ${OWN_PROFILE}`]: { body: OWN_PROFILE_BODY },
    "GET /api/v1/profiles/own/portal":{body:{accountId:ACCOUNT_ID,organizationId:ORGANIZATION_ID,profileId:OWN_PROFILE_BODY.profileId,organizationName:OWN_PROFILE_BODY.organizationName,bin:OWN_PROFILE_BODY.bin,lifecycle:"draft",published:false,visibleToOperators:false,expanded:false,currentNdaAccepted:false,tier:null,surveyed:false,agarProgramme:null,lastConfirmedAt:null,updatedAt:"2026-11-11T10:00:00Z",submittedAt:null,verifiedAt:null,asOfDate:"2026-11-11",certificates:[],remarks:[],history:[]}},
    [`GET ${OWN_SECTIONS}`]: { body: overview({ profileId: OWN_PROFILE_BODY.profileId, profileStatus: "draft", completenessPct: 0 }) },
    "GET /api/v1/reviews/queue": { body: { items: [], total: 0, offset: 0, limit: 25 } },
    "GET /api/v1/reviews/queue/experts": { body: [] },
    [`GET ${SME_AGAR_INBOX}`]: {
      body: {
        reviewer: { expectedAccountId: ACCOUNT_ID, expectedOrganizationId: ORGANIZATION_ID },
        items: [],
        nextAfter: null,
      },
    },
    "GET /api/v1/admin/portal/overview": {body:{asOf:"2026-11-10T00:00:00.000Z",metrics:{activeUsers:0,activeRoles:0,userOrganizations:0,organizations:0,activeKeys:0,events24h:0},integrations:[{provider:"adata",state:"unobserved",observedAt:null},{provider:"e_ondiris",state:"unobserved",observedAt:null}],critical:[]}},
    [`GET ${ADMIN_ACCOUNTS}`]: { body: { organizations: [] } },
  });
}

describe("оболочка рабочих страниц (GEN-08, GEN-10)", () => {
  it("истёкший сеанс → вход с возвратом на страницу и фильтры", async () => {
    stubApi({ "GET /api/auth/me": problem(401, "unauthorized") });
    const { router } = renderRoute("/catalog?q=steel");

    await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
    expect(router.state.location.search).toBe("?error=session_expired&returnTo=%2Fcatalog%3Fq%3Dsteel");
    expect((await screen.findByRole("alert")).textContent).toBe(kk.login.errors.session_expired);
    expect(leaveApp).not.toHaveBeenCalled();
  });

  it("нет второго фактора → /auth/verify?returnTo=%2Fdashboard", async () => {
    stubApi({
      "GET /api/auth/me": { body: me("operator", { mfa: false, responsibility: false }) },
      "POST /api/auth/otp/send": { body: { sent: true, retryAfter: 60 } },
    });
    const { router } = renderRoute("/dashboard");

    await waitFor(() => expect(router.state.location.pathname).toBe("/auth/verify"));
    expect(router.state.location.search).toBe("?returnTo=%2Fdashboard");
  });

  it("нет ответственности → /auth/responsibility с возвратом", async () => {
    stubApi({ "GET /api/auth/me": { body: me("operator", { mfa: true, responsibility: false }) } });
    const { router } = renderRoute("/catalog?region=KZ-ATY");

    await waitFor(() => expect(router.state.location.pathname).toBe("/auth/responsibility"));
    expect(router.state.location.search).toBe("?returnTo=%2Fcatalog%3Fregion%3DKZ-ATY");
  });

  it("производитель на /catalog уходит на /manufacturer/overview; администратор на /dashboard — на /admin/overview", async () => {
    stubWorkspace(me("manufacturer"));
    let { router } = renderRoute("/catalog");
    await waitFor(() => expect(router.state.location.pathname).toBe("/manufacturer/overview"));
    expect(await screen.findByRole("heading", { level: 1, name: kk.manufacturerPortal.overview })).toBeTruthy();
    const page = within(screen.getByRole("main"));
    // Ссылка с видом кнопки остаётся ссылкой, а не кнопкой Base UI.
    // MAN-41: «Отправить на проверку IMBC» opens its window on the Overview (prototype), not a link to /profile.
    expect(page.getByRole("button", { name: kk.manufacturerPortal.submitTitle })).toBeTruthy();
    expect(document.title).toBe(`${kk.manufacturerPortal.overview} · ${kk.common.appName}`);
    // Меню производителя — профиль компании, без каталога и дашборда.
    expect(screen.getByRole("link", { name: kk.portal.shell.companyProfile }).getAttribute("href")).toBe("/profile");
    expect(menuHrefs()).toContain("/profile");
    expect(menuHrefs()).not.toContain("/catalog");
    expect(menuHrefs()).not.toContain("/dashboard");

    cleanup();
    stubWorkspace(me("administrator"));
    ({ router } = renderRoute("/dashboard"));
    await waitFor(() => expect(router.state.location.pathname).toBe("/admin/overview"));
    expect(await screen.findByRole("heading", { name: kk.adminPortal.overview })).toBeTruthy();
  });

  it.each(ROLES)(
    "%s со входа на / попадает на стартовую страницу роли и видит её первым пунктом меню (OPR-31)",
    async (role) => {
      const api = stubWorkspace(me(role));
      const { router } = renderRoute("/");

      await waitFor(() => expect(router.state.location.pathname).toBe(HOME[role]));
      expect(HOME[role]).toBe(roleHome(role));
      await screen.findAllByText(`${role}@${role}.local`);
      const first = menu()[0]!;
      expect(first.getAttribute("href")).toBe(HOME[role]);
      expect(activeHrefs()).toEqual([HOME[role]]);
      await expectStartRequestsOnly(api, role);
    },
  );

  it("производитель на /catalog/ уходит на /manufacturer/overview: завершающий / не обходит шлюз роли", async () => {
    const api = stubWorkspace(me("manufacturer"));
    const { router } = renderRoute("/catalog/?q=steel");

    await waitFor(() => expect(router.state.location.pathname).toBe("/manufacturer/overview"));
    expect(await screen.findByRole("heading", { level: 1, name: kk.manufacturerPortal.overview })).toBeTruthy();
    await expectStartRequestsOnly(api, "manufacturer");
  });

  it("SME после входа и с закрытой страницы попадает на /imbc/overview", async () => {
    for (const entry of ["/", "/dashboard/", "/profile?tab=main"]) {
      stubWorkspace(me("expert"));
      const { router } = renderRoute(entry, { locale: "ru" });
      await waitFor(() => expect(router.state.location.pathname, entry).toBe("/imbc/overview"), {timeout:4_000});
      expect(await screen.findByRole("heading", { level: 1, name: ru.smeTasks.lead.overview })).toBeTruthy();
      expect(document.title).toBe(`${ru.smeTasks.lead.overview} · ${ru.common.appName}`);
      cleanup();
    }
  });

  it("администратор с закрытой страницы (например /reviews) попадает на /admin/overview", async () => {
    // Delta v1.4: /companies is open to the administrator; /catalog leads to /admin/catalog (tested in contracts).
    for (const entry of ["/dashboard/", "/reviews", "/profile?tab=main"]) {
      const api = stubWorkspace(me("administrator"));
      const { router } = renderRoute(entry, { locale: "ru" });
      await waitFor(() => expect(router.state.location.pathname, entry).toBe("/admin/overview"));
      expect(await screen.findByRole("heading", { level: 1, name: ru.adminPortal.overview })).toBeTruthy();
      expect(document.title).toBe(`${ru.adminPortal.overview} · ${ru.common.appName}`);
      await expectStartRequestsOnly(api, "administrator", entry, "ru");
      cleanup();
    }
  });

  it("SME на /admin/accounts уходит на свою стартовую /imbc/overview", async () => {
    const api = stubWorkspace(me("expert"));
    const { router } = renderRoute("/admin/accounts");

    await waitFor(() => expect(router.state.location.pathname).toBe("/imbc/overview"));
    expect(await screen.findByRole("heading", { name: kk.smeTasks.lead.overview })).toBeTruthy();
    await expectStartRequestsOnly(api, "expert");
    expect(menuHrefs()).not.toContain("/admin/accounts");
    expect(screen.queryByRole("link", { name: kk.portal.shell.users })).toBeNull();
  });

  it("manufacturer can open account settings and reach the same company profile as the navigation",async()=>{
    stubWorkspace(me("manufacturer"));
    const {router,user}=renderRoute("/manufacturer/overview",{locale:"en"});
    await screen.findByRole("heading",{level:1,name:en.manufacturerPortal.overview});
    const account=await openAccountMenu(user);
    await user.click(within(account).getByRole("button",{name:en.portal.shell.settings}));
    await screen.findByRole("dialog",{name:en.portal.shell.myProfile});await user.keyboard("{Escape}");
    await user.click(within(await openAccountMenu(user)).getByRole("button",{name:en.portal.shell.myProfile}));
    await waitFor(()=>expect(router.state.location.pathname).toBe("/profile"));
  });
  it("меню администратора: шесть разделов, «Локализация» — во вкладке (замечание IMBC 03.12.2026); на /admin/accounts активен только «Пользователи»", async () => {
    stubWorkspace(me("administrator"));
    const { router, user } = renderRoute("/admin/accounts", { locale: "en" });

    await screen.findByRole("heading", { level: 1, name: en.adminUsers.title });
    expect(menu().map((link) => link.textContent)).toEqual([en.portal.shell.overview,en.portal.shell.users,en.portal.shell.catalog,en.portal.shell.content,en.portal.shell.systemApi,en.portal.shell.auditLog]);
    expect(menuHrefs()).toEqual(["/admin/overview","/admin/accounts","/admin/catalog","/admin/content/forecast","/admin/system","/admin/audit"]);
    expect(activeHrefs()).toEqual(["/admin/accounts"]);

    // «Мой профиль» (аккаунт) по-прежнему открыт администратору — из меню аккаунта; пунктов роли на нём не подсвечено.
    const account = await openAccountMenu(user);
    await user.click(within(account).getByRole("button", { name: en.portal.shell.myProfile }));
    const profile = await screen.findByRole("dialog", { name: en.portal.shell.myProfile });
    await user.click(within(profile).getByRole("link", { name: en.account.security }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/account"));
    expect(await screen.findByRole("heading", { name: en.account.title })).toBeTruthy();
    expect(activeHrefs()).toEqual([]);
  });

  it("справочники — у администратора и директора (reference.read): пункт меню у администратора, директору — по адресу; остальным страница закрыта шлюзом (ADM-08, GEN-08)", async () => {
    for (const role of ROLES) {
      stubWorkspace(me(role));
      const { router } = renderRoute("/references", { locale: "ru" });
      const allowed = can(role, "reference.read") !== null;
      expect(allowed, role).toBe(role === "administrator" || role === "director");

      if (allowed) {
        expect(await screen.findByRole("heading", { level: 1, name: ru.references.title }), role).toBeTruthy();
        expect(router.state.location.pathname, role).toBe("/references");
        if (role === "administrator") {
          // У администратора справочники — пункт «Система и API»; на странице подсвечен только он.
          const link = screen.getByRole("link", { name: ru.portal.shell.systemApi });
          expect(link.getAttribute("href"), role).toBe("/admin/system");
          expect(activeHrefs(), role).toEqual(["/admin/system"]);
        } else {
          // У директора пункта в меню прототипа нет: страница открыта по адресу, подсвеченных пунктов нет.
          expect(menuHrefs(), role).not.toContain("/references");
          expect(activeHrefs(), role).toEqual([]);
        }
      } else {
        await waitFor(() => expect(router.state.location.pathname, role).toBe(HOME[role]));
        await screen.findAllByText(`${role}@${role}.local`);
        expect(menuHrefs(), role).not.toContain("/references");
      }
      cleanup();
    }
  });

  it("директор на /reviews уходит на /dashboard", async () => {
    const api = stubWorkspace(me("director"));
    const { router } = renderRoute("/reviews?status=submitted");

    await waitFor(() => expect(router.state.location.pathname).toBe("/dashboard"));
    expect(await screen.findByRole("heading", { name: kk.portal.overview.title })).toBeTruthy();
    await expectStartRequestsOnly(api, "director");
    expect(menuHrefs()).not.toContain("/reviews");
  });

  it("меню SME: задачи, производители, локализация, прогноз и STR, запросы", async () => {
    stubWorkspace(me("expert"));
    const { router, user } = renderRoute("/reviews", { locale: "en" });

    await screen.findByRole("heading", { level: 1, name: en.smeTasks.queue });
    expect(menu().map((link) => link.textContent)).toEqual([en.portal.shell.overview,en.portal.shell.tasks, en.portal.shell.manufacturers, en.portal.shell.diligence, en.portal.shell.localizationShort, en.portal.shell.agarCdp, en.portal.shell.forecastAndStr, en.portal.shell.requests]);
    expect(menuHrefs()).toEqual(["/imbc/overview", "/reviews", "/catalog", "/imbc/due-diligence", "/lps", "/imbc/agar-cdp", "/imbc/forecast", "/imbc/requests"]);
    expect(activeHrefs()).toEqual(["/reviews"]);

    await user.click(screen.getByRole("link", { name: en.portal.shell.manufacturers }));
    expect(router.state.location.pathname).toBe("/catalog");
    expect(await screen.findByRole("heading", { name: en.portal.catalogue.title })).toBeTruthy();
    expect(activeHrefs()).toEqual(["/catalog"]);
  });

  it("эксперт на /dashboard/ уходит на /imbc/overview; /catalog/ ему открыт", async () => {
    stubWorkspace(me("expert"));
    let { router } = renderRoute("/dashboard/");
    await waitFor(() => expect(router.state.location.pathname).toBe("/imbc/overview"));
    expect(await screen.findByRole("heading", { name: kk.smeTasks.lead.overview })).toBeTruthy();
    cleanup();

    stubWorkspace(me("expert"));
    ({ router } = renderRoute("/catalog/"));
    expect(await screen.findByRole("heading", { name: kk.portal.catalogue.title })).toBeTruthy();
    expect(router.state.location.pathname).toBe("/catalog/");
  });

  it("вложенный путь каталога закрыт для роли без каталога: производитель — на стартовую", async () => {
    for (const role of ["manufacturer"] as const) {
      const api = stubWorkspace(me(role));
      const { router } = renderRoute("/catalog/123", { routes: withCompanyPage() });

      await waitFor(() => expect(router.state.location.pathname).toBe(HOME[role]));
      await screen.findAllByText(`${role}@${role}.local`);
      expect(screen.queryByRole("heading", { name: "company" })).toBeNull();
      await expectStartRequestsOnly(api, role);
      cleanup();
    }
  });

  it("производитель на /companies/x уходит в обзор производителя (администратору страница открыта, delta v1.4)", async () => {
    for (const role of ["manufacturer"] as const) {
      const api = stubWorkspace(me(role));
      const { router } = renderRoute("/companies/00000000-0000-4000-8000-000000000010?x=1");

      await waitFor(() =>
        expect(router.state.location.pathname).toBe(role === "manufacturer" ? "/manufacturer/overview" : "/admin/overview"),
      );
      await screen.findAllByText(`${role}@${role}.local`);
      await expectStartRequestsOnly(api, role);
      cleanup();
    }
  });

  it("оператор открывает вложенный путь каталога: адрес сохраняется", async () => {
    const api = stubWorkspace(me("operator"));
    const { router } = renderRoute("/catalog/123?tab=docs", { routes: withCompanyPage() });

    expect(await screen.findByRole("heading", { name: "company" })).toBeTruthy();
    expect(router.state.location.pathname).toBe("/catalog/123");
    expect(router.state.location.search).toBe("?tab=docs");
    expect(apiCalls(api).sort()).toEqual(["/api/v1/catalog/123","/api/v1/inquiries/badge", BELL_READ].sort());
  });

  it("закодированный путь /%63atalog не открывает каталог производителю", async () => {
    const api = stubWorkspace(me("manufacturer"));
    const { router } = renderRoute("/%63atalog");

    await waitFor(() => expect(router.state.location.pathname).toBe("/manufacturer/overview"));
    expect(await screen.findByRole("heading", { level: 1, name: kk.manufacturerPortal.overview })).toBeTruthy();
    await expectStartRequestsOnly(api, "manufacturer");
  });

  it("маршруты чувствительны к регистру: /CATALOG — «не найдено», без оболочки и без поиска", async () => {
    for (const role of ["manufacturer", "operator"] as const) {
      const api = stubWorkspace(me(role));
      const { router } = renderRoute("/CATALOG");

      expect(await screen.findByRole("heading", { name: kk.notFound.title })).toBeTruthy();
      expect(router.state.location.pathname).toBe("/CATALOG");
      expect(document.getElementById("portal-header")).toBeNull();
      expect(apiCalls(api)).toEqual([]);
      cleanup();
    }
  });

  it("сбой связи при проверке сеанса — сообщение и повтор, заголовок вкладки — страницы", async () => {
    let attempts = 0;
    stubApi({
      "GET /api/auth/me": () => {
        attempts += 1;
        // Так отвечает dev-прокси Vite, когда API не запущен: 502 с пустым text/plain.
        return attempts === 1
          ? new Response("", { status: 502, headers: { "content-type": "text/plain" } })
          : Response.json(me("operator"));
      },
      "GET /api/v1/catalog/search": { body: EMPTY_PAGE },
      "GET /api/v1/dashboard": { body: DASHBOARD },
    });
    const { user } = renderRoute("/catalog", { locale: "ru" });

    expect(await screen.findByText(ru.auth.connectionError)).toBeTruthy();
    expect(document.title).toBe(`${ru.portal.catalogue.title} · ${ru.common.appName}`);
    // Страница ещё не смонтирована: заголовок один — от оболочки.
    expect(document.querySelectorAll("title")).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: ru.auth.retry }));

    expect(await screen.findByRole("heading", { name: ru.portal.catalogue.title })).toBeTruthy();
    expect(document.title).toBe(`${ru.portal.catalogue.title} · ${ru.common.appName}`);
    expect(document.querySelectorAll("title")).toHaveLength(1);
  });

  it("пока проверяется сеанс — индикатор и ровно один заголовок вкладки, заголовок страницы", async () => {
    stubApi({ "GET /api/auth/me": () => new Promise<Response>(() => {}) as unknown as Response });
    renderRoute("/dashboard", { locale: "ru" });

    // Тот же индикатор показывает и HydrateFallback, пока грузятся чанки, — с названием платформы;
    // заголовок страницы ставит оболочка, когда её чанк загрузился, а сеанс ещё проверяется.
    await waitFor(() => expect(document.title).toBe(`${ru.dashboard.title} · ${ru.common.appName}`));
    expect(screen.getByText(ru.auth.checkingSession)).toBeTruthy();
    expect(document.querySelectorAll("title")).toHaveLength(1);
    expect(screen.queryByRole("heading", { name: ru.dashboard.title })).toBeNull();
  });

  it("меню по матрице прав; стартовая страница каждой роли — первый пункт (GEN-10, OPR-31)", async () => {
    // Ожидаемые пункты — состав прототипа (js/rbac.js) с маршрутами приложения; сверяются и с PolicyMatrix
    // по условиям старой оболочки для тех же маршрутов, чтобы тест не разошёлся с ней.
    const expected: [Me["user"]["role"], string[]][] = [
      ["operator", ["/dashboard", "/catalog", "/lps/operator", "/operator/requests", "/catalog/subscriptions", "/news"]],
      ["observer", ["/dashboard", "/catalog", "/lps"]],
      ["director", ["/dashboard", "/catalog", "/lps", "/imbc/agar-cdp", "/admin/audit"]],
      ["expert", ["/imbc/overview", "/reviews", "/catalog", "/imbc/due-diligence", "/lps", "/imbc/agar-cdp", "/imbc/forecast", "/imbc/requests"]],
      ["manufacturer", ["/manufacturer/overview", "/profile", "/manufacturer/requests"]],
      ["administrator", ["/admin/overview","/admin/accounts","/admin/catalog", "/admin/content/forecast", "/admin/system", "/admin/audit"]],
    ];
    expect(expected.map(([role]) => role).sort()).toEqual([...ROLES].sort());
    const PROTOTYPE: Record<Me["user"]["role"], string[]> = {
      operator: ["overview", "manufacturers", "localization", "requests", "subscriptions", "news"],
      observer: ["overview", "manufacturers", "localization"],
      // IMBC-23/24 (SME comment 03.12.2026): «AGAR/CDP» after «Localization», beyond the prototype menu (delta v1.4).
      director: ["overview", "manufacturers", "localization", "agar", "audit"],
      expert: ["overview","tasks", "manufacturers","diligence", "localization", "agar", "forecast", "requests"],
      manufacturer: ["overview", "profile", "requests"],
      administrator: ["overview","users","catalog", "content", "system", "audit"],
    };
    for (const [role, hrefs] of expected) {
      const organizationType = me(role).user.organizationType;
      const route: Record<string, string | false | null> = {
        diligence:role==="expert"&&can(role,"imbc_records.edit")&&"/imbc/due-diligence",
        overview: role==="administrator"?can(role,"accounts.manage")&&"/admin/overview":role==="expert"?can(role,"review.take")&&"/imbc/overview":role==="manufacturer"? can(role,"profile.read") && "/manufacturer/overview":can(role, "dashboard.read") && "/dashboard",
        tasks: can(role, "review.take") && "/reviews",
        manufacturers: can(role, "catalog.search") && "/catalog",
        localization: role === "observer" ? can(role, "lps.read_open_projects", "g_lps") && "/lps" : can(role, "lps.read") && (role === "operator" ? "/lps/operator" : "/lps"),
        requests:
          role === "operator" ? can(role, "imbc_request.read", "d_operator") && "/operator/requests"
          : role === "manufacturer" ? can(role, "operator_request.read", "b_manufacturer") && "/manufacturer/requests"
          : can(role, "imbc_request.read", "c_imbc") && "/imbc/requests",
        news: role === "operator" && organizationType === "operator" && can(role, "news.read", "a_register") && "/news",
        subscriptions: role === "operator" && organizationType === "operator" && can(role, "subscriptions.manage", "d_operator") && "/catalog/subscriptions",
        profile: can(role, "profile.edit") && "/profile",
        forecast:
          role === "manufacturer" ? organizationType === "manufacturer" && can(role, "forecast.read", "f_forecast") && "/manufacturer/forecast"
          : organizationType === "imbc" && can(role, "forecast.read", "f_forecast") && "/imbc/forecast",
        standards: role === "manufacturer" && can(role, "forecast.read", "f_forecast") && "/technical-requirements",
        catalog: role==="administrator" && can(role,"accounts.manage") && "/admin/catalog",
        users: can(role, "accounts.manage") && "/admin/accounts",
        content: role === "administrator" && organizationType === "imbc" && can(role, "forecast.manage", "f_forecast") && "/admin/content/forecast",
        system: can(role, "pull_api.manage") && "/admin/system",
        audit: organizationType === "imbc" && can(role, "audit.read", "e_administration") && "/admin/audit",
        agar: organizationType === "imbc" && can(role, "imbc_records.read", "c_imbc") && "/imbc/agar-cdp",
      };
      const fromPolicy = PROTOTYPE[role].map((id) => route[id]).filter(Boolean);
      expect(fromPolicy, role).toEqual(hrefs);

      stubWorkspace(me(role));
      renderRoute(HOME[role]);
      await screen.findAllByText(`${role}@${role}.local`);
      expect(menuHrefs()[0], role).toBe(HOME[role]);
      expect(menuHrefs(), role).toEqual(hrefs);
      const requirementsLink = screen.queryByRole("link", { name: kk.portal.shell.standards });
      expect(requirementsLink?.getAttribute("href") ?? null, role).toBe(
        hrefs.includes("/technical-requirements") ? "/technical-requirements" : null,
      );
      cleanup();
    }
  });

  it("открывает и скрывает разделы после подтверждения публикации своего профиля", async () => {
    const actor = me("manufacturer");
    let published = false;
    const api = stubApi({
      "GET /api/auth/me": () => Response.json({ ...actor, manufacturerProfilePublished: published }),
    });
    const { queryClient } = renderRoute("/account", { locale: "ru" });
    await screen.findByRole("heading", { name: ru.account.title });
    expect(menuHrefs()).toEqual(["/manufacturer/overview","/profile", "/manufacturer/requests"]);
    published = true;
    await act(async () => { await queryClient.invalidateQueries({ queryKey: ["auth", "me"] }); });
    await waitFor(() => expect(menuHrefs()).toEqual(["/manufacturer/overview","/profile", "/manufacturer/development", "/manufacturer/forecast", "/technical-requirements", "/manufacturer/requests"]));
    published = false;
    await act(async () => { await queryClient.invalidateQueries({ queryKey: ["auth", "me"] }); });
    await waitFor(() => expect(menuHrefs()).toEqual(["/manufacturer/overview","/profile", "/manufacturer/requests"]));
    expect(apiCalls(api).sort()).toEqual(["/api/v1/inquiries/badge",bellRead("ru")].sort());
  });

  it("шапка оболочки по-русски: кнопки меню, языка, аккаунта и бренда переведены, знак декоративный (LANG-02)", async () => {
    stubWorkspace(me("observer"));
    renderRoute("/catalog", { locale: "ru" });

    expect(await screen.findByRole("button", { name: ru.portal.shell.navigation })).toBeTruthy();
    expect(screen.getByRole("button", { name: ru.portal.shell.language })).toBeTruthy();
    expect(screen.getByRole("button", { name: ru.portal.shell.account })).toBeTruthy();
    expect(screen.getByRole("navigation", { name: ru.portal.shell.sections.replace("{role}", ru.portal.roles.observer) })).toBeTruthy();
    // Название читается один раз — из подписи ссылки бренда; знак рядом без alt.
    const brand = screen.getByRole("link", { name: ru.portal.shell.home });
    expect(brand.getAttribute("href")).toBe("/dashboard");
    // Знак IMBC — встроенный svg (NFR-15), скрытый от программ чтения: имя ссылки — «На главную».
    expect(brand.querySelector("svg.shell-brand-mark")?.getAttribute("aria-hidden")).toBe("true");
    expect(brand.querySelector("img")).toBeNull();
    expect(screen.queryByRole("img", { name: ru.common.logoAlt })).toBeNull();
  });

  it("рабочая область сужается до окна: широкая таблица каталога прокручивается внутри, а не растягивает страницу", async () => {
    stubWorkspace(me("observer"));
    renderRoute("/catalog", { locale: "kk" });

    await screen.findByRole("heading", { name: kk.portal.catalogue.title });
    // jsdom не считает раскладку: проверяется класс, который снимает min-width: auto у flex-элемента.
    // .shell-content прототипа задаёт min-width: 0.
    expect(document.querySelector("main#main-content")?.classList.contains("shell-content")).toBe(true);
  });

  it("на телефоне меню — лист с переведённым заголовком и пунктами роли (NFR-14)", async () => {
    stubWorkspace(me("observer"));
    const { user } = renderRoute("/catalog", { locale: "ru" });

    await user.click(await screen.findByRole("button", { name: ru.portal.shell.navigation }));
    const panel = await screen.findByRole("dialog", { name: ru.portal.shell.navigation });
    expect(panel.id).toBe("mobile-nav-sheet");
    expect(within(panel).getByText(ru.portal.roles.observer)).toBeTruthy();
    expect(within(panel).getByRole("link", { name: ru.portal.shell.manufacturers }).getAttribute("href")).toBe("/catalog");
    expect(within(panel).getByRole("button", { name: ru.portal.shell.close })).toBeTruthy();
    expect(screen.queryByText("Sidebar")).toBeNull();
    // «Новости» наблюдателя — только в меню аккаунта, как в прототипе (index.html #mobile-nav-sheet).
    expect(within(panel).queryByRole("link", { name: ru.portalNews.title })).toBeNull();
  });

  it("меню аккаунта: организация в сводке, «Справка» ведёт на /help и подсвечивает «?» (renderShell, syncActiveNavigation)", async () => {
    stubWorkspace({ ...me("operator"), organizationName: "ТОО Синтетика" });
    const { router, user } = renderRoute("/dashboard", { locale: "ru" });

    await screen.findByRole("heading", { name: ru.portal.overview.title });
    const account = await openAccountMenu(user);
    expect(within(account).getByText("ТОО Синтетика")).toBeTruthy();
    await user.click(within(account).getByRole("button", { name: ru.portal.shell.help }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/help"));
    expect(document.getElementById("shell-help-btn")?.getAttribute("aria-current")).toBe("page");
  });

  it("меню наблюдателя: производители и обзор, аккаунт — в меню аккаунта; без профиля компании", async () => {
    stubWorkspace(me("observer"));
    const { router, user } = renderRoute("/catalog", { locale: "en" });

    const catalog = await screen.findByRole("link", { name: en.portal.shell.manufacturers });
    expect(catalog.getAttribute("href")).toBe("/catalog");
    expect(activeHrefs()).toEqual(["/catalog"]);
    expect(screen.getByRole("link", { name: en.portal.shell.overview }).getAttribute("href")).toBe("/dashboard");
    const account = await openAccountMenu(user);
    expect(within(account).getByRole("button", { name: en.portal.shell.myProfile })).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("link", { name: en.portal.shell.companyProfile })).toBeNull();
    expect(document.querySelector('a[href="/profile"]')).toBeNull();

    await user.click(screen.getByRole("link", { name: en.portal.shell.overview }));
    expect(router.state.location.pathname).toBe("/dashboard");
    expect(await screen.findByRole("heading", { name: en.portal.overview.title })).toBeTruthy();
    expect(document.title).toBe(`${en.portal.overview.title} · ${en.common.appName}`);
    expect(activeHrefs()).toEqual(["/dashboard"]);
  });

  it("обзор: сбой запроса — сообщение и повтор; переходы сохраняют выбор (OPR-08, OPR-35)", async () => {
    let fail = true;
    const fixture = { ...OVERVIEW, total: 7, siteSurveyed: 7, byRegion: [{ region: "KZ-ATY", count: 7 }] };
    stubApi({
      "GET /api/v1/dictionaries/region/choices": { body: { items: [{ code: "KZ-ATY", name: "Atyrau Region" }], page: 1, pageSize: 100, total: 1 } },
      "GET /api/auth/me": { body: me("operator") },
      "GET /api/v1/dashboard/overview": () =>
        fail
          ? Response.json({ status: 503, code: "unavailable", title: "unavailable" }, { status: 503 })
          : Response.json(fixture),
    });
    const { user } = renderRoute("/dashboard", { locale: "en" });

    expect(await screen.findByText(en.common.error)).toBeTruthy();
    fail = false;
    await user.click(screen.getByRole("button", { name: en.common.retry }));

    const surveyed = await screen.findByRole("link", { name: en.portal.overview.showAudited });
    expect(surveyed.getAttribute("href")).toBe("/catalog?updateStatus=active%2Coutdated&surveyed=true");
    const map = screen.getByRole("group", { name: en.portal.overview.map });
    await user.click(within(map).getByRole("button", { name: "Atyrau Region: 7" }));
    expect((await screen.findByRole("link", { name: "Show selection (7)" })).getAttribute("href")).toBe("/catalog?region=KZ-ATY&updateStatus=active%2Coutdated");
    expect(screen.queryByText(en.common.error)).toBeNull();
  });

  it("аккаунт: сброс пароля — обычная ссылка в BFF с языком", async () => {
    stubWorkspace({ ...me("operator"), user: { ...me("operator").user, fullName: "Иван Петров" } });
    renderRoute("/account", { locale: "ru" });

    expect(await screen.findByRole("heading", { name: ru.account.title })).toBeTruthy();
    expect(document.title).toBe(`${ru.account.title} · ${ru.common.appName}`);
    const page = within(screen.getByRole("main"));
    expect(page.getByText(ru.roles.operator)).toBeTruthy();
    expect(page.getByText("Иван Петров")).toBeTruthy();
    const reset = page.getByRole("link", { name: ru.account.resetPassword });
    expect(reset.getAttribute("href")).toBe("/api/auth/password-reset?returnTo=%2Faccount&locale=ru");
    // Ссылка-кнопка outline с рамкой: прозрачной рамки в строке классов нет.
    expect(reset.className.split(/\s+/)).not.toContain("border-transparent");
    expect(reset.className.split(/\s+/)).toContain("border-border");
    expect(page.getByRole("button", { name: ru.auth.signOut })).toBeTruthy();
  });

  it("выход: POST /api/auth/logout и уход на redirectTo через leaveApp", async () => {
    const api = stubApi({
      "GET /api/auth/me": { body: me("observer") },
      "GET /api/v1/catalog/search": { body: EMPTY_PAGE },
      "GET /api/v1/dashboard": { body: DASHBOARD },
      "POST /api/auth/logout": { body: { redirectTo: "/kc/realms/imbc/protocol/openid-connect/logout?x=1" } },
    });
    const { user } = renderRoute("/catalog");

    await screen.findByRole("heading", { name: kk.portal.catalogue.title });
    const account = await openAccountMenu(user);
    await user.click(within(account).getByRole("button", { name: kk.nav.signOutAs.replace("{email}", "observer@observer.local") }));

    await waitFor(() => expect(leaveApp).toHaveBeenCalledWith("/kc/realms/imbc/protocol/openid-connect/logout?x=1"));
    expect(api.mock.calls.some(([url, init]) => String(url) === "/api/auth/logout" && init?.method === "POST")).toBe(
      true,
    );
  });

  it("сбой выхода — сообщение в меню аккаунта", async () => {
    stubApi({
      "GET /api/auth/me": { body: me("observer") },
      "GET /api/v1/catalog/search": { body: EMPTY_PAGE },
      "GET /api/v1/dashboard": { body: DASHBOARD },
      "POST /api/auth/logout": problem(503, "unavailable"),
    });
    const { user } = renderRoute("/catalog");

    await screen.findByRole("heading", { name: kk.portal.catalogue.title });
    const account = await openAccountMenu(user);
    await user.click(within(account).getByRole("button", { name: kk.nav.signOutAs.replace("{email}", "observer@observer.local") }));

    const alert = await within(account).findByRole("alert");
    expect(within(alert).getByText(kk.auth.logoutError)).toBeTruthy();
    expect(leaveApp).not.toHaveBeenCalled();
  });

  it("кнопка выхода в меню аккаунта называет действие и содержит видимые подпись и адрес из сводки (WCAG 2.5.3)", async () => {
    for (const [locale, messages] of [
      ["kk", kk],
      ["ru", ru],
      ["en", en],
    ] as const) {
      stubWorkspace(me("observer"));
      const { user } = renderRoute("/catalog", { locale });

      await screen.findByRole("heading", { name: messages.portal.catalogue.title });
      const account = await openAccountMenu(user);
      const visible = within(account).getByText("observer@observer.local");
      expect(visible.getAttribute("translate")).toBe("no");
      const name = messages.nav.signOutAs.replace("{email}", "observer@observer.local");
      const button = within(account).getByRole("button", { name });
      expect(button.textContent).toBe(messages.portal.shell.logout);
      expect(name).toContain(button.textContent);
      expect(name).toContain(visible.textContent);
      cleanup();
    }
  });
});
