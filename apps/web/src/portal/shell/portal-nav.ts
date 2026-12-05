import {
  can,
  isStaffForecastReader,
  isTechnicalRequirementsStaffRole,
  type OrganizationType,
  type Role,
} from "@imbc/contracts";

/** Пункт меню роли: id и подпись — из js/rbac.js прототипа, маршрут — страница приложения. */
export interface PortalNavItem {
  id: string;
  labelKey: string;
  icon: string;
  to: string;
  /** Начала адресов, на которых пункт подсвечен; по умолчанию — `to`. */
  active?: string[];
  /** Счётчик в пункте (`navItems` прототипа): задачи SME и непрочитанные запросы оператора и производителя. */
  badge?: PortalNavBadge;
}

export type PortalNavBadge = "tasks" | "requests";

export interface PortalNavContext {
  /** Профиль производителя опубликован: до этого в меню только профиль и запросы (как в js/rbac.js). */
  profilePublished: boolean;
  organizationType: OrganizationType;
}

interface Entry extends PortalNavItem {
  show: (role: Role, ctx: PortalNavContext) => boolean;
}

/*
 * Условия показа — те же, что были у пунктов старой оболочки для этих маршрутов (GEN-08, GEN-10):
 * интерфейс прячет недоступное, решает сервер. Пункты прототипа без маршрута (новости, обзоры
 * производителя, SME и администратора, развитие, Due Diligence, каталог администратора)
 * добавляются в своих фазах.
 */
const overview: Entry = {
  id: "overview",
  labelKey: "portal.shell.overview",
  icon: "squares-four",
  to: "/dashboard",
  show: (role) => !!can(role, "dashboard.read"),
};
const manufacturers: Entry = {
  id: "manufacturers",
  labelKey: "portal.shell.manufacturers",
  icon: "buildings",
  to: "/catalog",
  // Страница компании открывается из каталога.
  active: ["/catalog", "/companies"],
  show: (role) => !!can(role, "catalog.search"),
};
const localization = (to: string, labelKey = "portal.shell.localization"): Entry => ({
  id: "localization",
  labelKey,
  icon: "globe-hemisphere-east",
  to,
  show: (role) => role === "observer" ? !!can(role, "lps.read_open_projects", "g_lps") : role !== "administrator" && !!can(role, "lps.read"),
});
// Реестр участников AGAR/CDP (IMBC-23/24; комментарий Специалиста IMBC от 03.12.2026): после «Локализации», у ролей с
// правом чтения записей AGAR/CDP — SME и ГД IMBC (imbc_records.read, GEN-08).
const agarCdp: Entry = {
  id: "agar-cdp",
  labelKey: "portal.shell.agarCdp",
  icon: "chart-line-up",
  to: "/imbc/agar-cdp",
  // B-41: карточка компании из реестра (`/imbc/profiles/:id/agar-cdp`) оставляет пункт подсвеченным.
  active: ["/imbc/agar-cdp", "/imbc/profiles/:profileId/agar-cdp"],
  show: (role, ctx) => ctx.organizationType === "imbc" && !!can(role, "imbc_records.read", "c_imbc"),
};
const audit = (labelKey: string): Entry => ({
  id: "audit",
  labelKey,
  icon: "clipboard-text",
  to: "/admin/audit",
  show: (role, ctx) => ctx.organizationType === "imbc" && !!can(role, "audit.read", "e_administration"),
});
const requests = (to: string, show: Entry["show"], badge?: PortalNavBadge): Entry => ({
  id: "requests",
  labelKey: "portal.shell.requests",
  icon: "envelope-simple",
  to,
  show,
  ...(badge ? { badge } : {}),
});

const NAV: Record<Role, Entry[]> = {
  operator: [
    overview,
    manufacturers,
    localization("/lps/operator"),
    requests("/operator/requests", (role) => !!can(role, "imbc_request.read", "d_operator"), "requests"),
    {
      id: "subscriptions",
      labelKey: "portal.shell.subscriptions",
      icon: "calendar-blank",
      to: "/catalog/subscriptions",
      show: (role, ctx) =>
        role === "operator" && ctx.organizationType === "operator" && !!can(role, "subscriptions.manage", "d_operator"),
    },
    { id:"news", labelKey:"portal.shell.news", icon:"newspaper", to:"/news", show:(role,ctx)=>ctx.organizationType==="operator" && !!can(role,"news.read") },
  ],
  observer: [overview, manufacturers, localization("/lps")],
  director: [overview, manufacturers, localization("/lps"), agarCdp, audit("portal.shell.audit")],
  manufacturer: [
    {id:"overview",labelKey:"portal.shell.overview",icon:"squares-four",to:"/manufacturer/overview",show:(role,ctx)=>role==="manufacturer" && ctx.organizationType==="manufacturer" && !!can(role,"profile.read")},
    {
      id: "profile",
      labelKey: "portal.shell.companyProfile",
      icon: "factory",
      to: "/profile",
      show: (role) => !!can(role, "profile.edit"),
    },
    {id:"development",labelKey:"portal.shell.development",icon:"chart-line-up",to:"/manufacturer/development",show:(role,ctx)=>role==="manufacturer" && ctx.organizationType==="manufacturer" && ctx.profilePublished && !!can(role,"profile.read")},
    {
      id: "forecast",
      labelKey: "portal.shell.forecast",
      icon: "chart-bar",
      to: "/manufacturer/forecast",
      show: (role, ctx) =>
        ctx.profilePublished &&
        role === "manufacturer" &&
        ctx.organizationType === "manufacturer" &&
        !!can(role, "forecast.read", "f_forecast"),
    },
    {
      id: "standards",
      labelKey: "portal.shell.standards",
      icon: "files",
      to: "/technical-requirements",
      show: (role, ctx) =>
        ctx.profilePublished &&
        !!can(role, "forecast.read", "f_forecast") &&
        (role === "manufacturer" || (ctx.organizationType === "imbc" && isTechnicalRequirementsStaffRole(role))),
    },
    requests("/manufacturer/requests", (role) => !!can(role, "operator_request.read", "b_manufacturer"), "requests"),
  ],
  expert: [
    {id:"overview",labelKey:"portal.shell.overview",icon:"squares-four",to:"/imbc/overview",show:(role,ctx)=>role==="expert"&&ctx.organizationType==="imbc"&&!!can(role,"review.take")},
    {
      id: "tasks",
      labelKey: "portal.shell.tasks",
      icon: "list-checks",
      to: "/reviews",
      badge: "tasks",
      show: (role) => !!can(role, "review.take"),
    },
    manufacturers,
    {id:"diligence",labelKey:"portal.shell.diligence",icon:"shield-check",to:"/imbc/due-diligence",active:["/imbc/due-diligence","/imbc/profiles/:profileId/due-diligence"],show:(role,ctx)=>role==="expert"&&ctx.organizationType==="imbc"&&!!can(role,"imbc_records.edit")},
    localization("/lps", "portal.shell.localizationShort"),
    agarCdp,
    {
      id: "forecast",
      labelKey: "portal.shell.forecastAndStr",
      icon: "chart-bar",
      to: "/imbc/forecast",
      show: (role, ctx) =>
        isStaffForecastReader(role) && ctx.organizationType === "imbc" && !!can(role, "forecast.read", "f_forecast"),
    },
    requests("/imbc/requests", (role) => !!can(role, "imbc_request.read", "c_imbc")),
  ],
  administrator: [
    {id:"overview",labelKey:"portal.shell.overview",icon:"squares-four",to:"/admin/overview",show:(r,c)=>c.organizationType==="imbc"&&!!can(r,"accounts.manage")},
    {
      id: "users",
      labelKey: "portal.shell.users",
      icon: "users",
      to: "/admin/accounts",
      active: ["/admin/accounts", "/admin/migration-invitations", "/admin/reviews"],
      show: (role) => !!can(role, "accounts.manage"),
    },
    {id:"catalog",labelKey:"portal.shell.catalog",icon:"buildings",to:"/admin/catalog",active:["/admin/catalog","/companies"],show:(r,c)=>c.organizationType==="imbc"&&!!can(r,"accounts.manage")},
    // Замечание IMBC 03.12.2026: проекты по локализации — свой пункт меню Администратора, а не вкладка «Каталога»
    // (ADM-03, LPS-03). Экран и права те же, что у SME и ГД: lps.read / lps.edit администратора в policy.ts.
    {...localization("/lps", "portal.shell.localizationShort"),show:(r,c)=>c.organizationType==="imbc"&&!!can(r,"lps.read")},
    {
      id: "content",
      labelKey: "portal.shell.content",
      icon: "books",
      to: "/admin/content/forecast",
      active: ["/admin/content/forecast","/admin/content/news","/admin/content/help","/admin/nda"],
      show: (role, ctx) =>
        role === "administrator" && ctx.organizationType === "imbc" && !!can(role, "forecast.manage", "f_forecast"),
    },
    {
      id: "system",
      labelKey: "portal.shell.systemApi",
      icon: "gear",
      to: "/admin/system",active:["/admin/system","/references"],
      show:(role,ctx)=>ctx.organizationType==="imbc"&&!!can(role,"pull_api.manage"),
    },
    audit("portal.shell.auditLog"),
  ],
};

/** Пункты меню роли в порядке прототипа, только с открытыми ей маршрутами. */
export function portalNav(role: Role, ctx: PortalNavContext): PortalNavItem[] {
  return NAV[role]
    .filter((entry) => entry.show(role, ctx))
    .map(({ id, labelKey, icon, to, active, badge }) => ({
      id,
      labelKey,
      icon,
      to,
      ...(active ? { active } : {}),
      ...(badge ? { badge } : {}),
    }));
}

/**
 * Пункт подсвечен, когда адрес начинается с одного из его начал. Каталог не подсвечен на подписках:
 * у них свой пункт, хотя адрес начинается с `/catalog`. Проекты по локализации не подсвечены на аудите
 * LPS — как в старой оболочке.
 */
export function isNavActive(item: PortalNavItem, pathname: string): boolean {
  if (item.to === "/catalog" && pathname.startsWith("/catalog/subscriptions")) return false;
  if (item.to==="/lps"&&pathname.startsWith("/lps/audit")) return false;
  return (item.active ?? [item.to]).some((prefix) => (prefix.includes("/:") ? paramPrefix(prefix).test(pathname) : pathname.startsWith(prefix)));
}

/** Начало адреса с параметром (`/imbc/profiles/:profileId/agar-cdp`): `:имя` — один непустой сегмент. */
function paramPrefix(prefix: string): RegExp {
  const pattern = prefix
    .split("/")
    .map((part) => (part.startsWith(":") ? "[^/]+" : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
    .join("/");
  return new RegExp(`^${pattern}(?:[/?#]|$)`);
}
