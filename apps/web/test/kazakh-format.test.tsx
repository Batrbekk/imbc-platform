// Казахский интерфейс в Chrome: в ICU браузера нет данных для kk, и Intl с локалью kk отдаёт
// корневой шаблон («2026 M10 15», «1,234,567.5»). Даты и числа казахского интерфейса не должны
// доходить до Intl с локалью kk (LANG-01, LANG-04, NFR-13).
import type { CatalogItem } from "@imbc/contracts";
import { screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Me } from "@/lib/session";

import kk from "../messages/kk.json";
import { stubApi } from "./support/api";
import { renderRoute } from "./support/render";

vi.mock("@/lib/leave-app", () => ({ leaveApp: vi.fn(), reloadApp: vi.fn() }));

const ORIGINAL = { DateTimeFormat: Intl.DateTimeFormat, NumberFormat: Intl.NumberFormat };
/** Локали kk, с которыми код создал Intl.DateTimeFormat или Intl.NumberFormat. */
let kazakhRequests: string[] = [];

const isKazakh = (locales: unknown) =>
  [locales].flat().some((locale) => typeof locale === "string" && /^kk(-|$)/i.test(locale));

/**
 * Intl как в Chrome 156: для kk — корневые шаблоны CLDR. Дата — «y Mmm d» с месяцем «M10»,
 * число — запятая между группами и точка в дроби.
 */
function emulateChromeWithoutKazakhData() {
  function DateTimeFormat(locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
    if (!isKazakh(locales)) return new ORIGINAL.DateTimeFormat(locales, options);
    kazakhRequests.push(String(locales));
    const numeric = new ORIGINAL.DateTimeFormat("en-US", {
      timeZone: options?.timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    const root = (value?: Date | number) => {
      const part = (type: string) => numeric.formatToParts(value).find((p) => p.type === type)!.value;
      return `${part("year")} M${part("month")} ${Number(part("day"))}`;
    };
    return { format: root, formatToParts: (value?: Date | number) => [{ type: "literal", value: root(value) }] };
  }
  function NumberFormat(locales?: Intl.LocalesArgument, options?: Intl.NumberFormatOptions) {
    if (!isKazakh(locales)) return new ORIGINAL.NumberFormat(locales, options);
    kazakhRequests.push(String(locales));
    // Символы корневой локали совпадают с en: «1,234,567.5».
    return new ORIGINAL.NumberFormat("en-US", options);
  }
  Object.assign(DateTimeFormat, { supportedLocalesOf: ORIGINAL.DateTimeFormat.supportedLocalesOf });
  Object.assign(NumberFormat, { supportedLocalesOf: ORIGINAL.NumberFormat.supportedLocalesOf });
  Object.defineProperty(Intl, "DateTimeFormat", { value: DateTimeFormat, configurable: true, writable: true });
  Object.defineProperty(Intl, "NumberFormat", { value: NumberFormat, configurable: true, writable: true });
}

beforeEach(() => {
  kazakhRequests = [];
  emulateChromeWithoutKazakhData();
});

afterEach(() => {
  Object.defineProperty(Intl, "DateTimeFormat", { value: ORIGINAL.DateTimeFormat, configurable: true, writable: true });
  Object.defineProperty(Intl, "NumberFormat", { value: ORIGINAL.NumberFormat, configurable: true, writable: true });
  vi.clearAllMocks();
});

/** Пробелы любого вида (U+0020, U+00A0, U+202F) — одним обычным, чтобы сверять цифры и разделители. */
const spaces = (text: string | null | undefined) => (text ?? "").replace(/\s/g, " ");

const OPERATOR: Me = {
  user: {
    id: "00000000-0000-4000-8000-000000000001",
    email: "operator@operator.local",
    fullName: null,
    role: "operator",
    organizationId: "00000000-0000-4000-8000-000000000002",
    organizationType: "operator",
    locale: "kk",
  },
  gates: { mfa: true, responsibility: true },
  homePath: "/dashboard",
  otpDelivery: "email",
};

// 19:30 UTC 14 октября — уже 15 октября в Алматы (UTC+5, DATA-08).
const ITEM: CatalogItem = {
  profileId: "00000000-0000-4000-8000-000000000010",
  bin: "980540000384",
  nameEn: "Steel LLP",
  nameRu: "ТОО Сталь",
  region: "KZ-ATY",
  commodityGroups: ["A"],
  mainTnved: "7208",
  certificateTypes: [],
  siteSurveyed: true,
  tier: "tier_1",
  verifiedAt: "2026-10-14T19:30:00Z",
  updateStatus: "active",
  pendingChanges: false,
  worksWithCount: 0,
};

const DASHBOARD = {
  total: 1234567,
  byRegion: [{ region: "KZ-ATY", count: 2500 }],
  byCommodityGroup: [],
  siteSurveyed: 0,
  unifiedRegister: 0,
  updateStatus: { active: 0, outdated: 0, unresponsive: 0 },
  tier: { tier_1: 1200, tier_2: 0 },
  generatedAt: "2026-11-11T10:00:00Z",
};

function stubWorkspace() {
  return stubApi({
    "GET /api/auth/me": { body: OPERATOR },
    "GET /api/v1/catalog/search": { body: { items: [ITEM], total: 1234, page: 1, pageSize: 25 } },
    "GET /api/v1/dashboard": { body: DASHBOARD },
    "GET /api/v1/dashboard/overview": { body: { ...DASHBOARD, production: { products: 1200, groups: [], types: [] } } },
  });
}

describe("казахский интерфейс без данных kk в ICU браузера (LANG-01, LANG-04)", () => {
  it("каталог: дата верификации dd.MM.yyyy по Алматы, число найденных с пробелом между разрядами", async () => {
    stubWorkspace();
    renderRoute("/catalog");

    expect(await screen.findByText(kk.portal.catalogue.updated.replace("{date}", "15.10.2026"))).toBeTruthy();
    expect(spaces(screen.getByText(/компания іріктелді/).textContent)).toBe("1 234 компания іріктелді");
    expect(kazakhRequests).toEqual([]);
  });

  it("дашборд: счётчики с пробелом между разрядами", async () => {
    stubWorkspace();
    renderRoute("/dashboard");

    await screen.findByRole("heading", { name: kk.portal.overview.regionsTitle });
    expect(spaces(document.getElementById("kpi-manufacturers")?.textContent)).toBe("1 234 567");
    expect(spaces(document.querySelector('[data-bar-region="KZ-ATY"]')?.textContent)).toContain("2 500");
    expect(spaces(document.getElementById("kpi-listings")?.textContent)).toBe("1 200");
    // Блок «Показатели реестра» со временем обновления убран (решение владельца 06.12.2026); формат времени — ниже, в хуке.
    expect(kazakhRequests).toEqual([]);
  });

  it("dateNumeric: dd.MM.yyyy по Алматы без обращения к Intl с локалью kk", async () => {
    const { useFormat } = await import("@/i18n/format");
    const { I18nProvider } = await import("@/i18n/provider");
    const { renderHook } = await import("@testing-library/react");
    const { result } = renderHook(() => useFormat(), {
      wrapper: ({ children }) => <I18nProvider initialLocale="kk" initialMessages={kk}>{children}</I18nProvider>,
    });
    expect(result.current.dateNumeric("2026-10-15")).toBe("15.10.2026");
    expect(result.current.dateNumeric("2026-11-28T20:30:00Z")).toBe("29.11.2026");
    expect(result.current.dateNumeric("not a date")).toBe("—");
    // 10:00 UTC — 15:00 по Алматы, dd.MM.yyyy, HH:mm.
    expect(result.current.dateTime("2026-11-11T10:00:00Z")).toBe("11.11.2026, 15:00");
    expect(kazakhRequests).toEqual([]);
  });
});
