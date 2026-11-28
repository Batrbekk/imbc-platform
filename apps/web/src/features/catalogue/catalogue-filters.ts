// Чистые функции над фильтрами каталога: счётчики для шторки и кнопки «Ещё фильтры», сотрудничество и «неактивные» (OPR-04, OPR-05).
import type { CatalogueFilters } from "@/lib/catalog-params";

/** Ключи, которые прячет кнопка «Ещё фильтры» (`catalogueAdvanced` прототипа). */
const ADVANCED_KEYS = [
  "tnved",
  "kpved",
  "oked",
  "worksWith",
  "headcountMin",
  "headcountMax",
  "certValidUntil",
  "certAnyStatus",
  "unifiedRegister",
  "verifiedFrom",
  "verifiedTo",
  "updateStatus",
] as const satisfies readonly (keyof CatalogueFilters)[];

/** Ключи не про выбор: поиск, сортировка, страница и её размер. */
const NOT_COUNTED = new Set<keyof CatalogueFilters>(["q", "sort", "page", "pageSize"]);

const isSet = (value: unknown) =>
  Array.isArray(value) ? value.length > 0 : value !== null && value !== undefined && value !== "";

/** Число выбранных значений: массивы — поштучно, скаляры — по одному; `q`, `sort`, `page`, `pageSize` не считаются. */
export function catalogueFilterCount(filters: CatalogueFilters): number {
  let count = 0;
  for (const key of Object.keys(filters) as (keyof CatalogueFilters)[]) {
    if (NOT_COUNTED.has(key)) continue;
    const value = filters[key];
    if (Array.isArray(value)) count += value.length;
    else if (isSet(value)) count += 1;
  }
  return count;
}

/** Число заданных «дополнительных» фильтров: по одному на ключ, массив считается за один. */
export function advancedCount(filters: CatalogueFilters): number {
  return ADVANCED_KEYS.filter((key) => isSet(filters[key])).length;
}

const HAS = ["1", "2", "3"] as const;

/** Сотрудничество с операторами: пусто — «любое», `0` — «нет», `1…3` — «есть»; другой набор из ссылки — без выбора. */
export function cooperationOf(worksWith: CatalogueFilters["worksWith"]): "any" | "has" | "no" | "" {
  if (worksWith.length === 0) return "any";
  const set = new Set(worksWith);
  if (set.size === 1 && set.has("0")) return "no";
  if (set.size === HAS.length && HAS.every((value) => set.has(value))) return "has";
  return "";
}

export function worksWithFor(value: "any" | "has" | "no"): CatalogueFilters["worksWith"] {
  return value === "no" ? ["0"] : value === "has" ? [...HAS] : [];
}

/** «Показать неактивные» (unresponsive, UPD-06): без фильтра по актуальности сервер отдаёт все статусы. */
export function inactiveShown(updateStatus: CatalogueFilters["updateStatus"]): boolean {
  return updateStatus.length === 0 || updateStatus.includes("unresponsive");
}

export function toggleInactive(updateStatus: CatalogueFilters["updateStatus"], show: boolean): CatalogueFilters["updateStatus"] {
  if (show) {
    if (updateStatus.length === 0 || updateStatus.includes("unresponsive")) return updateStatus;
    const next = [...updateStatus, "unresponsive" as const];
    return next.length === 3 ? [] : next;
  }
  const rest = updateStatus.filter((status) => status !== "unresponsive");
  return rest.length ? rest : ["active", "outdated"];
}
