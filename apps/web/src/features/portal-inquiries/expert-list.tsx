import { useState } from "react";
import { useTranslations } from "use-intl";
import type { PortalInquiryList, PortalInquiryRow } from "@imbc/contracts";
import { Choice } from "@/portal/ui/choice";
import { DataTable, SortGlyph } from "@/portal/ui/data-table";
import { EmptyFiltered, EmptyState } from "@/portal/ui/empty-state";
import { Filter } from "@/portal/ui/filter";
import { FilterChips } from "@/portal/ui/filter-chips";
import { MobileCardEmpty, MobileCardList, MobileRowCard } from "@/portal/ui/mobile-cards";
import { MobileFilterDrawer } from "@/portal/ui/mobile-filter-drawer";
import { Pagination } from "@/portal/ui/pagination";
import { PeriodFilter } from "@/portal/ui/period-filter";
import { RowMenu } from "@/portal/ui/row-menu";
import { SearchInput } from "@/portal/ui/search-input";
import { usePortalFormat } from "@/portal/ui/use-portal-format";
import { defaults, filtered, type FilterModel } from "./client";
import { Status } from "./rows";

/*
 * SME-07 (js/roles/sme.js `requests`): the IMBC specialist's mailbox. Filters «Статус» (две отметки прототипа),
 * «Тип / Контрагент», «Период» и сортировка «Сначала новые / старые / По названию»; колонки «Тема, Компания,
 * Тип / Контрагент, Дата, Статус». Закрытые без ответа запросы остаются доступны через поиск и вкладки.
 */
const TYPES = ["operators", "manufacturers", "diligence"] as const;
const STATUSES = ["open", "received_reply"] as const;
type Sort = "newest" | "oldest" | "name";
const sortOf = (f: FilterModel): Sort => (f.sort === "subject" ? "name" : f.order === "asc" ? "oldest" : "newest");
const sortPatch = (v: string): Partial<FilterModel> =>
  v === "name" ? { sort: "subject", order: "asc" } : { sort: "date", order: v === "oldest" ? "asc" : "desc" };

function useExpertInquiryLabels() {
  const t = useTranslations("portalInquiries.sme");
  const company = (r: PortalInquiryRow) =>
    r.staffDirect
      ? r.staffDirect.operator + " ↔ " + r.staffDirect.manufacturer
      : (r.profile?.organizationName ?? r.counterpartyName ?? "—");
  const type = (r: PortalInquiryRow) =>
    t(
      r.direction === "direct"
        ? "typeDirect"
        : r.diligence
          ? "typeDiligence"
          : r.counterparty === "manufacturer"
            ? "typeManufacturers"
            : "typeOperators",
    );
  return { company, type };
}

export function ExpertInquiryFilters({ value, onChange }: { value: FilterModel; onChange: (next: FilterModel) => void }) {
  const t = useTranslations("portalInquiries.sme"),
    s = useTranslations("portalInquiries");
  const [draft, setDraft] = useState<FilterModel | null>(null);
  const f = draft ?? value;
  const patch = (p: Partial<FilterModel>) => {
    const next = { ...f, ...p, offset: 0 };
    if (draft) setDraft(next);
    else onChange(next);
  };
  const statusOptions = STATUSES.map((v) => ({ value: v, label: s(v) }));
  const typeOptions = TYPES.map((v) => ({
    value: v,
    label: t(v === "operators" ? "typeOperators" : v === "manufacturers" ? "typeManufacturers" : "typeDiligence"),
  }));
  const status = f.status.filter((v) => (STATUSES as readonly string[]).includes(v));
  const count = (x: FilterModel) => x.status.length + x.type.length + Number(!!x.from || !!x.to);
  const reset = () =>
    patch({ ...defaults, direction: value.direction, q: draft ? value.q : "", limit: value.limit, sort: f.sort, order: f.order });
  return (
    <MobileFilterDrawer
      scope="sme-threads"
      count={count(value)}
      desktopPanelClass="filter-panel sme-filter"
      search={<SearchInput value={value.q} placeholder={t("search")} onChange={(q) => onChange({ ...value, q, offset: 0 })} />}
      onOpen={() => setDraft({ ...value })}
      onApply={() => {
        if (draft) onChange({ ...draft, q: value.q });
        setDraft(null);
      }}
      onCancel={() => setDraft(null)}
      onReset={reset}
    >
      {(search) => (
        <>
          {search}
          <Filter
            id="sme-threads-status"
            label={s("status")}
            options={statusOptions}
            value={status}
            onChange={(v) => patch({ status: v.map(String) })}
          />
          <Filter
            id="sme-threads-type"
            label={t("type")}
            options={typeOptions}
            value={f.type}
            onChange={(v) => patch({ type: v.map(String) })}
          />
          <PeriodFilter scope="sme-threads" value={f} onChange={(v) => patch(v)} />
          <span className="sme-sort">
            <Choice
              id="sme-threads-sort"
              ariaLabel={t("sort")}
              iconSvg={<SortGlyph direction={sortOf(f) === "oldest" ? "asc" : "desc"} />}
              value={sortOf(f)}
              options={(["newest", "oldest", "name"] as const).map((v) => ({ value: v, label: t(v) }))}
              onChange={(v) => patch(sortPatch(v))}
            />
          </span>
          {!draft ? (
            <FilterChips
              scope="sme-threads"
              state={{ q: f.q, from: f.from, to: f.to, filters: { status, type: f.type } }}
              facets={{ status: statusOptions, type: typeOptions }}
              onRemove={(k, v) =>
                patch(k === "status" ? { status: status.filter((x) => x !== v) } : { type: f.type.filter((x) => x !== v) })
              }
              onClearPeriod={() => patch({ from: "", to: "" })}
              onReset={reset}
            />
          ) : null}
        </>
      )}
    </MobileFilterDrawer>
  );
}

export function ExpertInquiryRows({
  list,
  f,
  change,
  open,
  mark,
  reset,
  small,
  readOnly = false,
}: {
  list: PortalInquiryList;
  f: FilterModel;
  change: (f: FilterModel) => void;
  open: (id: string) => void;
  mark: (r: PortalInquiryRow, read: boolean) => void;
  /** C-32: a phone has no toolbar reset (the filters are a drawer) — there the empty state keeps it. */
  reset: () => void;
  small: boolean;
  /** IMBC-18: the IMBC General Director reads without personal read marks. */
  readOnly?: boolean;
}) {
  const t = useTranslations("portalInquiries.sme"),
    s = useTranslations("portalInquiries"),
    fmt = usePortalFormat(),
    { company, type } = useExpertInquiryLabels();
  const dot = (r: PortalInquiryRow) => (!r.isRead && !readOnly ? <span className="sme-unread" aria-label={s("unread")} role="img" /> : null);
  const menu = (r: PortalInquiryRow) => (
    <RowMenu
      name={r.displayId}
      fa="sme-thread-menu"
      fv={r.id}
      items={[
        { id: "sme-thread", label: s("openAction"), icon: "chat-circle-text", onSelect: () => open(r.id) },
        ...(readOnly
          ? []
          : [
              {
                id: "sme-thread-read",
                label: s(r.isRead ? "markUnread" : "read"),
                icon: "envelope-simple",
                onSelect: () => mark(r, !r.isRead),
              },
            ]),
      ]}
    />
  );
  // C-32 (SYS-05): общий сброс — один, в тулбаре (`FilterChips`); пустое состояние только поясняет.
  const empty = filtered(f) ? (
    <EmptyFiltered scope="sme-threads" title={s("none")} subtitle={s("noneHint")} onReset={small ? reset : undefined} />
  ) : (
    <EmptyState icon="envelope-simple" title={s("noneYet")} subtitle={s("noneYetHint")} />
  );
  const pager = (
    <Pagination
      scope="sme-threads"
      page={Math.floor(list.offset / list.limit) + 1}
      pageSize={list.limit}
      total={list.total}
      onPage={(p) => change({ ...f, offset: (p - 1) * list.limit })}
      onPageSize={(limit) => change({ ...f, limit, offset: 0 })}
    />
  );
  if (small)
    return (
      <div className="imbc-card overflow-hidden">
        <MobileCardList label={s("title")}>
          {list.items.length ? (
            list.items.map((r) => (
              <MobileRowCard
                key={r.id}
                requestId={r.id}
                menu={menu(r)}
                title={r.subject}
                identifier={r.displayId}
                unreadMarker={!r.isRead && !readOnly ? <span className="requests-unread-dot" title={s("unread")} /> : undefined}
                open={{ onClick: () => open(r.id), fa: "sme-thread", fv: r.id }}
                fields={[
                  { label: t("company"), value: company(r) },
                  { label: t("type"), value: type(r) },
                  { label: t("date"), value: fmt.date(r.createdAt) },
                  { label: s("status"), value: <Status row={r} /> },
                ]}
              />
            ))
          ) : (
            <MobileCardEmpty>{empty}</MobileCardEmpty>
          )}
        </MobileCardList>
        {pager}
      </div>
    );
  return (
    <>
      <DataTable
        rows={list.items}
        rowKey={(r) => r.id}
        empty={empty}
        columnWidths={[28, 19, 15, 13, 15, 10]}
        columns={[
          {
            id: "subject",
            header: s("subject"),
            cell: (r) => (
              <div className="sme-cell">
                <strong>
                  <span className="sme-thread-subject">
                    {dot(r)}
                    <button type="button" className="sme-link" data-fa="sme-thread" data-fv={r.id} onClick={() => open(r.id)}>
                      {r.subject}
                    </button>
                  </span>
                </strong>
                <small>{r.displayId}</small>
              </div>
            ),
          },
          { id: "company", header: t("company"), cell: company },
          { id: "type", header: t("type"), cell: type },
          { id: "date", header: t("date"), cell: (r) => fmt.date(r.createdAt) },
          { id: "status", header: s("status"), cell: (r) => <Status row={r} /> },
        ]}
        rowActions={menu}
      />
      {pager}
    </>
  );
}
