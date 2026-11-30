import { destinationFor, ROLES, type Role } from "@imbc/contracts";
import { describe, expect, it } from "vitest";

import { authDestination } from "@/lib/auth-navigation";

describe("authDestination", () => {
  it("без сохранённого адреса — стартовая страница роли: дашборд у оператора, наблюдателя и директора (OPR-31)", () => {
    const homes: Record<Role, string> = {
      manufacturer: "/manufacturer/overview",
      administrator: "/admin/overview",
      expert: "/imbc/overview",
      director: "/dashboard",
      operator: "/dashboard",
      observer: "/dashboard",
    };
    for (const [role, home] of Object.entries(homes) as [Role, string][]) {
      expect(authDestination({ user: { role } }), role).toBe(home);
    }
  });

  it("a saved catalogue URL cannot send a manufacturer to forbidden content; the administrator gets the own catalogue (delta v1.4)", () => {
    expect(authDestination({ user: { role: "manufacturer" } }, "/catalog?q=steel")).toBe("/manufacturer/overview");
    expect(authDestination({ user: { role: "administrator" } }, "/catalog?q=steel")).toBe("/admin/catalog?q=steel");
    expect(authDestination({ user: { role: "administrator" } }, "/dashboard")).toBe("/admin/overview");
    expect(authDestination({ user: { role: "expert" } }, "/dashboard")).toBe("/imbc/overview");
    // Профиль компании — только у производителя (profile.edit).
    expect(authDestination({ user: { role: "operator" } }, "/profile")).toBe("/dashboard");
  });

  it("путь с завершающим / не обходит шлюз роли", () => {
    expect(authDestination({ user: { role: "manufacturer" } }, "/catalog/")).toBe("/manufacturer/overview");
    expect(authDestination({ user: { role: "expert" } }, "/dashboard/")).toBe("/imbc/overview");
    expect(authDestination({ user: { role: "expert" } }, "/catalog/")).toBe("/catalog/");
  });

  it("authorized deep links keep their filters and fragments", () => {
    expect(authDestination({ user: { role: "operator" } }, "/catalog?q=steel&page=2#results")).toBe(
      "/catalog?q=steel&page=2#results",
    );
    expect(authDestination({ user: { role: "operator" } }, "/catalog/123")).toBe("/catalog/123");
    // Вложенный и закодированный путь каталога для роли без права — стартовая страница.
    expect(authDestination({ user: { role: "manufacturer" } }, "/catalog/123")).toBe("/manufacturer/overview");
    expect(authDestination({ user: { role: "manufacturer" } }, "/%63atalog")).toBe("/manufacturer/overview");
    expect(authDestination({ user: { role: "manufacturer" } }, "/catalogue")).toBe("/catalogue");
    expect(authDestination({ user: { role: "manufacturer" } }, "/account")).toBe("/account");
  });

  it("external and authentication return paths recover to the role home", () => {
    for (const target of [
      "https://example.com",
      "//example.com",
      "/\\example.com",
      "javascript:alert(1)",
      "/auth/verify",
      "/login",
      "/register",
    ]) {
      expect(authDestination({ user: { role: "manufacturer" } }, target)).toBe("/manufacturer/overview");
    }
  });

  it("правило одно с сервером: destinationFor из @imbc/contracts", () => {
    for (const role of ROLES)
      for (const target of ["/", "/catalog", "/dashboard?x=1", "/profile/", "/account", "/login", "//example.com"])
        expect(authDestination({ user: { role } }, target), `${role} ${target}`).toBe(destinationFor(role, target));
  });
});
