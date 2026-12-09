import { screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";

import { stubApi } from "./support/api";
import { renderRoute } from "./support/render";

const purpose = {
  ru: "IMBC проводит углублённый технический анализ разрывов и помогает компаниям подготовиться к требованиям Операторов",
  en: "IMBC analyses technical gaps in depth and helps companies prepare to meet Operator requirements",
  kk: "IMBC техникалық алшақтықтарды терең талдап, компанияларға Операторлардың талаптарына дайындалуға көмектеседі",
};
const locales = ["ru", "en", "kk"] as const;
const notPublished = {
  ru: "Нет опубликованных участников за 2031 год",
  en: "No programme participants are published for 2031",
  kk: "2031 жылға жарияланған бағдарлама қатысушылары жоқ",
};
// Matching the approved function in js/i18n.js: Chromium can lack native Kazakh ICU data.
const kkHasNativeDates =
  new Intl.DateTimeFormat("kk-KZ", { month: "long", timeZone: "UTC" }).format(new Date("2020-01-01T00:00:00Z")) ===
  "қаңтар";
const expectedPercent = (locale: (typeof locales)[number], fraction: number) =>
  new Intl.NumberFormat(
    locale === "kk" ? (kkHasNativeDates ? "kk-KZ" : "ru-KZ") : locale === "ru" ? "ru-KZ" : "en-GB",
    { style: "percent", maximumFractionDigits: 0 },
  ).format(fraction);
function renderOverview(locale: (typeof locales)[number], total: number) {
  const counts = {
    under_assessment: total > 0 ? 2 : 0,
    recommendations_issued: total > 0 ? 1 : 0,
    in_implementation: 0,
    ceased: 0,
  };
  stubApi({
    "GET /api/auth/me": {
      body: {
        user: {
          id: "00000000-0000-4000-8000-000000000011",
          email: "operator@operator.local",
          fullName: null,
          role: "operator",
          organizationId: "00000000-0000-4000-8000-000000000012",
          organizationType: "operator",
          locale,
        },
        gates: { mfa: true, responsibility: true, initialNdaRequired: false },
        homePath: "/dashboard",
        otpDelivery: "email",
      },
    },
    "GET /api/v1/dictionaries/commodity_type/choices": { body: { items: [], total: 0, page: 1, pageSize: 100 } },
    "GET /api/v1/dashboard/overview": {
      body: {
        total: 3,
        byRegion: [],
        byCommodityGroup: [],
        siteSurveyed: 0,
        unifiedRegister: 0,
        updateStatus: { active: 3, outdated: 0, unresponsive: 0 },
        tier: { tier_1: 2, tier_2: 1 },
        generatedAt: "2031-02-01T00:00:00Z",
        production: { products: 0, groups: [], types: [] },
        agar: { year: 2031, total, counts },
      },
    },
  });
  renderRoute("/dashboard", { locale });
}
for (const locale of locales) {
  it(`OP-01: explains AGAR in the loaded ${locale} programme with its actual year, nationwide scope and current tier`, async () => {
    renderOverview(locale, 3);
    await screen.findByText(purpose[locale], { exact: false });
    const subtitle = document.querySelector("#op01-agar > header > .section-subtitle")!;
    expect(subtitle.textContent?.endsWith(purpose[locale])).toBe(true);
    expect(subtitle.textContent).toContain("2031");
    expect(subtitle.textContent).toContain({ru:"по всему Казахстану",kk:"бүкіл Қазақстан",en:"across Kazakhstan"}[locale]);
    expect(subtitle.textContent).toContain({ru:"текущий уровень",kk:"ағымдағы деңгейі",en:"current tier"}[locale]);
    expect(subtitle.textContent).not.toContain("Tier 3");
    expect(subtitle.textContent).not.toContain("2026");
  });
  it(`OP-01: explains AGAR without claiming intake tier or an import outcome for zero visible participants (${locale})`, async () => {
    renderOverview(locale, 0);
    await screen.findByText(notPublished[locale], { exact: false });
    const block = document.querySelector("#op01-agar")!;
    const subtitle = block.querySelector("header > .section-subtitle")!;
    expect(subtitle.textContent?.endsWith(purpose[locale])).toBe(true);
    expect(subtitle.textContent).not.toContain("Tier 3");
    expect(block.querySelectorAll("[data-agar-kpi]")).toHaveLength(0);
    expect(within(block as HTMLElement).queryAllByRole("link")).toHaveLength(0);
    expect(block.querySelectorAll("#agar-status-guide dt")).toHaveLength(4);
  });
  it(`OP-01: formats actual shares in the tiles, breakdown and tooltip as in the ${locale} reference (including zero)`, async () => {
    renderOverview(locale, 3);
    await waitFor(() => expect(document.querySelector("#op01-agar-title")).not.toBeNull());
    const text = (selector: string) => document.querySelector(selector)?.textContent;
    expect(document.querySelectorAll("[data-agar-kpi]")).toHaveLength(1);
    expect(text("[data-agar-kpi=all] .kpi-number")).toBe("3");
    expect(text("#agar-tip-under_assessment")).toBe(`2 (${expectedPercent(locale, 2 / 3)})`);
    expect(text('.agar-breakdown-row[href*="under_assessment"] span.tabular-nums')).toBe(
      expectedPercent(locale, 2 / 3),
    );
  });
}
