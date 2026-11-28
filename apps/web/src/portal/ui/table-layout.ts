/** Чистые помощники таблиц и списков: `F.table` (ширины колонок), `F.pageRows`, цикл направления сортировки. */

export type SortState = { id: string; dir: "asc" | "desc" };

/** Размеры страницы `F.pagination`; по умолчанию 20. */
export const PAGE_SIZES = [10, 20, 50, 100] as const;
export const DEFAULT_PAGE_SIZE = 20;

/** Встроенные профили ширин `F.table` по склеенным через «|» id колонок (включая «actions» у таблиц с меню строки). */
const PROFILES: Record<string, number[]> = {
  "name|classification|tnved|kpved|tier": [34, 26, 14, 14, 12],
  "subject|company|author|createdOn|status|actions": [30, 23, 15, 12, 14, 6],
  "name|query|period|format|status|actions": [27, 26, 16, 8, 11, 12],
  "date|name|format|count|status|actions": [12, 28, 8, 12, 12, 28],
};

/**
 * Ширины колонок в процентах, как в `F.table`: явные (или профильные) принимаются, только если их столько же,
 * сколько колонок, все положительны и в сумме дают 100; иначе — равные доли, остаток в последней колонке.
 */
export function tableWidths(columnIds: readonly string[], columnWidths?: readonly number[]): number[] {
  const count = columnIds.length;
  const candidate = columnWidths ?? PROFILES[columnIds.join("|")];
  const valid =
    Array.isArray(candidate) &&
    candidate.length === count &&
    candidate.every((n) => Number.isFinite(n) && n > 0) &&
    Math.abs(candidate.reduce((a, b) => a + b, 0) - 100) < 0.000001;
  if (valid) return [...candidate];
  const units = Math.floor(10000 / count);
  return columnIds.map((_, i) => (i === count - 1 ? 10000 - units * i : units) / 100);
}

/** `F.pageRows`: срез страницы; номер страницы прижимается к диапазону 1…число страниц. */
export function pageRows<T>(rows: T[], page: number, size: number): { rows: T[]; page: number } {
  const clamped = Math.max(1, Math.min(page || 1, Math.ceil(rows.length / size) || 1));
  return { rows: rows.slice((clamped - 1) * size, clamped * size), page: clamped };
}

/** Обработчики сортировки прототипа: тот же столбец — смена направления, новый — по возрастанию. */
export function nextSort(current: SortState | undefined, id: string): SortState {
  return { id, dir: current?.id === id ? (current.dir === "asc" ? "desc" : "asc") : "asc" };
}
