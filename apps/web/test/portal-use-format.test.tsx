import type { Locale } from "@imbc/contracts";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";

import { useFormat } from "@/i18n/format";
import type { Messages } from "@/i18n/messages";
import { I18nProvider } from "@/i18n/provider";
import { usePortalFormat } from "@/portal/ui/use-portal-format";

import en from "../messages/en.json";
import kk from "../messages/kk.json";
import ru from "../messages/ru.json";

const MESSAGES: Record<Locale, Messages> = { en, kk, ru };

function hooks(locale: Locale) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <I18nProvider initialLocale={locale} initialMessages={MESSAGES[locale]}>
      {children}
    </I18nProvider>
  );
  return renderHook(() => ({ portal: usePortalFormat(), app: useFormat() }), { wrapper }).result.current;
}

describe("usePortalFormat (F.date, F.num прототипа)", () => {
  it.each(["kk", "ru", "en"] as const)("%s: дата — dd.MM.yyyy, пустая — «Не указано» на языке интерфейса", (locale) => {
    const { portal } = hooks(locale);
    expect(portal.date("2026-11-28")).toBe("28.11.2026");
    expect(portal.date(null)).toBe(MESSAGES[locale].portal.ui.notSpecified);
    expect(portal.date("not a date")).toBe(MESSAGES[locale].portal.ui.notSpecified);
  });
  it.each(["kk", "ru", "en"] as const)("%s: число — как useFormat().number", (locale) => {
    const { portal, app } = hooks(locale);
    expect(portal.number(1234567.5)).toBe(app.number(1234567.5));
  });
});
