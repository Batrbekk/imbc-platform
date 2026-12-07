// Подписи регионов и типов сертификатов в выдаче каталога из справочников (OPR-06). Код региона данными не показывается
// (SYS-07): пока справочники грузятся, строк нет (скелет таблицы); региона, которого нет в справочнике, — «—».
// Тип сертификата без записи справочника подписан своим кодом (`ST-KZ`, `ISO 9001` — читаемые обозначения).
import { CATALOG_OVERVIEW_ROSTER_HEADER, CATALOG_REGION_UNSPECIFIED, can, type Dashboard, type DictionaryChoicesPage, type Role } from "@imbc/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocale, useTranslations } from "use-intl";

import { type CatalogAuthority, currentAuthority, readCatalog } from "@/features/catalog-downloads/session-proof";
import { withStKzChoice } from "./certificate-filter";
import { withoutEditorHint } from "@/lib/reference-label";
import type { FilterOption } from "@/portal/ui/filter-state";

export type CatalogueLabels = {
  /** Подпись региона; `""` — подписи нет (код не показывается, SYS-07). */
  region(code: string): string;
  certificate(code: string): string;
  /** Справочники регионов и сертификатов ответили (или отказали): строки можно показывать без кодов. */
  ready: boolean;
  regionOptions: FilterOption[];
  certificateOptions: FilterOption[];
};

function useDictionary(authority: CatalogAuthority, code: "region" | "certificate_type", enabled: boolean) {
  const client = useQueryClient();
  const locale = useLocale();
  return useQuery({
    // Справочные подписи не зависят от ревизии Me: перепроверка сеанса (каждый возврат во вкладку) их не перечитывает и не
    // стирает (замечания IMBC 03.12.2026). Чтение подтверждает текущий сеанс в момент запроса.
    queryKey: ["catalog", authority.identity, "dictionary", code, locale],
    queryFn: ({ signal }) =>
      readCatalog<DictionaryChoicesPage>(
        client,
        currentAuthority(client, authority.identity),
        `/v1/dictionaries/${code}/choices?${new URLSearchParams({ lang: locale, q: "", pageSize: "100" })}`,
        signal,
      ),
    select: (page): FilterOption[] => page.items.map((item) => ({ value: item.code, label: withoutEditorHint(item.name) })),
    enabled,
    staleTime: 5 * 60_000,
  });
}

/**
 * Названия регионов — только из справочника `region` (сверка с прототипом 07.12.2026): каталог, «Обзор», подписки и
 * выгрузки показывают одно и то же название на языке читателя. `undefined` — справочник ещё не ответил или кода в нём нет.
 */
export function useRegionNames(authority: CatalogAuthority, enabled = true) {
  const regions = useDictionary(authority, "region", enabled);
  const entries = regions.isError ? [] : (regions.data ?? []);
  return { name: (code: string) => entries.find((entry) => entry.value === code)?.label, ready: !regions.isPending || regions.isError };
}

/**
 * Справочники `region` и `certificate_type` через `readCatalog` (тот же заголовок и подтверждение сеанса, что у поиска).
 * Варианты региона — коды из дашборда (как раньше, ADM-08) с подписями справочника; у роли без `dashboard.read`
 * (эксперт) — все записи справочника. `enabled` — сеанс подтверждён.
 */
export function useCatalogueLabels(authority: CatalogAuthority, role: Role, enabled = true): CatalogueLabels {
  const client = useQueryClient();
  const regions = useDictionary(authority, "region", enabled);
  const certificates = useDictionary(authority, "certificate_type", enabled);
  const dashboard = useQuery({
    queryKey: ["catalog", authority.identity, "regions"],
    // The observer may read this measure only for the published register in its overview.
    queryFn: ({ signal }) => readCatalog<Dashboard>(
      client, currentAuthority(client, authority.identity),
      role === "observer" ? "/v1/dashboard/overview?register=published" : "/v1/dashboard", signal,
      role === "observer" ? { headers: { [CATALOG_OVERVIEW_ROSTER_HEADER]: "omit" } } : undefined,
    ),
    // Прототип: «Регион не указан» — среди вариантов, если такие компании есть в видимом каталоге (OPR-02).
    select: (d) => [...d.byRegion.map((r) => r.region).sort(), ...(d.unknownRegionCount ? [CATALOG_REGION_UNSPECIFIED] : [])],
    enabled: enabled && Boolean(can(role, "dashboard.read")),
    staleTime: 5 * 60_000,
  });

  const regionEntries = regions.isError ? [] : (regions.data ?? []);
  const certificateEntries = certificates.isError ? [] : (certificates.data ?? []);
  const t = useTranslations("portal.catalogue");
  const unspecified = t("regionUnspecified");
  const nameOf = (entries: FilterOption[], code: string) =>
    code === CATALOG_REGION_UNSPECIFIED && entries === regionEntries ? unspecified : (entries.find((entry) => entry.value === code)?.label ?? code);
  // В строке выдачи — только подпись: без неё значение пустое, а не код (SYS-07). Варианты фильтра оставляют код, чтобы
  // выбранное значение старой ссылки можно было снять (OPR-04).
  const shownName = (entries: FilterOption[], code: string) => entries.find((entry) => entry.value === code)?.label ?? "";
  const regionCodes = can(role, "dashboard.read")
    ? dashboard.isError
      ? []
      : (dashboard.data ?? [])
    : regionEntries.map((entry) => String(entry.value));
  return {
    region: (code) => shownName(regionEntries, code),
    certificate: (code) => nameOf(certificateEntries, code),
    ready: !enabled || (!regions.isPending && !certificates.isPending),
    regionOptions: regionCodes.map((code) => ({ value: code, label: nameOf(regionEntries, code) })),
    certificateOptions: withStKzChoice(certificateEntries, t("stKzCertificate")),
  };
}
