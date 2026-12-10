// Состав меню роли — из js/rbac.js прототипа; пункт есть, только если открыт его маршрут (GEN-08, GEN-10).
import * as contracts from "@imbc/contracts";
import { type OrganizationType, type Role, ROLES } from "@imbc/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import ru from "../messages/ru.json";
import { isNavActive, portalNav } from "@/portal/shell/portal-nav";

vi.mock("@imbc/contracts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@imbc/contracts")>();
  return { ...actual, can: vi.fn(actual.can) };
});

const actual = await vi.importActual<typeof import("@imbc/contracts")>("@imbc/contracts");
afterEach(() => {
  vi.mocked(contracts.can).mockImplementation(actual.can);
});

const ORGANIZATION: Record<Role, OrganizationType> = {
  manufacturer: "manufacturer",
  operator: "operator",
  observer: "observer",
  expert: "imbc",
  director: "imbc",
  administrator: "imbc",
};

const nav = (role: Role, profilePublished = true) =>
  portalNav(role, { profilePublished, organizationType: ORGANIZATION[role] });

const EXPECTED: Record<Role, [string, string][]> = {
  operator: [
    ["overview", "/dashboard"],
    ["manufacturers", "/catalog"],
    ["localization", "/lps/operator"],
    ["requests", "/operator/requests"],
    ["subscriptions", "/catalog/subscriptions"],
    ["news", "/news"],
  ],
  observer: [
    ["overview", "/dashboard"],
    ["manufacturers", "/catalog"],
    ["localization", "/lps"],
  ],
  director: [
    ["overview", "/dashboard"],
    ["manufacturers", "/catalog"],
    ["localization", "/lps"],
    ["agar-cdp", "/imbc/agar-cdp"],
    ["audit", "/admin/audit"],
  ],
  manufacturer: [
    ["overview", "/manufacturer/overview"],
    ["profile", "/profile"],
    ["development", "/manufacturer/development"],
    ["forecast", "/manufacturer/forecast"],
    ["standards", "/technical-requirements"],
    ["requests", "/manufacturer/requests"],
  ],
  expert: [
    ["overview", "/imbc/overview"],
    ["tasks", "/reviews"],
    ["manufacturers", "/catalog"],
    ["diligence","/imbc/due-diligence"],
    ["localization", "/lps"],
    ["agar-cdp", "/imbc/agar-cdp"],
    ["forecast", "/imbc/forecast"],
    ["requests", "/imbc/requests"],
  ],
  administrator: [
    ["overview","/admin/overview"],["users","/admin/accounts"],["catalog","/admin/catalog"],
    // Замечание IMBC 03.12.2026: проекты по локализации — свой пункт меню Администратора (ADM-03, LPS-03).
    ["content", "/admin/content/forecast"],
    ["system", "/admin/system"],
    ["audit", "/admin/audit"],
  ],
};

describe("portalNav: меню роли по прототипу и матрице прав", () => {
  it.each(ROLES)("%s: пункты и маршруты в порядке прототипа", (role) => {
    expect(nav(role).map((item) => [item.id, item.to])).toEqual(EXPECTED[role]);
  });

  it("первый пункт каждой роли — её стартовая страница (OPR-31)", () => {
    for (const role of ROLES) expect(nav(role)[0]?.to, role).toBe(contracts.roleHome(role));
  });

  it("подписи — ключи portal.shell.* из словаря, иконки — из js/rbac.js", () => {
    const shell = ru.portal.shell as Record<string, string>;
    for (const role of ROLES) {
      for (const item of nav(role)) {
        expect(item.labelKey, `${role}/${item.id}`).toMatch(/^portal\.shell\./);
        expect(shell[item.labelKey.replace("portal.shell.", "")], `${role}/${item.id}`).toBeTruthy();
        expect(item.icon, `${role}/${item.id}`).toMatch(/^[a-z-]+$/);
      }
    }
    expect(nav("expert").map((item) => item.labelKey)).toEqual([
      "portal.shell.overview",
      "portal.shell.tasks",
      "portal.shell.manufacturers",
      "portal.shell.diligence",
      "portal.shell.localizationShort",
      "portal.shell.agarCdp",
      "portal.shell.forecastAndStr",
      "portal.shell.requests",
    ]);
    expect(nav("administrator").map((item) => [item.labelKey, item.icon])).toEqual([
      ["portal.shell.overview","squares-four"],["portal.shell.users", "users"],["portal.shell.catalog","buildings"],
      ["portal.shell.content", "books"],
      ["portal.shell.systemApi", "gear"],
      ["portal.shell.auditLog", "clipboard-text"],
    ]);
    expect(nav("director").find((item) => item.id === "audit")?.labelKey).toBe("portal.shell.audit");
    expect(nav("manufacturer").find(item=>item.id==="profile")).toMatchObject({ labelKey: "portal.shell.companyProfile", icon: "factory" });
  });

  it("производитель без опубликованного профиля: только обзор, профиль и запросы", () => {
    expect(nav("manufacturer", false).map((item) => item.id)).toEqual(["overview", "profile", "requests"]);
  });

  it("пункт исключается, если can() запрещает его маршрут", () => {
    // Директору аудит открыт; без права audit.read пункта нет, остальные на месте.
    vi.mocked(contracts.can).mockImplementation((role, action, dataClass) =>
      action === "audit.read" ? null : actual.can(role, action, dataClass),
    );
    expect(nav("director").map((item) => item.id)).toEqual(["overview", "manufacturers", "localization", "agar-cdp"]);
    // Реестр AGAR/CDP (IMBC-23/24): без права чтения записей AGAR/CDP пункта нет ни у SME, ни у ГД.
    vi.mocked(contracts.can).mockImplementation((role, action, dataClass) =>
      action === "imbc_records.read" ? null : actual.can(role, action, dataClass),
    );
    expect(nav("director").map((item) => item.id)).not.toContain("agar-cdp");
    expect(nav("expert").map((item) => item.id)).not.toContain("agar-cdp");
    // Наблюдателю доступны только отдельные открытые проекты.
    expect(actual.can("observer", "lps.read")).toBeNull();
    expect(nav("observer").map((item) => item.id)).toContain("localization");
  });

  it("условия старой оболочки сохраняются: подписки — только организации-оператору, аудит — только IMBC", () => {
    const operator = portalNav("operator", { profilePublished: true, organizationType: "imbc" });
    expect(operator.map((item) => item.id)).not.toContain("subscriptions");
    const director = portalNav("director", { profilePublished: true, organizationType: "operator" });
    expect(director.map((item) => item.id)).not.toContain("audit");
  });

  it("счётчики — как navItems прототипа: задачи SME, запросы оператора и производителя; у других пунктов нет", () => {
    const withBadge = ROLES.flatMap((role) =>
      nav(role)
        .filter((item) => item.badge !== undefined)
        .map((item) => [role, item.id, item.badge]),
    );
    expect(withBadge).toEqual([
      ["manufacturer", "requests", "requests"],
      ["expert", "tasks", "tasks"],
      ["operator", "requests", "requests"],
    ]);
    // Запросы SME в IMBC — без счётчика, как в прототипе.
    expect(nav("expert").find((item) => item.id === "requests")).not.toHaveProperty("badge");
  });

  it("активный пункт: начало адреса; каталог не активен на подписках, производители — на /companies", () => {
    const [overview, manufacturers, , , subscriptions] = nav("operator");
    expect(isNavActive(manufacturers!, "/catalog")).toBe(true);
    expect(isNavActive(manufacturers!, "/catalog/123")).toBe(true);
    expect(isNavActive(manufacturers!, "/companies/00000000-0000-4000-8000-000000000010")).toBe(true);
    expect(isNavActive(manufacturers!, "/catalog/subscriptions")).toBe(false);
    expect(isNavActive(subscriptions!, "/catalog/subscriptions")).toBe(true);
    expect(isNavActive(overview!, "/catalog")).toBe(false);
    expect(isNavActive(overview!, "/dashboard")).toBe(true);
    // Проекты по локализации не подсвечены на аудите LPS, как в старой оболочке.
    const localization = nav("expert").find((item) => item.id === "localization")!;
    expect(isNavActive(localization, "/lps")).toBe(true);
    expect(isNavActive(localization, "/lps/companies")).toBe(true);
    expect(isNavActive(localization, "/lps/audit")).toBe(false);
    // Администратор: «Локализация» подсвечена на реестре проектов и его компаниях, «Реестр компаний» — нет.
    const admin = nav("administrator"),
      adminLocalization = admin.find((item) => item.id === "localization")!,
      registry = admin.find((item) => item.id === "catalog")!;
    expect(adminLocalization).toBeUndefined();
    expect(isNavActive(registry,"/admin/catalog/localization")).toBe(true);
    expect(isNavActive(registry, "/lps")).toBe(false);
    expect(isNavActive(registry, "/admin/catalog")).toBe(true);
    // B-41: карточка компании AGAR/CDP оставляет пункт «AGAR/CDP» активным; параметр — ровно один сегмент.
    const agar = nav("expert").find((item) => item.id === "agar-cdp")!;
    const id = "00000000-0000-4000-8000-000000000010";
    expect(isNavActive(agar, "/imbc/agar-cdp")).toBe(true);
    expect(isNavActive(agar, `/imbc/profiles/${id}/agar-cdp`)).toBe(true);
    expect(isNavActive(agar, `/imbc/profiles/${id}/records`)).toBe(false);
    expect(isNavActive(agar, `/imbc/profiles/${id}/x/agar-cdp`)).toBe(false);
    expect(isNavActive(agar, `/imbc/profiles/${id}/agar-cdp-old`)).toBe(false);
  });

  it("Администратор: пункт «Локализация» только при праве lps.read и только для организации IMBC", () => {
    expect(nav("administrator").map((item) => item.id)).not.toContain("localization");
    expect(portalNav("administrator", { profilePublished: true, organizationType: "operator" }).map((item) => item.id)).not.toContain("localization");
    vi.mocked(contracts.can).mockImplementation((role, action, dataClass) =>
      action === "lps.read" ? null : actual.can(role, action, dataClass),
    );
    expect(nav("administrator").map((item) => item.id)).not.toContain("localization");
  });
});

it("QA-16: observer news opens from mobile navigation; the desktop account menu owns its existing link", () => {
  const context = { profilePublished: true, organizationType: "observer" as const };
  expect(portalNav("observer", { ...context, mobile: true }).map(item => item.to)).toContain("/news");
  expect(portalNav("observer", context).map(item => item.to)).not.toContain("/news");
});
