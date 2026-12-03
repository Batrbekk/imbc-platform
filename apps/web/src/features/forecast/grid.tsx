import {RowForecastDocument,type ForecastScope} from './edition-documents';
import {forecastPdfAvailable,useForecastDocuments} from './forecast-documents';
import { forecastWorkspaceSorts, type ForecastWorkspacePage, type ForecastWorkspaceQuery } from "@imbc/contracts";
import { useState } from "react";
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
export function ForecastOrder({
  sort,
  direction,
  onSort,
}: {
  sort: GridSort;
  direction: "asc" | "desc";
  onSort: (sort: GridSort, dir: "asc" | "desc") => void;
}) {
  const t = useTranslations("forecastGrid");
  return (
    <Choice
      id="forecast-order"
      label={sort === "row" ? t("sortBy") : undefined}
      ariaLabel={t("sortBy")}
      iconSvg={<SortGlyph direction={sort === "row" ? null : direction} />}
      value={sort + "|" + direction}
      options={forecastWorkspaceSorts.flatMap((k) =>
        (["asc", "desc"] as const)
          .filter((d) => k !== "row" || d === "asc")
          .map((d) => ({
            label: t(names[k]) + (k === "row" ? "" : " · " + t(d === "asc" ? "ascending" : "descending")),
            value: k + "|" + d,
          })),
      )}
      onChange={(v) => {
        const [k, d] = String(v).split("|");
        if (forecastWorkspaceSorts.includes(k as GridSort) && (d === "asc" || d === "desc")) onSort(k as GridSort, d);
      }}
    />
  );
}
export function ForecastGrid({
  page,
  sort,
  direction,
  onSort,
  onPage,
  onSize,
  documentScope,
}: {
  documentScope?:ForecastScope;
  page: ForecastWorkspacePage;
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
    key === "quantity" && page.edition ? t("throughYear", { year: String(page.edition.horizonEndYear) }) : t(key);
  const mapping = (v: Row) => v.groups.map((g) => g.name).join(", ");
  const shown = (v: Row, k: GridSort) =>
    ({
      row: "",
      group: v.sourceGroup ?? (mapping(v) || t("unknown")),
      commodity: v.commodity.name,
      subcommodity: v.subcommodity.name,
      description: v.description,
      kpved: v.kpvedCode || "—",
      kpvedName: v.kpvedName || "—",
      tnVed: v.tnVedCode,
      quantity: f.decimal(v.totalQuantity),
      unit: v.unit.name,
    })[k];
  const asFields = (v: Row, detail = false) => {
    const parts: [string, string][] = detail
      ? [
          ["declared", v.sourceGroup ?? t("unknown")],
          ["classified", mapping(v) || t("unknown")],
        ]
      : [[v.sourceGroup ? "Commodity_group" : mapping(v) ? "classified" : "Commodity_group", shown(v, "group")]];
    const dimensions = detail
      ? (["commodity", "subcommodity", "description", "kpved", "kpvedName", "tnVed", "quantity", "unit"] as const)
      : (["description", "kpved", "kpvedName", "tnVed", "quantity", "unit"] as const);
    for (const key of dimensions) {
      parts.push([names[key], shown(v, key)]);
      // Russian TN VED name from the transition keys (решение IMBC 01.12.2026), Russian interface only.
      if (detail && key === "tnVed" && v.tnVedName) parts.push(["TNVED_name", v.tnVedName]);
    }
    // FPAL: the server sends it to IMBC staff only; a manufacturer item has no such key.
    if (v.fpalCode !== undefined) parts.push(["FPAL_code", v.fpalCode ?? "—"]);
    return parts.map(([key, value]) => (
      <div className="mobile-card-field" key={key}>
        <dt className="mobile-card-label">{fieldLabel(key)}</dt>
        <dd className="mobile-card-value tabular-nums">{value}</dd>
      </div>
    ));
  };
  const headings = [
    ["group", "groupHeading"],
    ["subcommodity", "Commodity_name"],
    ["description", "Full_Description"],
    ["kpved", "codesHeading"],
    ["quantity", "quantity"],
  ] as const;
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
        {small && <ForecastOrder sort={sort} direction={direction} onSort={onSort} />}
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
          <table className="data-table forecast-table" aria-label={l("title")}>
            <colgroup>
              {[9, 22, 34, 14, 13, 8].map((width, i) => (
                <col key={i} style={{ width: width + "%" }} />
              ))}
            </colgroup>
            <thead>
              <tr>
                {headings.map(([k, label]) => (
                  <th
                    scope="col"
                    key={k}
                    data-column={k === "quantity" ? "Total_Estimated_until_2031" : undefined}
                    aria-sort={k === sort ? (direction === "asc" ? "ascending" : "descending") : undefined}
                  >
                    <button
                      type="button"
                      className="sort-header-button"
                      data-sort-active={k === sort}
                      aria-label={t("sort", { label: fieldLabel(label) })}
                      onClick={() => onSort(k, k === sort && direction === "asc" ? "desc" : "asc")}
                    >
                      <span>{fieldLabel(label)}</span>
                      <SortGlyph direction={k === sort ? direction : null} />
                    </button>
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
                  <td title={t(v.sourceGroup ? "declared" : "classified")}>
                    <Badge label={shown(v, "group")} />
                    {!v.sourceGroup && mapping(v) ? <small>{t("classified")}</small> : null}
                  </td>
                  <td>
                    <button className="forecast-open" type="button" onClick={() => primary(v)}>
                      {v.subcommodity.name}
                    </button>
                    <small>{v.commodity.name}</small>
                  </td>
                  <td>{v.description}</td>
                  <td>
                    <abbr title={v.kpvedName ?? undefined}>{v.kpvedCode ?? "—"}</abbr>
                    <small title={v.tnVedName ?? undefined}>{v.tnVedCode}</small>
                    {v.fpalCode !== undefined && v.fpalCode !== null && (
                      <small data-column="FPAL_code" title={t("FPAL_code")}>FPAL {v.fpalCode}</small>
                    )}
                  </td>
                  <td data-column="Total_Estimated_until_2031">
                    <span>{f.decimal(v.totalQuantity)}</span> {v.unit.name}
                  </td>
                  <td className="row-actions-cell">{menu(v)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )
      ) : (
        <EmptyState title={t("empty")} subtitle={t("changeFilters")} />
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
          <dl className="mobile-card-fields">{asFields(row, true)}</dl>
        </Panel>
      )}
    </section>
  );
}
