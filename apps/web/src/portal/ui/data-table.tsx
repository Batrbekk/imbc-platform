import type { ButtonHTMLAttributes, KeyboardEvent, MouseEvent, ReactNode } from "react";
import { useTranslations } from "use-intl";

import { Icon } from "./icon";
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

/** `F.rowMenuButton`: кнопка «⋯» меню строки; само меню — отдельный компонент. Остальные атрибуты (в т. ч. `ref`) — на кнопку. */
export function RowMenuButton({
  name,
  expanded = false,
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className" | "children" | "aria-expanded"> & {
  name: string;
  expanded?: boolean;
  ref?: React.Ref<HTMLButtonElement>;
}) {
  const t = useTranslations("portal.ui.rowActions");
  const label = t("forRow", { name });
  return (
    <button
      type="button"
      {...rest}
      className="button button--ghost row-menu-trigger"
      data-row-menu=""
      aria-haspopup="menu"
      aria-expanded={expanded}
      aria-label={label}
      title={label}
    >
      <Icon name="dots-three" />
    </button>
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
  onRowClick,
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
  onRowClick?: (row: Row) => void;
  empty: ReactNode;
  columnWidths?: number[];
  footer?: ReactNode;
}) {
  const t = useTranslations("portal.ui");
  const ids = rowActions ? [...columns.map((c) => c.id), "actions"] : columns.map((c) => c.id);
  const widths = tableWidths(ids, columnWidths);
  const click = (row: Row) => (event: MouseEvent<HTMLTableRowElement>) => {
    if (!(event.target as HTMLElement).closest("button, a, input, select, textarea")) onRowClick?.(row);
  };
  const key = (row: Row) => (event: KeyboardEvent<HTMLTableRowElement>) => {
    if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      onRowClick?.(row);
    }
  };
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
                <tr
                  key={rowKey(row)}
                  className={TR}
                  {...(onRowClick ? { tabIndex: 0, onClick: click(row), onKeyDown: key(row) } : {})}
                >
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
