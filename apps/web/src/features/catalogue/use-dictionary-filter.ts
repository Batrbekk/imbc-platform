// Фильтр по справочнику с поиском на сервере (товарный вид, ОКЭД): варианты, состояние поиска и выбранные коды вне страницы выдачи (OPR-04).
// Перенос прежнего `CatalogDictionaryPick` (выбор из справочника): запрос, задержка 250 мс, подписи состояний.
import { COMMODITY_GROUPS, catalogCommodityTypesSchema, type DictionaryChoicesPage } from "@imbc/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "use-intl";

import { keepPreviousWithin } from "@/lib/keep-previous";

import { type CatalogAuthority, currentAuthority, readCatalog, useSessionSettled } from "@/features/catalog-downloads/session-proof";
import type { FilterOption } from "@/portal/ui/filter-state";

// The chart and catalogue group every type outside A–E with positions that have no type.
const groupValue=(code:string|null|undefined) => COMMODITY_GROUPS.find(g=>g===code)??"none";

export type DictionaryFilter = {
  options: FilterOption[];
  /** `undefined`, когда варианты загружены, поиск не нужен и список не обрезан. */
  status: string | undefined;
  query: { value: string; onChange: (query: string) => void };
  /** Группа A–E уже встречавшегося товарного вида (`parentCode`), иначе `undefined`. */
  groupOf: (code: string) => string | null | undefined;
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
  groups = [],
  offered = false,
}: {
  authority: CatalogAuthority;
  kind: "commodity_type" | "oked";
  selected: readonly string[];
  enabled: boolean;
  /** Замечание 5 от 03.12.2026: при выбранной группе A–E — только товарные виды этой группы. */
  groups?: readonly string[];
  /**
   * Замечание 7 от 03.12.2026: только виды, которые предлагает видимый каталог (правило прототипа `unique(companies…type)`;
   * выведенных значений справочника API не отдаёт). Не ответил — список справочника, как раньше.
   */
  offered?: boolean;
}): DictionaryFilter {
  const t = useTranslations("catalog.filters");
  const locale = useLocale();
  const client = useQueryClient();
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [seen, setSeen] = useState<Record<string, string>>({});
  const [parents, setParents] = useState<Record<string, string | null>>({});
  const settled = useSessionSettled(client);
  const catalogue = useQuery({
    queryKey: ["catalog", authority.identity, "commodity-types"],
    enabled: enabled && offered && kind === "commodity_type" && settled,
    staleTime: 5 * 60_000,
    gcTime: 10 * 60_000,
    retry: false,
    queryFn: async ({ signal }) =>
      new Set(catalogCommodityTypesSchema.parse(
        await readCatalog(client, currentAuthority(client, authority.identity), "/v1/catalog/commodity-types", signal),
      ).codes),
  });
  useEffect(() => {
    const id = window.setTimeout(() => setTerm(search.trim()), 250);
    return () => window.clearTimeout(id);
  }, [search]);
  const choices = useQuery({
    // Не зависит от ревизии Me (замечания IMBC 03.12.2026): новое слово поиска показывает прежние варианты до ответа.
    queryKey: ["catalog", authority.identity, "dictionary", kind, locale, term],
    enabled: enabled && settled,
    staleTime: 5 * 60_000,
    placeholderData: keepPreviousWithin(["catalog", authority.identity, "dictionary", kind, locale]),
    queryFn: ({ signal }) =>
      readCatalog<DictionaryChoicesPage>(
        client,
        currentAuthority(client, authority.identity),
        `/v1/dictionaries/${kind}/choices?${new URLSearchParams({ lang: locale, q: term, pageSize: "100" })}`,
        signal,
      ),
  });
  const page = choices.isError ? undefined : choices.data;
  const used = catalogue.isSuccess ? catalogue.data : undefined;
  const items = (page?.items ?? []).filter((item) =>
    (!used || used.has(item.code)) && (!groups.length || groups.includes(groupValue(item.parentCode))));
  const unknownParents = (page?.items ?? []).filter((item) => !(item.code in parents));
  if (unknownParents.length)
    setParents({ ...parents, ...Object.fromEntries(unknownParents.map((item) => [item.code, item.parentCode ?? null])) });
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
      : // P1-№9, SYS-02: нет совпадений — общее «Ничего не найдено» панели (`portal.ui.nothingFound`), как у всех списков с поиском.
        items.length && page && page.total > page.items.length
          ? t("choicesMore")
          : undefined;
  return { options, status, query: { value: search, onChange: setSearch }, groupOf: (code) => code in parents ? groupValue(parents[code]) : undefined };
}
