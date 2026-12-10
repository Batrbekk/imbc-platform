import { compareLabels } from "@/i18n/format";

// Чистые функции и типы состояния фильтров: `F.state[scope]`, `F.hasFilters`, `F.periodActive`, `F.sortedOptions`.

export type ChoiceOption = { value: string | number; label: string; disabled?: boolean };

/** `F.sortedOptions`: подпись содержит запрос (без учёта регистра), порядок — по подписи с числами как числами. */
export function sortedOptions<T extends { label: string }>(options: readonly T[], locale: string, query = "", sortByLabel = true): T[] {
  const search = query.trim().toLocaleLowerCase(locale);
  const matches = options.filter((option) => !search || option.label.toLocaleLowerCase(locale).includes(search));
  if (!sortByLabel) return matches;
  const compare = compareLabels(locale);
  return matches.sort((a, b) => compare(a.label, b.label));
}

export type FilterValue = string | number;
export type FilterOption = {
  value: FilterValue;
  label: string;
  /** Число справа от варианта (`renderOp01RegionOptions`: `r.count`) — сколько видимых профилей или позиций он отбирает. */
  count?: number;
  /** A known empty option cannot be added, but an existing selection remains removable. */
  disabled?: boolean;
  /** Вторая строка под подписью (`renderOp01GroupOptions`: `g.caption`). */
  hint?: string;
  /** Цветная точка перед подписью (`g.color`). */
  color?: string;
};

/** Состояние фильтров области (`F.state[scope]`): то, что читают `hasFilters`, `periodActive` и чипы. */
export type FilterState = {
  q?: string;
  code?: string | boolean;
  include?: string | boolean;
  /** Выбранные значения по ключу фильтра. */
  filters?: Record<string, FilterValue[]>;
  advanced?: Record<string, string>;
  from?: string;
  to?: string;
  defaultPeriod?: { from: string; to: string };
};

/** `F.periodActive`: период отличается от умолчания (или задан, если умолчания нет). */
export function periodActive(state: Pick<FilterState, "from" | "to" | "defaultPeriod">): boolean {
  return state.defaultPeriod
    ? state.from !== state.defaultPeriod.from || state.to !== state.defaultPeriod.to
    : Boolean(state.from || state.to);
}

/** `F.hasFilters`. */
export function hasFilters(state: FilterState | undefined): boolean {
  return Boolean(
    state &&
    (String(state.q ?? "").trim() ||
      state.code ||
      state.include ||
      Object.values(state.filters ?? {}).some((values) => values.length) ||
      Object.values(state.advanced ?? {}).some((value) => value !== "" && value !== "any") ||
      periodActive(state)),
  );
}
