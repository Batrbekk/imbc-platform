// Подписи регионов и типов сертификатов в выдаче каталога из справочников (OPR-06). Неизвестный код подписывается самим кодом.
import { can, type Dashboard, type DictionaryChoicesPage, type Role } from "@imbc/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocale } from "use-intl";

import { type CatalogAuthority, currentAuthority, readCatalog } from "@/features/catalog-downloads/session-proof";
import { withoutEditorHint } from "@/lib/reference-label";
import type { FilterOption } from "@/portal/ui/filter-state";

export type CatalogueLabels = {
  region(code: string): string;
  certificate(code: string): string;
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
    queryFn: ({ signal }) => readCatalog<Dashboard>(client, currentAuthority(client, authority.identity), "/v1/dashboard", signal),
    select: (d) => d.byRegion.map((r) => r.region).sort(),
    enabled: enabled && Boolean(can(role, "dashboard.read")),
    staleTime: 5 * 60_000,
  });

  const regionEntries = regions.isError ? [] : (regions.data ?? []);
  const certificateEntries = certificates.isError ? [] : (certificates.data ?? []);
  const nameOf = (entries: FilterOption[], code: string) =>
    entries.find((entry) => entry.value === code)?.label ?? code;
  const regionCodes = can(role, "dashboard.read")
    ? dashboard.isError
      ? []
      : (dashboard.data ?? [])
    : regionEntries.map((entry) => String(entry.value));
  return {
    region: (code) => nameOf(regionEntries, code),
    certificate: (code) => nameOf(certificateEntries, code),
    regionOptions: regionCodes.map((code) => ({ value: code, label: nameOf(regionEntries, code) })),
    certificateOptions: certificateEntries,
  };
}
