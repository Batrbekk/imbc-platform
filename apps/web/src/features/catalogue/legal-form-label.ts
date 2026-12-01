// Delta v1.4 (MAN-06, OPR-06): короткая форма собственности на языке интерфейса — ТОО / ЖШС / LLP.
import { legalFormLabel, type LegalFormCode, type Locale } from "@imbc/contracts";
import { useLocale } from "use-intl";

/** Короткая форма на языке интерфейса или `null`, если форма не узнана. */
export function useLegalFormLabel(code: LegalFormCode | null | undefined): string | null {
  return legalFormLabel(code, useLocale() as Locale);
}

/** Подпись формы для нескольких строк списка: `label(code)`. */
export function useLegalFormLabels() {
  const locale = useLocale() as Locale;
  return (code: LegalFormCode | null | undefined) => legalFormLabel(code, locale);
}

