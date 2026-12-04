// Оболочка портала по утверждённому дизайну: шапка, меню роли, язык, аккаунт и мобильный лист.
import type { Dashboard, Role } from "@imbc/contracts";
import type { ReactNode } from "react";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { leaveApp } from "@/lib/leave-app";
import { type Me, useLogout } from "@/lib/session";
import * as nav from "@/portal/shell/portal-nav";
import { PortalShell } from "@/portal/shell/portal-shell";
import type { PortalNavCounts } from "@/portal/shell/role-nav";

import en from "../messages/en.json";
import kk from "../messages/kk.json";
import ru from "../messages/ru.json";
import { stubApi } from "./support/api";
import { renderRoute } from "./support/render";

vi.mock("@/lib/leave-app", () => ({ leaveApp: vi.fn(), reloadApp: vi.fn() }));
vi.mock("@/portal/shell/portal-nav", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/portal/shell/portal-nav")>();
  return { ...actual, portalNav: vi.fn(actual.portalNav) };
});
const actualNav = await vi.importActual<typeof import("@/portal/shell/portal-nav")>("@/portal/shell/portal-nav");

// В jsdom у <dialog> нет showModal и close: открытие — атрибут open, закрытие — событие close, как в браузере.
const dialogProto = HTMLDialogElement.prototype;
const original = { showModal: dialogProto.showModal, close: dialogProto.close };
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
  dialogProto.showModal = original.showModal;
  dialogProto.close = original.close;
});

afterEach(() => {
  vi.clearAllMocks();
  vi.mocked(nav.portalNav).mockImplementation(actualNav.portalNav);
});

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

function me(role: Role, fullName: string | null = null): Me {
  return {
    user: {
      id: "00000000-0000-4000-8000-000000000001",
      email: `${role}@${role}.local`,
      fullName,
      role,
      organizationId: "00000000-0000-4000-8000-000000000002",
      organizationType: role === "manufacturer" || role === "operator" || role === "observer" ? role : "imbc",
      locale: "ru",
    },
    gates: { mfa: true, responsibility: true },
    homePath: "/dashboard",
    otpDelivery: "email",
  };
}

function stub(user: Me, extra: Parameters<typeof stubApi>[0] = {}) {
  return stubApi({
    "GET /api/auth/me": { body: user },
    "GET /api/v1/dashboard": { body: DASHBOARD },
    "GET /api/v1/sme/tasks": {body:{items:[],total:0,offset:0,limit:20,tabs:{all:0,free:0,mine:0,done:0},owners:[]}},
    "GET /api/v1/dashboard/overview": { body: { ...DASHBOARD, production: { products: 0, groups: [], types: [] } } },
    "GET /api/v1/catalog/search": { body: { items: [], total: 0, page: 1, pageSize: 25 } },
    ...extra,
  });
}

const byId = (id: string) => document.getElementById(id)!;
const desktopLinks = () => Array.from(byId("desktop-role-nav").querySelectorAll("a"));

/** Оболочка без AppShell: счётчики передаёт тот, кто их знает (модули задач и запросов — в своих фазах). */
function ShellWith({ user, counts, children }: { user: Me; counts?: PortalNavCounts; children: ReactNode }) {
  const logout = useLogout();
  const items = actualNav.portalNav(user.user.role, { profilePublished: true, organizationType: user.user.organizationType });
  return (
    <PortalShell me={user} logout={logout} items={items} counts={counts}>
      {children}
    </PortalShell>
  );
}
function renderShell(role: Role, counts?: PortalNavCounts) {
  return renderRoute("/start", {
    locale: "ru",
    routes: [{ path: "*", element: <ShellWith user={me(role)} counts={counts}><h1>start</h1></ShellWith> }],
  });
}
const item = (navId: string, view: string) => byId(navId).querySelector<HTMLAnchorElement>(`a[data-view="${view}"]`)!;

describe("оболочка портала", () => {
  it("оператор: шапка, бренд, роль, пять пунктов меню и область содержимого", async () => {
    stub(me("operator", "Олег Ахметов"));
    renderRoute("/dashboard", { locale: "ru" });

    expect(await screen.findByRole("heading", { level: 1, name: ru.portal.overview.title })).toBeTruthy();
    const header = byId("portal-header");
    expect(header.tagName).toBe("HEADER");
    expect(header.querySelector(".shell-topbar")).toBeTruthy();
    expect(header.querySelector(".shell-brand .brand-wordmark")?.textContent).toBe("IMBC");
    // Знак рядом с названием декоративный: название читается один раз.
    // Знак IMBC (NFR-15) — встроенный svg с fill="currentColor", скрыт от программ чтения.
    const mark = header.querySelector("svg.shell-brand-mark")!;
    expect(mark.getAttribute("aria-hidden")).toBe("true");
    expect(mark.querySelector("path")?.getAttribute("fill")).toBe("currentColor");
    expect(byId("current-role-badge").textContent).toBe(ru.portal.roles.operator);
    // Контейнер тостов — последний блок оболочки, как в index.html прототипа.
    const toasts = byId("sonner-toast");
    expect(toasts.className).toBe("toast-stack");
    expect(toasts.getAttribute("aria-live")).toBe("polite");
    expect(toasts.parentElement?.lastElementChild).toBe(toasts);

    const desktop = byId("desktop-role-nav");
    expect(desktop.tagName).toBe("NAV");
    expect(desktop.classList.contains("shell-nav-inner")).toBe(true);
    expect(desktop.getAttribute("aria-label")).toBe(
      ru.portal.shell.sections.replace("{role}", ru.portal.roles.operator),
    );
    expect(desktopLinks().map((a) => [a.dataset.view, a.getAttribute("href"), a.textContent])).toEqual([
      ["overview", "/dashboard", ru.portal.shell.overview],
      ["manufacturers", "/catalog", ru.portal.shell.manufacturers],
      ["localization", "/lps/operator", ru.portal.shell.localization],
      ["requests", "/operator/requests", ru.portal.shell.requests],
      ["subscriptions", "/catalog/subscriptions", ru.portal.shell.subscriptions],
      ["news", "/news", ru.portal.shell.news],
    ]);
    for (const a of desktopLinks()) {
      expect(a.className).toMatch(/^top-nav-tab nav-item( active)?$/);
      expect(a.querySelector("i.ph")?.getAttribute("aria-hidden")).toBe("true");
    }

    const main = screen.getByRole("main");
    expect(main.id).toBe("main-content");
    expect(main.classList.contains("shell-content")).toBe(true);
    expect(main.getAttribute("tabindex")).toBe("-1");
    expect(within(main).getByRole("heading", { level: 1, name: ru.portal.overview.title })).toBeTruthy();
    // Инициалы имени на аватаре, имя — в названии кнопки.
    expect(byId("avatar-initials").textContent).toBe("ОА");
    expect(byId("shell-account-btn").getAttribute("aria-label")).toBe(`${ru.portal.shell.account} — Олег Ахметов`);
  });

  it("P2-10: аватар — инициалы ФИО без смешения письменностей; производитель без ФИО — инициалы компании, а не MFR", async () => {
    const cases: Array<[Me, string]> = [
      [me("administrator", "Администратор IMBC"), "А"],
      [me("operator", "Олег Ахметов"), "ОА"],
      [{ ...me("manufacturer"), organizationName: "ТОО «Тест Производитель Два»" }, "ТП"],
      [me("manufacturer"), "MFR"],
    ];
    for (const [user, expected] of cases) {
      renderRoute("/start", {
        locale: "ru",
        routes: [{ path: "*", element: <ShellWith user={user}><h1>start</h1></ShellWith> }],
      });
      expect(byId("avatar-initials").textContent).toBe(expected);
      cleanup();
    }
  });

  it("активный пункт — класс active и aria-current; на /companies/… активны производители", async () => {
    stub(me("operator"));
    const { router, user } = renderRoute("/dashboard", { locale: "ru" });
    await screen.findByRole("heading", { level: 1, name: ru.portal.overview.title });

    const active = () =>
      desktopLinks()
        .filter((a) => a.classList.contains("active"))
        .map((a) => a.dataset.view);
    const current = () =>
      desktopLinks()
        .filter((a) => a.getAttribute("aria-current") === "page")
        .map((a) => a.dataset.view);
    expect(active()).toEqual(["overview"]);
    expect(current()).toEqual(["overview"]);

    await user.click(screen.getByRole("link", { name: ru.portal.shell.subscriptions }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/catalog/subscriptions"));
    // Каталог не подсвечен на подписках, хотя адрес начинается с /catalog.
    await waitFor(() => expect(active()).toEqual(["subscriptions"]));
    expect(current()).toEqual(["subscriptions"]);

    await router.navigate("/companies/00000000-0000-4000-8000-000000000010");
    await waitFor(() => expect(active()).toEqual(["manufacturers"]));
    expect(current()).toEqual(["manufacturers"]);
  });

  it("меню языка: три языка, выбор меняет язык страницы", async () => {
    stub(me("operator"));
    const { user } = renderRoute("/dashboard", { locale: "ru" });
    await screen.findByRole("heading", { level: 1, name: ru.portal.overview.title });

    const trigger = byId("lang-trigger-btn");
    const menu = byId("lang-menu");
    expect(byId("current-lang-label").textContent).toBe("РУС");
    expect(trigger.getAttribute("aria-label")).toBe(ru.portal.shell.language);
    expect(menu.hidden).toBe(true);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    await user.click(trigger);
    expect(menu.hidden).toBe(false);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const options = Array.from(menu.querySelectorAll<HTMLButtonElement>("button.shell-menu-option.lang-opt"));
    expect(options.map((o) => [o.dataset.lang, o.lang, o.textContent, o.getAttribute("aria-pressed")])).toEqual([
      ["kk", "kk", "Қазақша", "false"],
      ["ru", "ru", "Русский", "true"],
      ["en", "en", "English", "false"],
    ]);
    // Фокус переходит в меню — на первый вариант, как `changeMenu` прототипа.
    expect(document.activeElement).toBe(options[0]);

    await user.click(options[2]!);
    expect(await screen.findByRole("heading", { level: 1, name: en.portal.overview.title })).toBeTruthy();
    expect(document.documentElement.lang).toBe("en");
    expect(byId("current-lang-label").textContent).toBe("ENG");
    expect(byId("lang-menu").hidden).toBe(true);
    expect(document.activeElement).toBe(byId("lang-trigger-btn"));
  });

  it("меню закрывается по Escape (фокус — на кнопку) и по щелчку вне его; открыто одно меню", async () => {
    stub(me("operator"));
    const { user } = renderRoute("/dashboard", { locale: "ru" });
    await screen.findByRole("heading", { level: 1, name: ru.portal.overview.title });

    await user.click(byId("shell-account-btn"));
    expect(byId("account-menu").hidden).toBe(false);
    await user.click(byId("lang-trigger-btn"));
    expect(byId("account-menu").hidden).toBe(true);
    expect(byId("lang-menu").hidden).toBe(false);

    await user.keyboard("{Escape}");
    expect(byId("lang-menu").hidden).toBe(true);
    expect(document.activeElement).toBe(byId("lang-trigger-btn"));

    await user.click(byId("shell-account-btn"));
    expect(byId("account-menu").hidden).toBe(false);
    await user.click(screen.getByRole("heading", { level: 1, name: ru.portal.overview.title }));
    expect(byId("account-menu").hidden).toBe(true);
    expect(byId("shell-account-btn").getAttribute("aria-expanded")).toBe("false");
  });

  it("меню аккаунта: имя, роль SME, адрес; «Мой профиль», «Обзор», «Справка», «Выйти»", async () => {
    stub(me("expert", "Айгерим Сапарова"), {
      "GET /api/v1/reviews/queue": { body: { items: [], total: 0, offset: 0, limit: 25 } },
      "GET /api/v1/reviews/queue/experts": { body: [] },
    });
    const { router, user } = renderRoute("/reviews", { locale: "ru" });
    await screen.findByRole("heading", { level: 1, name: ru.smeTasks.queue });

    await user.click(byId("shell-account-btn"));
    const menu = byId("account-menu");
    const summary = menu.querySelector(".shell-account-summary")!;
    expect(Array.from(summary.children).map((c) => [c.tagName, c.textContent])).toEqual([
      ["STRONG", "Айгерим Сапарова"],
      ["SPAN", ru.portal.shell.smeAccount],
      ["SPAN", "expert@expert.local"],
    ]);
    expect(summary.lastElementChild!.getAttribute("translate")).toBe("no");
    const options = Array.from(menu.querySelectorAll<HTMLButtonElement>("button.shell-menu-option"));
    expect(options.map((o) => [o.dataset.shellAction, o.textContent])).toEqual([
      ["profile", ru.portal.shell.myProfile],
      ["home", ru.portal.shell.overview],
      ["help", ru.portal.shell.help],
      ["logout", ru.portal.shell.logout],
    ]);
    expect(options.map((o) => o.querySelector("i")?.className)).toEqual([
      "ph ph-user-circle",
      "ph ph-squares-four",
      "ph ph-question",
      "ph ph-sign-out",
    ]);

    await user.click(options[0]!);
    // sme.js account: заголовок панели — ФИО, в теле роль и Email.
    const identity=await screen.findByRole("dialog",{name:"Айгерим Сапарова"});expect(within(identity).getByText("expert@expert.local")).toBeTruthy();
    expect(router.state.location.pathname).toBe("/reviews");
    await user.keyboard("{Escape}");await waitFor(()=>expect(screen.queryByRole("dialog",{name:"Айгерим Сапарова"})).toBeNull());
    expect(byId("account-menu").hidden).toBe(true);

    await user.click(byId("shell-account-btn"));
    await user.click(within(byId("account-menu")).getByRole("button", { name: ru.portal.shell.overview }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/imbc/overview"));
  });

  it("меню аккаунта администратора: вторая строка — «IMBC · Администратор»; у оператора её нет", async () => {
    stubApi({
      "GET /api/auth/me": { body: me("administrator") },
      "GET /api/v1/admin/accounts": { body: { organizations: [] } },
    });
    renderRoute("/admin/accounts", { locale: "ru" });
    await screen.findByRole("heading", { level: 1, name: ru.adminUsers.title });
    const summary = byId("account-menu").querySelector(".shell-account-summary")!;
    // Имени нет — вместо него название роли.
    expect(Array.from(summary.children).map((c) => c.textContent)).toEqual([
      ru.portal.roles.administrator,
      ru.portal.shell.adminAccount,
      "administrator@administrator.local",
    ]);
  });

  it("«Выйти» — POST /api/auth/logout и уход на redirectTo; сбой — сообщение в меню", async () => {
    let fail = true;
    const api = stub(me("observer"), {
      "POST /api/auth/logout": () =>
        fail
          ? Response.json({ status: 503, code: "unavailable", title: "unavailable" }, { status: 503 })
          : Response.json({ redirectTo: "/kc/logout?x=1" }),
    });
    const { user } = renderRoute("/catalog", { locale: "ru" });
    await screen.findByRole("heading", { level: 1, name: ru.portal.catalogue.title });

    await user.click(byId("shell-account-btn"));
    const menu = byId("account-menu");
    // Имя кнопки называет действие и адрес видимой строки меню (WCAG 2.5.3).
    const logout = within(menu).getByRole("button", {
      name: ru.nav.signOutAs.replace("{email}", "observer@observer.local"),
    });
    expect(logout.textContent).toBe(ru.portal.shell.logout);
    await user.click(logout);

    expect(within(menu).getByRole("alert").textContent).toBe(ru.auth.logoutError);
    expect(menu.hidden).toBe(false);
    expect(leaveApp).not.toHaveBeenCalled();

    fail = false;
    await user.click(logout);
    await waitFor(() => expect(leaveApp).toHaveBeenCalledWith("/kc/logout?x=1"));
    expect(api.mock.calls.filter(([url, init]) => String(url) === "/api/auth/logout" && init?.method === "POST")).toHaveLength(2);
  });

  it("мобильный лист: кнопка открывает dialog с теми же пунктами; переход закрывает лист", async () => {
    stub(me("director"));
    const { router, user } = renderRoute("/dashboard", { locale: "ru" });
    await screen.findByRole("heading", { level: 1, name: ru.portal.overview.title });

    const trigger = byId("mobile-nav-trigger");
    const sheet = byId("mobile-nav-sheet") as HTMLDialogElement;
    expect(sheet.tagName).toBe("DIALOG");
    expect(trigger.getAttribute("aria-label")).toBe(ru.portal.shell.navigation);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(sheet.hasAttribute("open")).toBe(false);

    await user.click(trigger);
    expect(sheet.hasAttribute("open")).toBe(true);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(byId("mobile-nav-title").textContent).toBe(ru.portal.shell.navigation);
    expect(byId("mobile-role-badge").textContent).toBe(ru.portal.roles.director);
    const mobile = Array.from(byId("mobile-role-nav").querySelectorAll("a"));
    expect(mobile.map((a) => [a.dataset.view, a.getAttribute("href"), a.className])).toEqual(
      desktopLinks().map((a) => [a.dataset.view, a.getAttribute("href"), a.className.replace("top-nav-tab nav-item", "mobile-nav-item")]),
    );
    expect(mobile.map((a) => a.dataset.view)).toEqual(["overview", "manufacturers", "localization", "agar-cdp", "audit"]);

    await user.click(mobile[1]!);
    await waitFor(() => expect(router.state.location.pathname).toBe("/catalog"));
    expect(sheet.hasAttribute("open")).toBe(false);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    // Закрыть — кнопкой в шапке листа.
    await user.click(trigger);
    await user.click(byId("mobile-nav-close"));
    expect(sheet.hasAttribute("open")).toBe(false);
  });

  it("мобильный лист: язык — в нижнем листе, выход — в настройках", async () => {
    stub(me("observer"), { "POST /api/auth/logout": { body: { redirectTo: "/kc/logout" } } });
    const { user } = renderRoute("/dashboard", { locale: "ru" });
    await screen.findByRole("heading", { level: 1, name: ru.portal.overview.title });

    await user.click(byId("mobile-nav-trigger"));
    const languageTrigger = byId("mobile-language-trigger");
    expect(byId("mobile-current-language").textContent).toBe("РУС");
    await user.click(languageTrigger);
    const drawer = byId("mobile-language-drawer");
    expect(drawer.hasAttribute("open")).toBe(true);
    expect(languageTrigger.getAttribute("aria-expanded")).toBe("true");
    const options = Array.from(byId("mobile-language-options").querySelectorAll<HTMLButtonElement>(".lang-opt"));
    expect(options.map((o) => o.dataset.lang)).toEqual(["kk", "ru", "en"]);
    await user.click(options[0]!);
    expect(await screen.findByRole("heading", { level: 1, name: kk.portal.overview.title })).toBeTruthy();
    expect(drawer.hasAttribute("open")).toBe(false);
    expect(languageTrigger.getAttribute("aria-expanded")).toBe("false");

    const settings = byId("mobile-nav-sheet").querySelector(".mobile-nav-settings")!;
    // Справка открывает реальные материалы роли; переключателя чужой роли или входа нет.
    expect(settings.querySelector("#mobile-role-switch, [data-shell-action='login']")).toBeNull();
    expect(settings.querySelector("#mobile-help-btn")?.getAttribute("href")).toBe("/help");
    await user.click(settings.querySelector<HTMLButtonElement>("[data-shell-action='logout']")!);
    await waitFor(() => expect(leaveApp).toHaveBeenCalledWith("/kc/logout"));
  });

  it("роль без доступных пунктов: оболочка рисуется, меню пустое, выход доступен", async () => {
    vi.mocked(nav.portalNav).mockImplementation(() => []);
    stub(me("observer"), { "POST /api/auth/logout": { body: { redirectTo: "/kc/logout" } } });
    const { user } = renderRoute("/dashboard", { locale: "ru" });
    await screen.findByRole("heading", { level: 1, name: ru.portal.overview.title });

    expect(byId("desktop-role-nav").children).toHaveLength(0);
    expect(byId("mobile-role-nav").children).toHaveLength(0);
    await user.click(byId("shell-account-btn"));
    await user.click(within(byId("account-menu")).getByRole("button", { name: /observer@observer\.local/ }));
    await waitFor(() => expect(leaveApp).toHaveBeenCalledWith("/kc/logout"));
  });

  it("длинные подписи по-казахски не убирают пункты из DOM", async () => {
    stub(me("director"));
    renderRoute("/dashboard", { locale: "kk" });
    await screen.findByRole("heading", { level: 1, name: kk.portal.overview.title });

    expect(desktopLinks().map((a) => a.textContent)).toEqual([
      kk.portal.shell.overview,
      kk.portal.shell.manufacturers,
      kk.portal.shell.localization,
      kk.portal.shell.agarCdp,
      kk.portal.shell.audit,
    ]);
    expect(byId("mobile-role-nav").querySelectorAll("a")).toHaveLength(5);
    expect(byId("current-role-badge").textContent).toBe(kk.portal.roles.director);
  });

  it("счётчик задач SME — в пункте «Задачи» в меню и в мобильном листе", async () => {
    renderShell("expert", { tasks: 3 });
    await screen.findByRole("heading", { name: "start" });
    for (const navId of ["desktop-role-nav", "mobile-role-nav"]) {
      const badge = item(navId, "tasks").querySelector(".shell-request-badge")!;
      expect(badge.textContent, navId).toBe("3");
      expect(badge.getAttribute("aria-hidden"), navId).toBe("true");
      expect(badge.hasAttribute("data-sme-task-count"), navId).toBe(true);
      // Счётчик — после подписи, как в navItems прототипа.
      expect(badge.previousElementSibling?.textContent, navId).toBe(ru.portal.shell.tasks);
    }
    expect(document.querySelectorAll(".shell-request-badge")).toHaveLength(2);
  });

  it("счётчик запросов оператора: #request-unread-count в меню, data-counter в мобильном листе", async () => {
    renderShell("operator", { requests: 2 });
    await screen.findByRole("heading", { name: "start" });
    const desktop = item("desktop-role-nav", "requests").querySelector(".shell-request-badge")!;
    expect(desktop.id).toBe("request-unread-count");
    expect(desktop.textContent).toBe("2");
    expect(desktop.getAttribute("aria-hidden")).toBe("true");
    const mobile = item("mobile-role-nav", "requests").querySelector(".shell-request-badge")!;
    expect(mobile.id).toBe("");
    expect(mobile.getAttribute("data-counter")).toBe("request-unread-count");
    expect(mobile.textContent).toBe("2");
    expect(document.querySelectorAll("#request-unread-count")).toHaveLength(1);
  });

  it("без счётчика или при нуле значка нет", async () => {
    for (const [role, counts] of [
      ["expert", undefined],
      ["operator", undefined],
      ["expert", { tasks: 0 }],
      ["operator", { requests: 0 }],
      ["manufacturer", { requests: 0, tasks: 5 }],
    ] as const) {
      renderShell(role, counts);
      await screen.findByRole("heading", { name: "start" });
      expect(document.querySelector(".shell-request-badge"), `${role} ${JSON.stringify(counts)}`).toBeNull();
      cleanup();
    }
  });

  it("AppShell пока не передаёт счётчиков: у SME значка нет", async () => {
    stub(me("expert"), {
      "GET /api/v1/reviews/queue": { body: { items: [], total: 0, offset: 0, limit: 25 } },
      "GET /api/v1/reviews/queue/experts": { body: [] },
    });
    renderRoute("/reviews", { locale: "ru" });
    await screen.findByRole("heading", { level: 1, name: ru.smeTasks.queue });
    expect(document.querySelector(".shell-request-badge")).toBeNull();
  });
});
