import { useCallback } from "react";
import { useTranslations } from "use-intl";
import { useFormat } from "@/i18n/format";
import { CHECK_NAME_KEYS } from "./check-name-keys";

/** Same normalisation as the API catalogue lookup (`titleKey` in due-diligence/catalog.ts). */
const titleKey = (title: string) => title.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();

/** B-22: localized Adata check title by its stable canonical key; an unknown title is shown exactly as received. */
export function useCheckName() {
  const t = useTranslations("diligence.checkNames");
  return useCallback(
    (title: string) => {
      const key = titleKey(title),
        known = CHECK_NAME_KEYS[key];
      if (known) return t(known);
      const year = /^tax payments — (\d{4})$/u.exec(key)?.[1];
      return year ? t("taxPayments", { year }) : title;
    },
    [t],
  );
}

const decimal = /^-?\d+(?:\.\d+)?$/u;
const text = (value: unknown): value is string => typeof value === "string" && decimal.test(value);

/**
 * SYS-07: значение строки Adata человекочитаемо — `true`/`false` словами, числа и суммы через форматтер, счётчики
 * судебных дел и налоговые суммы по полям. Иной текст источника («низкая», налоговый режим) показывается как есть.
 */
export function useAdataValue() {
  const t = useTranslations("diligence.values"),
    format = useFormat();
  return useCallback(
    (value: string) => {
      if (value === "true") return t("yes");
      if (value === "false") return t("no");
      if (decimal.test(value)) return format.decimal(value);
      if (!value.startsWith("{")) return value;
      let parsed: unknown;
      try {
        parsed = JSON.parse(value);
      } catch {
        return value;
      }
      const row = parsed as Record<string, unknown>;
      if (["civil", "criminal", "administrative", "appk"].every((key) => text(row[key])))
        return t("courtCases", {
          civil: format.decimal(row.civil as string),
          criminal: format.decimal(row.criminal as string),
          administrative: format.decimal(row.administrative as string),
          appk: format.decimal(row.appk as string),
        });
      if (["tax", "payroll", "total"].every((key) => row[key] === null || text(row[key]))) {
        const money = (key: string) => (row[key] === null ? t("unknown") : t("money", { value: format.decimal(row[key] as string) }));
        return t("taxPayments", { tax: money("tax"), payroll: money("payroll"), total: money("total") });
      }
      return value;
    },
    [t, format],
  );
}
