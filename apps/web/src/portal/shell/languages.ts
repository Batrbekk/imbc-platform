import type { Locale } from "@imbc/contracts";

/** Языки и их коды — как `languages` в js/app.js прототипа; названия — самоназвания, не переводятся. */
export const LANGUAGES: Record<Locale, { code: string; label: string }> = {
  kk: { code: "ҚАЗ", label: "Қазақша" },
  ru: { code: "РУС", label: "Русский" },
  en: { code: "ENG", label: "English" },
};
export const LANGUAGE_ORDER: Locale[] = ["kk", "ru", "en"];
