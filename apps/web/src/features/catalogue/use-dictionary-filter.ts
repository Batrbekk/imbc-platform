// Фильтр по справочнику с поиском на сервере (товарный вид, ОКЭД): варианты, состояние поиска и выбранные коды вне страницы выдачи (OPR-04).
// Перенос прежнего `CatalogDictionaryPick` (выбор из справочника): запрос, задержка 250 мс, подписи состояний.
import type { DictionaryChoicesPage } from "@imbc/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "use-intl";

import { type CatalogAuthority, readCatalog } from "@/features/catalog-downloads/session-proof";
import type { FilterOption } from "@/portal/ui/filter-state";

export type DictionaryFilter = {
  options: FilterOption[];
  /** `undefined`, когда варианты загружены, поиск не нужен и список не обрезан. */
  status: string | undefined;
  query: { value: string; onChange: (query: string) => void };
};

/**
 * `selected` — коды из адреса: остаются в списке и снимаются, даже если справочник их не отдаёт (запись выведена
 * или не попала на страницу поиска). Подпись такого кода — имя, которое уже встречалось в ответах, иначе сам код.
 */
export function useDictionaryFilter({
  authority,
  kind,
  selected,
  enabled,
}: {
  authority: CatalogAuthority;
  kind: "commodity_type" | "oked";
  selected: readonly string[];
  enabled: boolean;
}): DictionaryFilter {
  const t = useTranslations("catalog.filters");
  const locale = useLocale();
  const client = useQueryClient();
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [seen, setSeen] = useState<Record<string, string>>({});
  useEffect(() => {
    const id = window.setTimeout(() => setTerm(search.trim()), 250);
    return () => window.clearTimeout(id);
  }, [search]);
  const choices = useQuery({
    queryKey: ["catalog", authority.identity, authority.proof, "dictionary", kind, locale, term],
    enabled,
    gcTime: 0,
    queryFn: ({ signal }) =>
      readCatalog<DictionaryChoicesPage>(
        client,
        authority,
        `/v1/dictionaries/${kind}/choices?${new URLSearchParams({ lang: locale, q: term, pageSize: "100" })}`,
        signal,
      ),
  });
  const page = choices.isError ? undefined : choices.data;
  const items = page?.items ?? [];
  // Имена уже полученных кодов запоминаем: выбранный код остаётся подписанным и после смены поискового слова.
  const fresh = items.filter((item) => seen[`${locale}:${item.code}`] !== item.name);
  if (fresh.length)
    setSeen({ ...seen, ...Object.fromEntries(fresh.map((item) => [`${locale}:${item.code}`, item.name])) });
  const options: FilterOption[] = [
    ...items.map((item) => ({ value: item.code, label: item.name })),
    ...selected
      .filter((code) => !items.some((item) => item.code === code))
      .map((code) => ({ value: code, label: seen[`${locale}:${code}`] ?? code })),
  ];
  const status = choices.isError
    ? t("choicesError")
    : choices.isFetching
      ? t("choicesLoading")
      : !items.length
        ? t("choicesEmpty")
        : page && page.total > items.length
          ? t("choicesMore")
          : undefined;
  return { options, status, query: { value: search, onChange: setSearch } };
}
