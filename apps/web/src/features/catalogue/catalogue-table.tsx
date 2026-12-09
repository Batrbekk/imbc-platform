// Результаты каталога (OP-02): таблица `catalogueSortableTable` + `catalogueTable`, на телефоне — карточки (OPR-06, OPR-08, NFR-14).
import type { CatalogPage, InternalCatalogPage, Role } from "@imbc/contracts";
import { useTranslations } from "use-intl";

import type { CatalogueFilters } from "@/lib/catalog-params";
import { EmptyFiltered } from "@/portal/ui/empty-state";
import { ErrorState } from "@/portal/ui/error-state";
import { SortGlyph } from "@/portal/ui/data-table";
import { MobileCardEmpty, MobileCardList, MobileCardSkeleton } from "@/portal/ui/mobile-cards";
import { Pagination } from "@/portal/ui/pagination";
import { SkeletonCards, SkeletonTable } from "@/portal/ui/skeleton";
import { useSmallScreen } from "@/portal/ui/use-small-screen";

import { CatalogueCard, CatalogueGridCard, CatalogueRowCells } from "./catalogue-cells";
import type { CatalogueLabels } from "./catalogue-labels";
import { headerSort, sortColumn, sortDirection } from "./catalogue-sort";
import type { CatalogueView } from "./catalogue-view-switch";

export type CatalogueTableProps = {
  view: CatalogueView;
  /** `undefined` — загрузка. */
  data: CatalogPage | InternalCatalogPage | undefined;
  error: boolean;
  onRetry: () => void;
  /** `location.search` страницы: «Назад» из профиля вернёт эти фильтры. */
  search: string;
  labels: CatalogueLabels;
  role: Role;
  sort: Pick<CatalogueFilters, "sort" | "dir">;
  onSort: (sort: Pick<CatalogueFilters, "sort" | "dir">) => void;
  page: number;
  pageSize: 10 | 20 | 50 | 100;
  onPage: (page: number) => void;
  onPageSize: (size: 10 | 20 | 50 | 100) => void;
  onReset: () => void;
  /** Идёт повторный запрос: карточка таблицы бледнеет (на самой карточке — она должна остаться соседом `.catalogue-list-controls`). */
  busy?: boolean;
};

/**
 * OP-02 (`catalogueSortableTable` прототипа): сортируют все шесть столбцов прототипа, повторное нажатие меняет направление;
 * порядок считает сервер (`catalogOrder`). «Форма» (delta v1.4) — без сортировки, её в прототипе нет.
 */
const COLUMNS = [
  { id: "name", sort: "name" },
  // Delta v1.4: короткая форма собственности отдельной колонкой сразу после названия.
  { id: "legalForm" },
  { id: "region", sort: "region" },
  { id: "product", sort: "product" },
  { id: "verification", sort: "tier" },
  { id: "certificates", sort: "certificates" },
  { id: "fresh", sort: "fresh" },
] as const;
const WIDTHS = [21, 6, 11, 17, 14, 12, 13, 6];
const SIZES = [10, 20, 50, 100] as const;

export function CatalogueTable({
  view, data, error, onRetry, search, labels, role, sort, onSort, page, pageSize, onPage, onPageSize, onReset, busy,
}: CatalogueTableProps) {
  const card = `imbc-card overflow-hidden${busy ? " opacity-70 transition-opacity" : ""}`;
  const t = useTranslations("portal.catalogue");
  const ui = useTranslations("portal.ui");
  const agar = useTranslations("portal.overview.agar");
  const small = useSmallScreen();

  const external = role === "operator" || role === "observer";
  const columns = external ? COLUMNS.filter(c => c.id !== "legalForm") : COLUMNS;
  const widths = external ? [24,13,18,14,12,13,6] : WIDTHS;
  if (error)
    return (
      <div className="imbc-card overflow-hidden">
        <ErrorState onRetry={onRetry} />
      </div>
    );
  if (!data) return small ? <MobileCardSkeleton cards={3} /> : view === "cards" ? <SkeletonCards /> : <SkeletonTable rows={6} columns={widths.length} />;

  const footer = (
    <Pagination
      scope="catalogue"
      page={page}
      pageSize={data.pageSize || pageSize}
      total={data.total}
      onPage={onPage}
      onPageSize={(size) => onPageSize(SIZES.find((value) => value === size) ?? pageSize)}
    />
  );
  const empty = (
    <EmptyFiltered scope="catalogue" title={data.agarRoster?.loaded === false ? agar("notLoaded", { year: String(data.agarRoster.year) }) : t("emptyTitle")} subtitle={t("emptyHint")} onReset={small ? onReset : undefined} />
  );

  if (small)
    return (
      <div className={card}>
        <div className="w-full overflow-x-auto thin-scroll" data-mobile-cards-viewport="">
          <MobileCardList>
            {data.items.length ? (
              data.items.map((row) => (
                <CatalogueCard key={row.profileId} row={row} search={search} labels={labels} role={role} />
              ))
            ) : (
              <MobileCardEmpty>{empty}</MobileCardEmpty>
            )}
          </MobileCardList>
        </div>
        {footer}
      </div>
    );

  if (view === "cards")
    return (
      <>
        {data.items.length ? (
          <div className={`grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5${busy ? " opacity-70 transition-opacity" : ""}`} aria-busy={busy || undefined}>
            {data.items.map((row) => <CatalogueGridCard key={row.profileId} row={row} search={search} labels={labels} role={role} />)}
          </div>
        ) : empty}
        <div className="imbc-card">{footer}</div>
      </>
    );

  return (
    <div className={card}>
      <div className="w-full overflow-x-auto thin-scroll">
        <table className="data-table catalogue-table w-full border-collapse text-left">
          <colgroup>
            {widths.map((width, index) => (
              <col key={index} style={{ width: `${width}%` }} />
            ))}
          </colgroup>
          <thead>
            <tr className="border-b border-border bg-slate-50/80 text-[12px] font-medium text-slate-500">
              {columns.map((column) => {
                const name = t(`columns.${column.id}`);
                if (!("sort" in column))
                  return (
                    <th key={column.id} scope="col" className="py-3 px-3.5 font-medium">
                      {name}
                    </th>
                  );
                const active = sortColumn(sort.sort) === column.id;
                const direction = sortDirection(sort);
                return (
                  <th
                    key={column.id}
                    scope="col"
                    className="py-3 px-3.5 font-medium"
                    aria-sort={active ? (direction === "asc" ? "ascending" : "descending") : "none"}
                  >
                    <button
                      type="button"
                      className="sort-header-button"
                      data-sort-active={active}
                      data-fa="catalogue-sort"
                      data-fv={column.sort}
                      aria-label={ui("sortByColumn", { name })}
                      title={name}
                      onClick={() => onSort(headerSort(sort, column.sort))}
                    >
                      <span>{name}</span>
                      <SortGlyph direction={active ? direction : null} />
                    </button>
                  </th>
                );
              })}
              <th scope="col" className="row-actions-cell">
                {ui("rowActions.heading")}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-[13px] tabular-nums">
            {data.items.length ? (
              data.items.map((row) => (
                <CatalogueRowCells key={row.profileId} row={row} search={search} labels={labels} role={role} small={false} />
              ))
            ) : (
              <tr>
                <td colSpan={widths.length}>{empty}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {footer}
    </div>
  );
}
