import type { ForecastWorkspaceQuery } from "@imbc/contracts";

/** A column of the approved forecast book `Consolidated_Actualized_Data(A-E).xlsx` (FC-05, FC-10). */
export type ForecastBookColumn =
  | "Commodity_group"
  | "KPVED_code"
  | "KPVED_name"
  | "TNVED_code"
  | "FPAL_code"
  | "Commodity_name"
  | "Sub_commodity_name"
  | "Full_Description"
  | "Unit_of_Measure"
  | "Total_Estimated_until_2031";

export type ForecastBookColumnConfig = {
  key: ForecastBookColumn;
  /** Server sort (`forecastWorkspaceSorts`); a column without it has a plain heading. */
  sort?: ForecastWorkspaceQuery["sort"];
  /** Minimum column width in CSS pixels. The fixed-layout table shares any extra space between its columns. */
  width: number;
  /** IMBC staff only: shown when the server sends the value (`fpalCode`), the manufacturer response has no key. */
  staffOnly?: true;
  /** Long text: three lines in the table and on a phone card, the full value on hover and in the item panel. */
  long?: true;
  /** Numbers: tabular figures, aligned right. */
  numeric?: true;
};

/**
 * Набор и порядок столбцов таблицы «Прогноз спроса» — порядок книги. Решение IMBC 04.12.2026: показывать все
 * столбцы книги, лишние убрать после показа — удалите строку здесь, и столбец уйдёт из таблицы, карточки на телефоне,
 * карточки позиции и списка сортировки. Подписи — `forecastGrid.<key>` (как в `fieldLabel`); FPAL — только
 * сотрудникам IMBC (решение IMBC 01.12.2026, сервер). Первый столбец списка закреплён при прокрутке.
 */
export const FORECAST_BOOK_COLUMNS: readonly ForecastBookColumnConfig[] = [
  { key: "Commodity_group", sort: "group", width: 102 },
  { key: "KPVED_code", sort: "kpved", width: 76 },
  { key: "KPVED_name", sort: "kpvedName", width: 122, long: true },
  { key: "TNVED_code", sort: "tnVed", width: 101 },
  { key: "FPAL_code", width: 72, staffOnly: true },
  { key: "Commodity_name", sort: "commodity", width: 111 },
  { key: "Sub_commodity_name", sort: "subcommodity", width: 131 },
  { key: "Full_Description", sort: "description", width: 124, long: true },
  { key: "Unit_of_Measure", sort: "unit", width: 62 },
  { key: "Total_Estimated_until_2031", sort: "quantity", width: 88, numeric: true },
];
