// Чистые функции над фильтрами каталога: счётчики для шторки и кнопки «Ещё фильтры», сотрудничество и «неактивные» (OPR-04, OPR-05).
import type { CatalogueFilters } from "@/lib/catalog-params";

/** Ключи, которые прячет кнопка «Ещё фильтры» (`catalogueAdvanced` прототипа). */
const ADVANCED_KEYS = [
  "tnved",
  "kpved",
  "oked",
  "worksWith",
  "work",
  "headcountMin",
  "headcountMax",
  "certValidUntil",
  "certAnyStatus",
  "unifiedRegister",
  "verifiedFrom",
  "verifiedTo",
  "updateStatus",
  "adata",
] as const satisfies readonly (keyof CatalogueFilters)[];

/** Ключи не про выбор: поиск, сортировка, страница и её размер. */
const NOT_COUNTED = new Set<keyof CatalogueFilters>(["q", "sort", "page", "pageSize", "agarStatus"]);

const isSet = (value: unknown) =>
  Array.isArray(value) ? value.length > 0 : value !== null && value !== undefined && value !== "";

/**
 * Ключи-массивы, которые считаются одним фильтром: актуальность задаёт один переключатель «Показать неактивные»
 * (в положении «выкл» он пишет `updateStatus=active,outdated`) или одно поле «Актуальность» (m8).
 */
const COUNTED_ONCE = new Set<keyof CatalogueFilters>(["updateStatus"]);

/**
 * Число выбранных значений: массивы — поштучно (актуальность — одним фильтром), скаляры — по одному;
 * `q`, `sort`, `page`, `pageSize` не считаются.
 */
export function catalogueFilterCount(filters: CatalogueFilters): number {
  let count = 0;
  for (const key of Object.keys(filters) as (keyof CatalogueFilters)[]) {
    if (NOT_COUNTED.has(key)) continue;
    const value = filters[key];
    if (Array.isArray(value)) count += COUNTED_ONCE.has(key) ? Math.min(value.length, 1) : value.length;
    else if (isSet(value)) count += 1;
  }
  return count;
}

/** Число заданных «дополнительных» фильтров: по одному на ключ, массив считается за один; равные границы «Даты проверки IMBC» — один фильтр. */
export function advancedCount(filters: CatalogueFilters): number {
  const count = ADVANCED_KEYS.filter((key) => isSet(filters[key])).length;
  return filters.verifiedFrom && filters.verifiedFrom === filters.verifiedTo ? count - 1 : count;
}

/** Пустые значения всех ключей выбора (без `q`, `sort`, `page`, `pageSize`): «Сбросить» шторки сохраняет поиск, сортировку и размер страницы. */
export const EMPTY_FILTERS = {
  register: null,
  profileStatus: [],
  region: [],
  group: [],
  type: [],
  cert: [],
  tier: [],
  productTier3: null,
  agarYear: null,
  agarStatus: null,
  surveyed: null,
  unifiedRegister: null,
  tnved: "",
  kpved: "",
  oked: [],
  worksWith: [],
  work: [],
  headcountMin: null,
  headcountMax: null,
  certValidUntil: "",
  certAnyStatus: null,
  verifiedFrom: "",
  verifiedTo: "",
  updateStatus: [],
  adata: null,
  assessment: [],
} satisfies Record<Exclude<keyof CatalogueFilters, "q" | "sort" | "page" | "pageSize">, unknown>;

/** «Сбросить доп. фильтры»: только ключи, которые прячет «Ещё фильтры». */
export const EMPTY_ADVANCED = Object.fromEntries(
  ADVANCED_KEYS.map((key) => [key, EMPTY_FILTERS[key]]),
) as Pick<typeof EMPTY_FILTERS, (typeof ADVANCED_KEYS)[number]>;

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
