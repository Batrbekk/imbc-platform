import { entryDisplayName, type DictionaryChoicesPage, type MainInformationRead } from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { createContext, useContext } from "react";
import { useLocale, useTranslations } from "use-intl";
import { api } from "@/lib/api";

export const fieldId = (path: string) => `profile-${path.replaceAll(".", "-")}`;
export const ProfileFieldPrefix = createContext("");

export function useProfileFieldId() {
  const prefix = useContext(ProfileFieldPrefix);
  return prefix ? (path: string) => `${prefix}-${fieldId(path)}` : fieldId;
}
export function useFieldMessage(code: string | undefined) {
  const t = useTranslations("profileEditor");
  const known = [
    "required",
    "duplicate_email",
    "duplicate_phone",
    "multiple_focal_points",
    "phone_format",
    "company_phone_format",
    "email_format",
    "website_format",
    "reference_invalid",
    "reference_retired",
    "site_in_use",
    "site_invalid",
    "duplicate_site",
    "text_format",
    "nonresident_exceeds_total", "citizen_exceeds_total", "noncitizen_exceeds_total", "duplicate_file", "duplicate_document", "custom_name_not_allowed",
    "file_invalid", "identity_invalid", "duplicate_certificate", "date_range_invalid",
    "absence_fields_not_empty", "absence_not_allowed", "absence_conflict", "certificate_in_use", "decimal_format", "decimal_precision", "percent_range", "duplicate_product", "duplicate_reference",
    "product_source_locked", "product_in_use", "certificate_invalid", "product_invalid",
    "commodity_type_ungrouped",
    // SYS-06 (A-17, A-18, A-31): пустая запись и обязательные поля окна записи — точная причина под полем.
    "empty_entry", "field_required", "contact_name_required", "contact_method_required", "site_region_required", "site_location_required",
    "product_name_ru_required", "product_name_en_required", "equipment_name_required",
    // Решение владельца 06.12.2026: «Производство» обязательно — хотя бы одна фотография (MAN-41).
    "production_photo_required",
  ];
  return code ? t(`errors.${known.includes(code) ? code : "validation"}`) : null;
}
export function useProfileChoices(
  kind: "region" | "contact_role" | "document_type" | "certificate_type",
  selected: readonly (MainInformationRead["selectedRegions"][number] & { customNameAllowed?: boolean })[] = [],
  /** `false` — замороженная редакция (проверка анкеты, REV-05): только сохранённые подписи, без запроса справочника. */
  enabled = true,
) {
  const locale = useLocale() as "kk" | "ru" | "en";
  const query = useQuery({
    enabled,
    queryKey: ["profile", "choices", kind, locale],
    queryFn: async () => {
      const first = await api<DictionaryChoicesPage>(`/v1/dictionaries/${kind}/choices?lang=${locale}&pageSize=100`);
      const items = new Map(first.items.map((item) => [item.id, item]));
      for (let page = 2; items.size < first.total; page++) {
        const next = await api<DictionaryChoicesPage>(`/v1/dictionaries/${kind}/choices?lang=${locale}&pageSize=100&page=${page}`);
        const before = items.size;
        for (const item of next.items) items.set(item.id, item);
        if (items.size === before) break;
      }
      return { ...first, items: [...items.values()] };
    },
  });
  const choices = (query.data?.items ?? []).map((item) => ({ value: item.id, label: item.name, code: item.code,
    customNameAllowed: item.customNameAllowed ?? false, disabled: false }));
  for (const item of selected)
    if (!choices.some((choice) => choice.value === item.id))
      choices.push({ value: item.id, label: entryDisplayName(item.names, locale, item.code), code: item.code,
        customNameAllowed: item.customNameAllowed ?? false, disabled: true });
  return { ...query, choices };
}

/**
 * SYS-06: обязательные поля окна записи. `checks` — `[поле, значение, код ошибки]`; пустое значение (null, пустая
 * строка, пробелы, пустой список) даёт ошибку `${prefix}.${поле}` с кодом. Порядок — порядок полей в окне.
 */
export function requiredErrors(
  prefix: string,
  checks: readonly (readonly [field: string, value: unknown, code: string])[],
): Record<string, string> {
  const blank = (value: unknown) =>
    value === null || value === undefined || (typeof value === "string" && !value.trim()) || (Array.isArray(value) && !value.length);
  return Object.fromEntries(checks.filter(([, value]) => blank(value)).map(([field, , code]) => [`${prefix}.${field}`, code]));
}

export function moveRow<T>(rows: readonly T[], from: number, to: number): T[] {
  const copy = [...rows];
  if (from < 0 || from >= copy.length || to < 0 || to >= copy.length) return copy;
  const [item] = copy.splice(from, 1);
  if (item !== undefined) copy.splice(to, 0, item);
  return copy;
}

/**
 * P2-08, MAN-11: «Город и адрес площадки» — одно поле, как в спецификации прототипа и DBML аналитика
 * (`company_sites.address`). База хранит город и адрес раздельно (`production_site.city`, `.address`), поэтому:
 * - площадка без правки показывает оба столбца одной строкой «город, адрес» и сохраняется как есть;
 * - после правки поля вся введённая строка пишется в `address`, `city` очищается: город теперь внутри строки,
 *   ни одна часть введённого не теряется и не угадывается разбором;
 * - площадка из импорта только с регионом открывается с пустым полем.
 */
export function siteLocation(site: { city: string | null; address: string | null }): string {
  return [site.city, site.address].filter(Boolean).join(", ");
}

