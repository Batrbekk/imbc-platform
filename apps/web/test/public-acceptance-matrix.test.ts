// GEN-08 / NFR-11: the public acceptance definition must match the real guarded sidebar.
import { ROLES, SECTION_KINDS, type Role, type OrganizationType } from "@imbc/contracts";
import { matchRoutes } from "react-router";
import { routes } from "@/router";
import { describe, expect, it } from "vitest";
import { portalNav } from "@/portal/shell/portal-nav";
import { sectionPath } from "@/features/profile/profile-data";
import { matchesMatrixGet, publicCabinetPlan } from "../../../scripts/portal-qa/public-cases/cabinet-matrix.mjs";

const org: Record<Role, OrganizationType> = {
  operator: "operator",
  observer: "observer",
  manufacturer: "manufacturer",
  expert: "imbc",
  director: "imbc",
  administrator: "imbc",
};
describe("Независимая карта публичной приёмки (GEN-08, NFR-11)", () => {
  for (const role of ROLES)
    for (const expanded of role === "manufacturer" ? [false, true] : [true]) {
      it(role + " / " + String(expanded), () => {
        const actual = portalNav(role, { organizationType: org[role], profilePublished: expanded }).map((i) => i.to);
        const plan = publicCabinetPlan(role, expanded);
        expect(plan.filter((r) => r.kind === "menu").map((r) => r.path)).toEqual(actual);
        expect(new Set(plan.map((r) => r.path)).size).toBe(plan.length);
        for (const { path } of plan)
          expect(matchRoutes(routes, path)?.at(-1)?.route.path, path).not.toMatch(/^(\*|undefined)$/);
        expect(plan.every((r) => r.api.startsWith("/api/") && r.selector.length > 0)).toBe(true);
        expect(plan.find((r) => r.path === "/notifications")).toMatchObject({ api: "/api/v1/notifications/feed", params: { limit: "100", offset: "0" } });
        if (role === "manufacturer") {
          for (const s of SECTION_KINDS)
            expect(plan.find((r) => r.path === sectionPath(s))?.api).toBe("/api/v1/profiles/own/sections/" + s);
          expect(plan.some((r) => r.path === "/manufacturer/forecast")).toBe(expanded);
        }
      });
    }
  it("различает кабинеты на общем журнале аудита и сохраняет разные проекции LPS (GEN-04, LPS-09)", () => {
    const source = (role: Role, path: string) => publicCabinetPlan(role, true).find((r) => r.path === path)?.api;
    expect(source("administrator", "/admin/audit")).toBe("/api/v1/audit/director/events");
    expect(publicCabinetPlan("administrator", true).find(r => r.path === "/admin/audit")?.selector).toContain("ADM-06");
    expect(source("director", "/admin/audit")).toBe("/api/v1/audit/director/events");
    expect(source("observer", "/lps")).toBe("/api/v1/lps/observer/projects");
    expect(source("expert", "/lps")).toBe("/api/v1/lps/entries");
    expect(source("expert", "/imbc/forecast/publication")).toBe("/api/v1/imbc/forecast/editions");
    expect(source("administrator", "/admin/nda")).toBe("/api/v1/admin/nda/documents");
    // P1-10: the administrator's forecast import reads its own route, not the SME's.
    expect(source("administrator", "/admin/content/forecast")).toBe("/api/v1/admin/forecast/editions");
  });
  it("не засчитывает обычную выдачу вместо архива в каталоге администратора", () => {
    const row = publicCabinetPlan("administrator", true).find(r => r.path === "/admin/catalog")!;
    expect(row.api).toBe("/api/v1/catalog/search");
    const archived = row.also![0]!;
    expect(archived).toBe("/api/v1/admin/portal/manufacturers?state=archived");
    const url = new URL("/api/v1/admin/portal/manufacturers?offset=0&state=archived", "https://portal.test");
    expect(matchesMatrixGet(url, archived)).toBe(true);
    url.searchParams.set("state", "active");
    expect(matchesMatrixGet(url, archived)).toBe(false);
  });
});
