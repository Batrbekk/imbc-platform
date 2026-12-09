// Чистые функции над фильтрами каталога: счётчики для шторки и кнопки «Ещё фильтры», сотрудничество и «неактивные» (OPR-04, OPR-05).
import { UPDATE_STATUSES } from "@imbc/contracts";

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
  "eondiris",
] as const satisfies readonly (keyof CatalogueFilters)[];

/** Ключи не про выбор: поиск, сортировка, страница и её размер. */
const NOT_COUNTED = new Set<keyof CatalogueFilters>(["q", "sort", "dir", "page", "pageSize", "agarStatus"]);

const isSet = (value: unknown) =>
  Array.isArray(value) ? value.length > 0 : value !== null && value !== undefined && value !== "";

/**
 * Число выбранных значений: массивы — поштучно, скаляры — по одному; `q`, `sort`, `page`, `pageSize` не считаются.
 * Актуальность — одним фильтром (m8): включённый «Показать неактивные» (P2-09) или набор старой ссылки.
 */
export function catalogueFilterCount(filters: CatalogueFilters,operator=false): number {
  let count = 0;
  for (const key of Object.keys(filters) as (keyof CatalogueFilters)[]) {
    if (NOT_COUNTED.has(key)) continue;
    const value = filters[key];
    if (key === "updateStatus") count += Number(operator ? filters.updateStatus.length>0 && !sameSet(filters.updateStatus,ALL_UPDATE_STATUSES) : catalogueInactiveShown(filters.updateStatus) || legacyUpdateStatus(filters.updateStatus));
    else if (Array.isArray(value)) count += value.length;
    else if (isSet(value)) count += 1;
  }
  return count;
}

/**
 * Число заданных «дополнительных» фильтров: по одному на ключ, массив считается за один; равные границы «Даты проверки IMBC» —
 * один фильтр. Актуальность — только набор из старой ссылки: положение переключателя «Показать неактивные» сюда не входит (P2-09).
 */
export function advancedCount(filters: CatalogueFilters): number {
  const count = ADVANCED_KEYS.filter((key) => (key === "updateStatus" ? legacyUpdateStatus(filters.updateStatus) : isSet(filters[key]))).length;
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
  eondiris: null,
  assessment: [],
} satisfies Record<Exclude<keyof CatalogueFilters, "q" | "sort" | "dir" | "page" | "pageSize">, unknown>;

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

/**
 * Подписка и выгрузка (`PortalExportSelection`): значения сервера — без фильтра по актуальности он отдаёт все статусы
 * (unresponsive, UPD-06), поэтому пустой набор — «неактивные показаны».
 */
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

/**
 * P2-09 (решение владельца 05.12.2026, как в прототипе: `state.showInactive = false`, `m.status !== 'unresponsive'`):
 * в адресе каталога и обзора «Показать неактивные» по умолчанию выключен и параметра нет — выборка без статуса
 * «Без ответа» (unresponsive, UPD-04). Включённый пишет все три статуса: `updateStatus=active,outdated,unresponsive`.
 * Другой набор — условие из старой ссылки («Актуальность данных» прежней панели): переключатель показывает, есть ли в нём
 * unresponsive, а само условие — чип «Другие условия выборки».
 */
export const ALL_UPDATE_STATUSES: CatalogueFilters["updateStatus"] = [...UPDATE_STATUSES];
const ACTIVE_ONLY: CatalogueFilters["updateStatus"] = ["active", "outdated"];
const sameSet = (left: readonly string[], right: readonly string[]) =>
  new Set(left).size === right.length && right.every((value) => left.includes(value));

/** Адрес каталога: переключатель включён, если в выборке есть unresponsive. */
export function catalogueInactiveShown(updateStatus: CatalogueFilters["updateStatus"]): boolean {
  return updateStatus.includes("unresponsive");
}

/**
 * Набор актуальности, который не задаётся переключателем: пришёл из старой ссылки или подписки. Прежнее «выкл»
 * (`active,outdated`) — то же, что положение по умолчанию, и условием не считается.
 */
export function legacyUpdateStatus(updateStatus: CatalogueFilters["updateStatus"]): boolean {
  return updateStatus.length > 0 && !sameSet(updateStatus, ALL_UPDATE_STATUSES) && !sameSet(updateStatus, ACTIVE_ONLY);
}

/** Щелчок по переключателю в адресе каталога: включение добавляет unresponsive, выключение снимает его. */
export function toggleCatalogueInactive(updateStatus: CatalogueFilters["updateStatus"], show: boolean): CatalogueFilters["updateStatus"] {
  if (show) {
    if (updateStatus.includes("unresponsive")) return updateStatus;
    return updateStatus.length === 0 || sameSet(updateStatus, ACTIVE_ONLY) ? [...ALL_UPDATE_STATUSES] : [...updateStatus, "unresponsive"];
  }
  const rest = updateStatus.filter((status) => status !== "unresponsive");
  return sameSet(rest, ACTIVE_ONLY) ? [] : rest;
}

/**
 * Запрос к API из адреса каталога (P2-09): без параметра — только активные и устаревшие (`active,outdated`), все три
 * статуса — без ограничения, как понимает сервер (`catalogFilterSchema`); остальное — как в адресе. Тот же набор уходит
 * в выгрузку и в новую подписку, поэтому они совпадают с выдачей.
 */
export function withActivityDefault<T extends Pick<CatalogueFilters, "updateStatus">>(filters: T): T {
  const { updateStatus } = filters;
  if (updateStatus.length === 0) return { ...filters, updateStatus: [...ACTIVE_ONLY] };
  if (sameSet(updateStatus, ALL_UPDATE_STATUSES)) return { ...filters, updateStatus: [] };
  return filters;
}
