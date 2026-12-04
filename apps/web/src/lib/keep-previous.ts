import type { QueryKey } from "@tanstack/react-query";

/**
 * Общее правило загрузки портала (замечания IMBC 03.12.2026): пока грузится новый фильтр, страница или сортировка,
 * на экране остаётся прежний результат того же владельца — `keepPreviousData` TanStack Query, ограниченный префиксом
 * ключа. Другой префикс (другая учётная запись, подтверждение сеанса, запись) прежние данные не наследует: поэтому это не
 * умолчание `QueryClient`, а явный выбор у списков, таблиц и сводок.
 *
 * `prefix` — начало ключа, общее для всех вариантов одного списка, например `["catalog", identity, proof]`.
 */
export function keepPreviousWithin(prefix: QueryKey) {
  return <T>(previous: T | undefined, query: { queryKey: QueryKey } | undefined): T | undefined =>
    query && prefix.every((part, index) => Object.is(query.queryKey[index], part)) ? previous : undefined;
}

/** Уже показанное содержимое обновляется в фоне: прежний результат на месте, идёт запрос. */
export function isRefreshing(result: { isPlaceholderData: boolean; isFetching: boolean; isPending: boolean }) {
  return result.isPlaceholderData || (result.isFetching && !result.isPending);
}
