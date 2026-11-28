import { type DateInput, NO_DATE, useFormat } from "@/i18n/format";
import { useTranslations } from "use-intl";

/**
 * `F.date` и `F.num` прототипа поверх общего форматирования (LANG-04, DATA-08):
 * дата цифрами dd.MM.yyyy, при отсутствии даты — «Не указано» (`portal.ui.notSpecified`).
 */
export function usePortalFormat(): { date(value: DateInput): string; number(value: number): string } {
  const format = useFormat();
  const t = useTranslations("portal.ui");
  return {
    date: (value) => {
      const text = format.dateNumeric(value);
      return text === NO_DATE ? t("notSpecified") : text;
    },
    number: format.number,
  };
}
