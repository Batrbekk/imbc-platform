import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { DiligenceCheckList } from "@/features/diligence/checks";
import { CHECK_NAME_KEYS } from "@/features/diligence/check-name-keys";
import { renderRoute } from "./support/render";
import en from "../messages/en.json";
import ru from "../messages/ru.json";
import kk from "../messages/kk.json";

const id = (n: number) => "20000000-0000-4000-8000-" + String(n).padStart(12, "0");
const check = (n: number, checkName: string, adataValue: string | null, patch: Record<string, unknown> = {}) => ({
  id: id(n),
  groupName: "company_procurement" as const,
  subjectName: "Demo LLP",
  checkName,
  adataValue,
  mark: "shown_only" as const,
  attention: true,
  ...patch,
});
const mount = (checks: ReturnType<typeof check>[], locale: "en" | "ru" | "kk") =>
  renderRoute("/checks", { locale, routes: [{ path: "/checks", element: <DiligenceCheckList checks={checks} showGroup /> }] });

describe("B-22: Adata check titles and values", () => {
  it("every canonical IMBC-10 title of the API catalogue has a stable key with kk, ru and en names", () => {
    const catalog = readFileSync(resolve(import.meta.dirname, "../../api/src/modules/due-diligence/catalog.ts"), "utf8");
    const titles = [...catalog.matchAll(/\[\s*((?:'[^']*'|"[^"]*")),\s*'(?:scored|shown_only)'\s*\]/g)].map((m) => m[1]!.slice(1, -1));
    expect(titles.length).toBeGreaterThan(100);
    for (const title of titles) {
      const key = CHECK_NAME_KEYS[title.toLowerCase()];
      expect(key, title).toBeTruthy();
      for (const messages of [en, ru, kk]) expect((messages.diligence.checkNames as Record<string, string>)[key!], title).toBeTruthy();
    }
    // Russian names are the IMBC-10 tables of specification v1.4.
    expect(ru.diligence.checkNames.massAddress).toBe("Адрес массовой регистрации");
    expect(ru.diligence.checkNames.samrukParticipant).toBe("Участник закупок «Самрук-Қазына»");
  });

  it.each(["ru", "kk"] as const)("%s shows the localized title, Yes/No words and formatted numbers; unknown titles stay as sent", async (locale) => {
    const m = { ru, kk }[locale].diligence;
    mount(
      [
        check(1, "Mass registration address", "7", { groupName: "company_enterprise" }),
        check(2, "Participant in public procurement of Kazakhstan", "true"),
        check(3, "Participant of Samruk-Kazyna", "false", { attention: false }),
        check(4, "Tax payments — 2025", '{"year":2025,"tax":"76679077","payroll":"7157174","total":"83836251"}', { groupName: "company_tax" }),
        check(5, "Participation in court cases", '{"civil":"2","criminal":"0","administrative":"1","appk":"0"}', { groupName: "director" }),
        check(6, "Demo historical provider row", "низкая"),
        check(7, "Inactive enterprise", "1234567", { mark: "finding" }),
      ],
      locale,
    );
    const list = await screen.findByRole("list");
    const rows = within(list).getAllByRole("listitem");
    const text = (i: number) => rows[i]!.textContent ?? "";
    expect(text(0)).toContain(m.checkNames.massAddress);
    expect(text(0)).not.toContain("Mass registration address");
    expect(rows[0]!.querySelector(".dd-check-value dd")!.textContent).toBe("7");
    expect(rows[1]!.querySelector(".dd-check-value dd")!.textContent).toBe(m.values.yes);
    expect(rows[2]!.querySelector(".dd-check-value dd")!.textContent).toBe(m.values.no);
    expect(text(3)).toContain(m.checkNames.taxPayments.replace("{year}", "2025"));
    expect(rows[3]!.querySelector(".dd-check-value dd")!.textContent).toContain("76 679 077 ₸");
    expect(rows[4]!.querySelector(".dd-check-value dd")!.textContent).toContain(m.values.courtCases.split(":")[0]!);
    expect(text(5)).toContain("Demo historical provider row");
    expect(rows[5]!.querySelector(".dd-check-value dd")!.textContent).toBe("низкая");
    expect(rows[6]!.querySelector(".dd-check-value dd")!.textContent).toBe("1 234 567");
    expect(within(rows[6]!).getByText(m.marks.finding)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/\btrue\b|\bfalse\b|MISSING_MESSAGE/);
  });
});
