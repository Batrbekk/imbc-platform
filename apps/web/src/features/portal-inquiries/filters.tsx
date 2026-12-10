import { ListToolbar } from "@/portal/ui/list-toolbar";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { Choice } from "@/portal/ui/choice";
import { Filter } from "@/portal/ui/filter";
import { InlineReset } from "@/portal/ui/filter-chips";
import { MobileFilterDrawer } from "@/portal/ui/mobile-filter-drawer";
import { PeriodFilter } from "@/portal/ui/period-filter";
import { SearchInput } from "@/portal/ui/search-input";
import { SortGlyph } from "@/portal/ui/data-table";
import { columnNames, columns, defaults, type FilterModel } from "./client";

export function InquiryFilters({
  value,
  onChange,
  authors,
  isOperator,
}: {
  value: FilterModel;
  onChange: (next: FilterModel) => void;
  authors: string[];
  isOperator: boolean;
}) {
  const t = useTranslations("portalInquiries");
  const [draft, setDraft] = useState<FilterModel | null>(null);
  const f = draft ?? value;
  const patch = (p: Partial<FilterModel>) => {
    const next = { ...f, ...p, offset: 0 };
    if (draft) setDraft(next);
    else onChange(next);
  };
  const count = (x: FilterModel) =>
    Number(!!x.counterparty) + x.status.length + x.author.length + Number(!!x.from || !!x.to) + Number(x.anonymous);
  const reset = () => patch({ ...defaults, direction: value.direction, q: draft ? value.q : "", limit: value.limit });
  return (
    <MobileFilterDrawer
      scope="ra"
      count={count(value)}
      desktopPanelClass="filter-panel requests-filter-panel"
      search={
        <SearchInput value={value.q} placeholder={t(isOperator ? "search" : "searchSender")} onChange={(q) => onChange({ ...value, q, offset: 0 })} />
      }
      onOpen={() => setDraft({ ...value })}
      onApply={() => {
        if (draft) onChange({ ...draft, q: value.q });
        setDraft(null);
      }}
      onCancel={() => setDraft(null)}
      onReset={reset}
    >
      {(search) => {
        const controls = <>

          <Choice
            id="requests-counterparty"
            value={f.counterparty || "all"}
            prefix={t("counterparty")}
            options={[
              { value: "all", label: t("all") },
              ...(isOperator ? ["manufacturer", "imbc"] : ["operator", "manufacturer", "imbc"]).map((x) => ({
                value: x,
                label: t(x === "manufacturer" ? "manufacturers" : x),
              })),
            ]}
            onChange={(v) => patch({ counterparty: v === "all" ? "" : v })}
          />
          <Filter
            id="ra:status"
            label={t("status")}
            options={["open", "received_reply"].map((s) => ({ value: s, label: t(s) }))}
            value={f.status}
            onChange={(v) => patch({ status: v.map(String) })}
          />
          <Filter
            id="ra:author"
            label={t("author")}
            options={[...new Set([...authors, ...f.author])]}
            value={f.author}
            onChange={(v) => patch({ author: v.map(String) })}
          />
          <PeriodFilter scope="ra" value={f} onChange={(v) => patch(v)} />
          <Choice
            id="requests-sort"
            value={f.sort + "|" + f.order}
            iconSvg={<SortGlyph direction={f.order} size={14} />}
            label={t("sortField", { label: t(columnNames[f.sort === "subject" ? "date" : f.sort]) })}
            options={columns.flatMap((c) =>
              (["asc", "desc"] as const).map((order) => ({
                value: c + "|" + order,
                label: t(columnNames[c]) + ": " + t(order === "asc" ? "ascending" : "descending"),
              })),
            )}
            onChange={(v) => {
              const [c, d] = v.split("|");
              const sort = columns.find((k) => k === c);
              if (sort) patch({ sort, order: d === "asc" ? "asc" : "desc" });
            }}
          />
        </>;
        const resetProps = { scope: "ra", filtersActive: !!(count(f) || f.q), sortChanged: f.sort !== defaults.sort || f.order !== defaults.order, onReset: reset };
        if (search) return <ListToolbar search={search} reset={resetProps}>{controls}</ListToolbar>;
        return <div className="requests-filters">{controls}
          <InlineReset
            scope="ra"
            active={!!(count(f) || f.q)}
            sortChanged={f.sort !== defaults.sort || f.order !== defaults.order}
            onReset={reset}
          />
        </div>;
      }}
    </MobileFilterDrawer>
  );
}
