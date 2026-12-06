// Сортировка каталога OP-02 как в прототипе (`catalogueSortFields`, `catalogueSortSelect`, `catalogue-sort`): «Рекомендуемые»
// по умолчанию и шесть столбцов таблицы. Порядок считает сервер по проекции видимых профилей (решение владельца 06.12.2026).
import type { CatalogueFilters } from "@/lib/catalog-params";

export type CatalogueSort = CatalogueFilters["sort"];
export type CatalogueDirection = "asc" | "desc";
/** Столбец таблицы с сортировкой: ключ подписи `columns.*` и значение `sort` API. */
export type SortColumn = "name" | "region" | "product" | "verification" | "certificates" | "fresh";

/** Варианты списка «Сортировка: …» в порядке прототипа: «Рекомендуемые», затем столбцы таблицы. */
export const CATALOGUE_SORTS = [
  { value: "recommended", column: null },
  { value: "name", column: "name" },
  { value: "region", column: "region" },
  { value: "product", column: "product" },
  { value: "tier", column: "verification" },
  { value: "certificates", column: "certificates" },
  { value: "fresh", column: "fresh" },
] as const satisfies readonly { value: CatalogueSort; column: SortColumn | null }[];

/** Сортировка по столбцу; `verified_at` старых ссылок показывается как «Актуальность» (по убыванию, как раньше). */
export function sortColumn(sort: CatalogueSort): SortColumn | null {
  if (sort === "verified_at") return "fresh";
  return CATALOGUE_SORTS.find((item) => item.value === sort)?.column ?? null;
}

/** Направление: из адреса, иначе по возрастанию (`dir: 1` прототипа); `verified_at` — по убыванию. */
export function sortDirection(filters: Pick<CatalogueFilters, "sort" | "dir">): CatalogueDirection {
  return filters.dir ?? (filters.sort === "verified_at" ? "desc" : "asc");
}

/**
 * Нажатие на заголовок столбца (`catalogue-sort` прототипа): тот же столбец — направление меняется, другой — по возрастанию.
 * Выбор в списке (`catalogue-sort-select`): другой вариант — по возрастанию, тот же — направление прежнее.
 */
export function headerSort(filters: Pick<CatalogueFilters, "sort" | "dir">, sort: CatalogueSort): Pick<CatalogueFilters, "sort" | "dir"> {
  const same = sortColumn(filters.sort) !== null && sortColumn(filters.sort) === sortColumn(sort);
  if (!same) return { sort, dir: null };
  return { sort, dir: sortDirection(filters) === "asc" ? "desc" : null };
}

export function selectSort(filters: Pick<CatalogueFilters, "sort" | "dir">, sort: CatalogueSort): Pick<CatalogueFilters, "sort" | "dir"> {
  return sort === filters.sort ? { sort, dir: filters.dir } : { sort, dir: null };
}
