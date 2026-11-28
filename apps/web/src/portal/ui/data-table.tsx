import type { ReactNode } from "react";
import { useTranslations } from "use-intl";

import { nextSort, type SortState, tableWidths } from "./table-layout";

const TD = "py-3.5 px-3.5"; // F.td
const TR = "hover:bg-slate-50/90 transition-colors"; // F.tr

export type DataTableColumn<Row> = {
  id: string;
  header: ReactNode;
  cell: (row: Row) => ReactNode;
  sortable?: boolean;
  className?: string;
};

/** `F.sortSvg`: стрелки сортировки; видимой остаётся та, что соответствует `direction`. */
export function SortGlyph({ direction = null, size = 12 }: { direction?: "asc" | "desc" | null; size?: number }) {
  return (
    <svg
      className="sort-glyph"
      data-direction={direction || ""}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <path
        className="sort-arrow sort-arrow-up"
        d="M5 13V3m-3 3 3-3 3 3"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        className="sort-arrow sort-arrow-down"
        d="M11 3v10m-3-3 3 3 3-3"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * `F.table`: карточка с таблицей. Колонка «Действия» (`F.rowActionsHeader`) добавляется, когда есть `rowActions`;
 * `footer` (обычно `Pagination`) лежит в карточке после прокручиваемой части.
 */
export function DataTable<Row>({
  columns,
  rows,
  rowKey,
  sort,
  onSort,
  rowActions,
  empty,
  columnWidths,
  footer,
}: {
  columns: DataTableColumn<Row>[];
  rows: Row[];
  rowKey: (row: Row) => string;
  sort?: SortState;
  onSort?: (sort: SortState) => void;
  rowActions?: (row: Row) => ReactNode;
  empty: ReactNode;
  columnWidths?: number[];
  footer?: ReactNode;
}) {
  const t = useTranslations("portal.ui");
  const ids = rowActions ? [...columns.map((c) => c.id), "actions"] : columns.map((c) => c.id);
  const widths = tableWidths(ids, columnWidths);
  return (
    <div className="imbc-card overflow-hidden">
      <div className="w-full overflow-x-auto thin-scroll">
        <table className="data-table w-full table-fixed border-collapse text-left">
          <colgroup>
            {widths.map((width, i) => (
              <col key={ids[i]} style={{ width: `${width}%` }} />
            ))}
          </colgroup>
          <thead>
            <tr className="border-b border-border bg-slate-50/80 text-[12px] font-medium text-slate-500">
              {columns.map((column) => {
                const active = sort?.id === column.id;
                const name = typeof column.header === "string" ? column.header : undefined;
                return (
                  <th
                    key={column.id}
                    scope="col"
                    className={`py-3 px-3.5 font-medium${column.className ? ` ${column.className}` : ""}`}
                    aria-sort={
                      column.sortable
                        ? active
                          ? sort.dir === "asc"
                            ? "ascending"
                            : "descending"
                          : "none"
                        : undefined
                    }
                  >
                    {column.sortable ? (
                      <button
                        type="button"
                        className="sort-header-button"
                        data-sort-active={active}
                        aria-label={name ? t("sortByColumn", { name }) : undefined}
                        title={name}
                        onClick={() => onSort?.(nextSort(sort, column.id))}
                      >
                        <span>{column.header}</span>
                        <SortGlyph direction={active ? sort.dir : null} />
                      </button>
                    ) : (
                      column.header
                    )}
                  </th>
                );
              })}
              {rowActions ? (
                <th scope="col" className="row-actions-cell">
                  {t("rowActions.heading")}
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-[13px] tabular-nums">
            {rows.length ? (
              rows.map((row) => (
                <tr key={rowKey(row)} className={TR}>
                  {columns.map((column) => (
                    <td key={column.id} className={column.className ? `${TD} ${column.className}` : TD}>
                      {column.cell(row)}
                    </td>
                  ))}
                  {rowActions ? <td className="row-actions-cell">{rowActions(row)}</td> : null}
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={ids.length}>{empty}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {footer}
    </div>
  );
}
