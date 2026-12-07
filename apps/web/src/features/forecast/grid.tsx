import {RowForecastDocument,type ForecastScope} from './edition-documents';
import {forecastPdfAvailable,useForecastDocuments} from './forecast-documents';
import { forecastWorkspaceSorts, type ForecastWorkspacePage, type ForecastWorkspaceQuery } from "@imbc/contracts";
import { useCallback, useState, type ReactNode, type UIEvent } from "react";
import { useTranslations } from "use-intl";
import { useFormat } from "@/i18n/format";
import { Badge } from "@/portal/ui/badge";
import { Choice } from "@/portal/ui/choice";
import { SortGlyph } from "@/portal/ui/data-table";
import { EmptyState } from "@/portal/ui/empty-state";
import { Pagination } from "@/portal/ui/pagination";
import { Panel } from "@/portal/ui/panel";
import { RowMenu } from "@/portal/ui/row-menu";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { FORECAST_BOOK_COLUMNS, type ForecastBookColumn, type ForecastBookColumnConfig } from "./book-columns";
type Row = ForecastWorkspacePage["items"][number];
export type GridSort = ForecastWorkspaceQuery["sort"];
const names: Record<GridSort, string> = {
  row: "sourceOrder",
  group: "groupHeading",
  commodity: "Commodity_name",
  subcommodity: "Sub_commodity_name",
  description: "Full_Description",
  kpved: "KPVED_code",
  kpvedName: "KPVED_name",
  tnVed: "TNVED_code",
  unit: "Unit_of_Measure",
  quantity: "quantity",
};
/** «Действия» (P2-20) after the book columns, px. */
const ACTIONS_WIDTH = 88;
/** P1-№3: the compact staff table — codes in one column, the unit next to the total. */
type CompactColumn = "Codes";
type GridColumn = Omit<ForecastBookColumnConfig, "key"> & { key: ForecastBookColumn | CompactColumn };
const COMPACT_COLUMNS: readonly GridColumn[] = [
  { key: "Commodity_group", sort: "group", width: 116 },
  { key: "Sub_commodity_name", sort: "subcommodity", width: 230 },
  { key: "Full_Description", sort: "description", width: 330, long: true },
  { key: "Codes", sort: "kpved", width: 128 },
  { key: "Total_Estimated_until_2031", sort: "quantity", width: 140, numeric: true },
];
/** Compact headings: the group and the codes column keep their short labels (`forecastGrid.groupHeading`, `codesHeading`). */
const ADMIN_COMPACT_COLUMNS: readonly GridColumn[] = COMPACT_COLUMNS.map(column =>
  column.key === "Sub_commodity_name" ? { ...column, key: "Commodity_name", sort: "commodity" } : column
);
const heading = (key: GridColumn["key"]) =>
  key === "Commodity_group" ? "groupHeading" : key === "Codes" ? "codesHeading" : key;
/** Phone sort choices: workbook order and the sortable columns of FORECAST_BOOK_COLUMNS, in their order. */
const phoneSorts: GridSort[] = [
  "row",
  ...FORECAST_BOOK_COLUMNS.flatMap((c) => (c.sort && forecastWorkspaceSorts.includes(c.sort) ? [c.sort] : [])),
];
export function ForecastOrder({
  admin = false,
  sort,
  direction,
  onSort,
}: {
  admin?: boolean;
  sort: GridSort;
  direction: "asc" | "desc";
  onSort: (sort: GridSort, dir: "asc" | "desc") => void;
}) {
  const t = useTranslations("forecastGrid");
  const order = t(direction === "asc" ? "ascending" : "descending");
  return (
    <Choice
      id="forecast-order"
      // Кнопка — поле сортировки, направление показывает стрелка (как «Сортировка» запросов и каталога): подпись
      // «Наименование по КПВЭД · По возрастанию» не выталкивала её из строки тулбара. Полный текст — в доступном имени.
      label={sort === "row" ? t("sortBy") : t(names[sort])}
      ariaLabel={sort === "row" ? t("sortBy") : `${t("sortBy")}: ${t(names[sort])} · ${order}`}
      iconSvg={<SortGlyph direction={sort === "row" ? null : direction} />}
      value={sort + "|" + direction}
      options={phoneSorts.flatMap((k) =>
        (["asc", "desc"] as const)
          .filter((d) => k !== "row" || d === "asc")
          .map((d) => ({
            label: t(names[k]) + (k === "row" ? "" : admin ? (d === "asc" ? " ↑" : " ↓") : " · " + t(d === "asc" ? "ascending" : "descending")),
            value: k + "|" + d,
          })),
      )}
      onChange={(v) => {
        const [k, d] = String(v).split("|");
        if (phoneSorts.includes(k as GridSort) && (d === "asc" || d === "desc")) onSort(k as GridSort, d);
      }}
    />
  );
}
/**
 * Which edges of the horizontally scrolled table have hidden columns: the pinned first column and «Действия» draw
 * their divider only while something scrolls under them.
 */
function useScrollEdges() {
  const [edges, setEdges] = useState({ start: false, end: false });
  const measure = useCallback((el: HTMLElement) => {
    const start = el.scrollLeft > 0,
      end = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setEdges((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
  }, []);
  const watch = useCallback(
    (el: HTMLDivElement | null) => {
      if (!el) return;
      measure(el);
      const observer = new ResizeObserver(() => measure(el));
      observer.observe(el);
      if (el.firstElementChild) observer.observe(el.firstElementChild);
      return () => observer.disconnect();
    },
    [measure],
  );
  return [watch, edges, (e: UIEvent<HTMLDivElement>) => measure(e.currentTarget)] as const;
}
export function ForecastGrid({
  page,
  admin = false,
  sort,
  direction,
  onSort,
  onPage,
  onSize,
  documentScope,
}: {
  documentScope?:ForecastScope;
  page: ForecastWorkspacePage;
  admin?: boolean;
  sort: GridSort;
  direction: "asc" | "desc";
  onSort: (sort: GridSort, dir: "asc" | "desc") => void;
  onPage: (page: number) => void;
  onSize: (size: number) => void;
}) {
  const t = useTranslations("forecastGrid"),
    l = useTranslations("manufacturerForecast"),
    ui = useTranslations("portal.ui"),
    f = useFormat(),
    small = useSmallScreen();
  const [watchScroll, hidden, onTableScroll] = useScrollEdges();
  const [pdf,source]=useState<string|null>(null);
  const doc=page.items.find(v=>v.id===pdf);
  const documents=useForecastDocuments(documentScope,page.edition?.id);
  // P2-20: a commodity without a PDF is known before the click — the menu item is unavailable with the reason and the
  // name opens the item's details instead of an empty viewer.
  const hasPdf=(v:Row)=>forecastPdfAvailable(documents.data,page.edition?.id,v.commodity.id);
  const primary=(v:Row)=>documentScope&&hasPdf(v)!==false?source(v.id):setOpened(v.id);
  const pdfT=useTranslations("portalForecastEditions");
  const [opened, setOpened] = useState<string | null>(null),
    row = page.items.find((v) => v.id === opened);
  const fieldLabel = (key: string) =>
    (key === "quantity" || key === "Total_Estimated_until_2031") && page.edition
      ? t("throughYear", { year: String(page.edition.horizonEndYear) })
      : t(key);
  const mapping = (v: Row) => v.groups.map((g) => g.name).join(", ");
  // Решение IMBC 04.12.2026: every column of the book, in the order of FORECAST_BOOK_COLUMNS (book-columns.ts).
  // FPAL: the server sends it to IMBC staff only; a manufacturer item has no such key, so the column is not there.
  const staff = page.items.some((v) => v.fpalCode !== undefined);
  // P1-№3 (дизайнер, 06.12.2026): у SME и Администратора — компактная таблица из шести столбцов (группа, позиция с
  // направлением, описание, коды КПВЭД / ТН ВЭД / FPAL, итог с единицей, «Действия»); все столбцы книги остаются в
  // карточке позиции и на телефоне. У производителя — столбцы книги, как решено IMBC 04.12.2026.
  const compact = staff;
  const columns: readonly GridColumn[] = compact
    ? (admin ? ADMIN_COMPACT_COLUMNS : COMPACT_COLUMNS)
    : FORECAST_BOOK_COLUMNS.filter((c) => !c.staffOnly || staff);
  const ownColumns = (v: Row) => FORECAST_BOOK_COLUMNS.filter((c) => !c.staffOnly || v.fpalCode !== undefined);
  const text = (v: Row, key: ForecastBookColumn): string =>
    ({
      Commodity_group: v.sourceGroup ?? (mapping(v) || t("unknown")),
      KPVED_code: v.kpvedCode || "—",
      KPVED_name: v.kpvedName || "—",
      TNVED_code: v.tnVedCode,
      FPAL_code: v.fpalCode ?? "—",
      Commodity_name: v.commodity.name,
      Sub_commodity_name: v.subcommodity.name,
      Full_Description: v.description,
      Unit_of_Measure: v.unit.name,
      Total_Estimated_until_2031: f.decimal(v.totalQuantity),
    })[key];
  const asFields = (v: Row, detail = false) => {
    const parts: [string, string, boolean?][] = [];
    for (const { key, long } of ownColumns(v)) {
      // The phone card shows the subcategory and category in its header.
      if (!detail && (key === "Sub_commodity_name" || key === "Commodity_name")) continue;
      if (key === "Commodity_group") {
        if (detail) {
          parts.push([key, v.sourceGroup ?? t("unknown")]);
          if (mapping(v)) parts.push(["classified", mapping(v)]);
        } else parts.push([v.sourceGroup ? key : mapping(v) ? "classified" : key, text(v, key)]);
        continue;
      }
      parts.push([key, text(v, key), !detail && long]);
      // Russian TN VED name from the transition keys (решение IMBC 01.12.2026), Russian interface only.
      if (detail && key === "TNVED_code" && v.tnVedName) parts.push(["TNVED_name", v.tnVedName]);
    }
    // The item panel: the portal's label/value rows (`kv-row`), as in the company profile.
    if (detail)
      return parts.map(([key, value]) => (
        <div className="kv-row" key={key} data-column={key}>
          <dt className="kv-label">{fieldLabel(key)}</dt>
          <dd className="kv-value">{value}</dd>
        </div>
      ));
    return parts.map(([key, value, clamp]) => (
      <div className="mobile-card-field" key={key} data-column={key}>
        <dt className="mobile-card-label">{fieldLabel(key)}</dt>
        <dd className="mobile-card-value tabular-nums">
          {clamp ? <span className="forecast-clamp">{value}</span> : value}
        </dd>
      </div>
    ));
  };
  const cell = (v: Row, key: ForecastBookColumn | CompactColumn, long?: boolean): ReactNode => {
    if (compact && (key === "Sub_commodity_name" || key === "Commodity_name"))
      return (
        <>
          <button className="forecast-open" type="button" onClick={() => primary(v)}>
            {admin ? v.commodity.name : v.subcommodity.name}
          </button>
          <small>{admin ? v.subcommodity.name : v.commodity.name}</small>
        </>
      );
    if (key === "Codes")
      return (
        <>
          <abbr title={v.kpvedName ?? undefined}>{v.kpvedCode || "—"}</abbr>
          <small title={v.tnVedName ?? undefined}>{v.tnVedCode}</small>
          {v.fpalCode ? <small title={t("FPAL_code")}>FPAL {v.fpalCode}</small> : null}
        </>
      );
    if (compact && key === "Total_Estimated_until_2031")
      return (
        <>
          <span>{f.decimal(v.totalQuantity)}</span> <small>{v.unit.name}</small>
        </>
      );
    if (key === "Commodity_group")
      return (
        <>
          <Badge label={text(v, key)} />
          {!v.sourceGroup && mapping(v) ? <small>{t("classified")}</small> : null}
        </>
      );
    if (key === "Sub_commodity_name")
      return (
        <button className="forecast-open" type="button" onClick={() => primary(v)}>
          {v.subcommodity.name}
        </button>
      );
    const value = text(v, key);
    if (long) return <span className="forecast-clamp" title={value}>{value}</span>;
    if (key === "TNVED_code" && v.tnVedName) return <span title={v.tnVedName}>{value}</span>;
    return value;
  };
  const menu = (v: Row) => (
    <RowMenu
      name={v.subcommodity.name}
      fa="forecast-menu"
      fv={v.id}
      items={[...(documentScope?[{id:"forecast-pdf",label:pdfT("viewPdf"),icon:"file-pdf",onSelect:()=>source(v.id),...(hasPdf(v)===false?{disabledReason:pdfT("missing")}:{})}]:[]),{ id: "forecast-details", label: t("details"), icon: "eye", onSelect: () => setOpened(v.id) }]}
    />
  );
  return (
    <section className="imbc-card forecast-results print:hidden">
      <header className="mfr-dev-table-head">
        <h2 className="section-title">{t("tableTitle")}</h2>
        {small && <ForecastOrder admin={admin} sort={sort} direction={direction} onSort={onSort} />}
      </header>
      {page.items.length ? (
        small ? (
          <ul className="mobile-card-list forecast-cards">
            {page.items.map((v) => (
              <li className="mobile-row-card card" key={v.id}>
                <header className="mobile-card-header">
                  <div>
                    <h3 className="mobile-card-heading">
                      <button type="button" onClick={() => primary(v)}>
                        {v.subcommodity.name}
                      </button>
                    </h3>
                    <p className="section-subtitle">{v.commodity.name}</p>
                  </div>
                  {menu(v)}
                </header>
                <dl className="mobile-card-fields">{asFields(v)}</dl>
              </li>
            ))}
          </ul>
        ) : (
          <div
            className="forecast-table-scroll thin-scroll"
            ref={watchScroll}
            onScroll={onTableScroll}
            data-hidden-start={hidden.start || undefined}
            data-hidden-end={hidden.end || undefined}
          >
            <table
              className="data-table forecast-table"
              aria-label={l("title")}
              style={{ minWidth: columns.reduce((sum, c) => sum + c.width, ACTIONS_WIDTH) }}
            >
              <colgroup>
                {columns.map((c) => (
                  <col key={c.key} style={{ width: c.width }} />
                ))}
                <col style={{ width: ACTIONS_WIDTH }} />
              </colgroup>
              <thead>
                <tr>
                  {columns.map(({ key, sort: k, numeric }, i) => (
                    <th
                      scope="col"
                      key={key}
                      data-column={key}
                      data-align={numeric ? "number" : undefined}
                      className={i === 0 ? "forecast-pin-start" : undefined}
                      aria-sort={k && k === sort ? (direction === "asc" ? "ascending" : "descending") : undefined}
                    >
                      {k ? (
                        <button
                          type="button"
                          className="sort-header-button"
                          data-sort-active={k === sort}
                          aria-label={t("sort", { label: fieldLabel(heading(key)) })}
                          onClick={() => onSort(k, k === sort && direction === "asc" ? "desc" : "asc")}
                        >
                          <span>{fieldLabel(heading(key))}</span>
                          <SortGlyph direction={k === sort ? direction : null} />
                        </button>
                      ) : (
                        // No server sort for this column (FPAL): a plain heading.
                        <span className="forecast-plain-heading">{fieldLabel(key)}</span>
                      )}
                    </th>
                  ))}
                  {/* P2-20, ux-patterns «Список»: visible «Действия» on the right with the 16 px inner padding. */}
                  <th scope="col" className="row-actions-cell">
                    {ui("rowActions.heading")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {page.items.map((v) => (
                  <tr key={v.id} onClick={documentScope?e=>{if(!(e.target as HTMLElement).closest("button,a,input,select,[role=menu]"))primary(v);}:undefined}>
                    {columns.map(({ key, long, numeric }, i) => (
                      <td
                        key={key}
                        data-column={key}
                        data-align={numeric ? "number" : undefined}
                        className={i === 0 ? "forecast-pin-start" : undefined}
                        title={key === "Commodity_group" ? t(v.sourceGroup ? "declared" : "classified") : undefined}
                      >
                        {cell(v, key, long)}
                      </td>
                    ))}
                    <td className="row-actions-cell">{menu(v)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : (
        <EmptyState icon="chart-bar" title={t("empty")} subtitle={t("changeFilters")} />
      )}
      <Pagination
        scope="forecast"
        page={Math.floor(page.offset / page.limit) + 1}
        pageSize={page.limit}
        total={page.total}
        onPage={onPage}
        onPageSize={onSize}
      />
      {documentScope&&doc&&page.edition&&<RowForecastDocument key={page.edition.id+doc.id} scope={documentScope} editionId={page.edition.id} label={doc.commodity.name} commodityId={doc.commodity.id} close={()=>source(null)}/>}
      {row && (
        <Panel open title={t("details")} icon="list" onClose={() => setOpened(null)}>
          <dl className="forecast-detail-fields">{asFields(row, true)}</dl>
        </Panel>
      )}
    </section>
  );
}
