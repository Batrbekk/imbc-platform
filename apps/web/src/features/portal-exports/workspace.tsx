import { catalogDownloadContext } from "@imbc/contracts";
import type { PortalExportJob, PortalExportSelection, PortalSubscriptionView } from "@imbc/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import { useLocation, useSearchParams } from "react-router";
import { catalogueSelection, dropCatalogueSelection } from "@/features/export-subscriptions/catalogue-draft";
import { useLocale, useTranslations } from "use-intl";
import { PageTitle } from "@/components/app/page-title";
import {
  changeExport,
  downloadLink,
  ownerScope,
  ownerKey,
  privateQuery,
  scopeDenied,
} from "@/features/export-subscriptions/api";
import { useFormat } from "@/i18n/format";
import { useLiveRefresh, WORKFLOW_REFRESH_MS } from "@/lib/live-refresh";
import { catalogSessionProof, useCatalogSessionInvalidated } from "@/features/catalog-downloads/session-proof";
import { ApiError } from "@/lib/api";
import { meKey, useMe, type Me } from "@/lib/session";
import { Badge } from "@/portal/ui/badge";
import { Button, buttonClass } from "@/portal/ui/button";
import { Choice } from "@/portal/ui/choice";
import { SortGlyph } from "@/portal/ui/data-table";
import { Property } from "@/portal/ui/property";
import { EmptyState, EmptyFiltered } from "@/portal/ui/empty-state";
import { Filter } from "@/portal/ui/filter";
import { Icon } from "@/portal/ui/icon";
import { MobileCardList, MobileRowCard } from "@/portal/ui/mobile-cards";
import { MobileFilterDrawer } from "@/portal/ui/mobile-filter-drawer";
import { PortalPageTitle as PortalTitle } from "@/portal/ui/page-title";
import { Pagination } from "@/portal/ui/pagination";
import { Panel } from "@/portal/ui/panel";
import { PeriodFilter } from "@/portal/ui/period-filter";
import { RowMenu } from "@/portal/ui/row-menu";
import { SearchInput } from "@/portal/ui/search-input";
import { Tabs } from "@/portal/ui/tabs";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { usePortalFormat } from "@/portal/ui/use-portal-format";
import { defaults, readWorkspace, type Scope, type Tab, type Filters } from "./api";
import { ExportSelectionForm } from "./selection-form";

type Row = PortalSubscriptionView | PortalExportJob;
type View = { kind: "detail" | "edit" | "delete"; row: Row } | { kind: "create" | "once"; initialFilters?: PortalExportSelection };
const job = (row: Row): row is PortalExportJob => "source" in row;
export function ExportWorkspacePage() {
  const t = useTranslations("portalExports"),
    me = useMe({ revalidateSensitiveView: true });
  const [route]=useSearchParams();
  const client = useQueryClient(), invalidated = useCatalogSessionInvalidated(client);
  const scope = !me.data?.gates.initialNdaRequired && ownerScope(me.data);
  return (
    <section data-screen="OP-06" className="space-y-5">
      <PageTitle title={t("title")} />
      {scope && me.data ? (
        <Workspace
          key={ownerKey(scope).join(":")+":"+(route.get("tab")==="history"?"history":"subscriptions")}
          scope={scope}
          me={me.data}
          confirmed={me.isSuccess && me.fetchStatus === "idle" && !invalidated}
          sessionError={(me.isError || invalidated) && me.fetchStatus === "idle"}
          retrySession={() => void me.refetch()}
        />
      ) : (
        <>
          <PortalTitle title={t("title")} subtitle={t("description")} />
          <p role="status">{me.isPending ? t("loading") : t("denied")}</p>
        </>
      )}
    </section>
  );
}
function useDueSlot(next: number | undefined) {
  const [clock, setClock] = useState(Date.now);
  useEffect(() => {
    if (next === undefined || next <= clock) return;
    const timer = setTimeout(() => setClock(Date.now()), Math.min(2_147_483_647, next - Date.now()));
    return () => clearTimeout(timer);
  }, [next, clock]);
  return next !== undefined && next <= clock;
}
function Workspace({ scope, me, confirmed, sessionError, retrySession }: { scope: Scope; me: Me; confirmed: boolean; sessionError: boolean; retrySession: () => void }) {
  const common = useTranslations("common");
  const t = useTranslations("portalExports"),
    locale = useLocale(),
    old = useTranslations("exportSubscriptions"),
    cat = useTranslations("portal.catalogue"), overview=useTranslations("portal.overview"),
    fresh = useTranslations("catalog.status"),
    activity = useTranslations("privateWork"),
    fmt = usePortalFormat(),
    long = useFormat(),
    client = useQueryClient(),
    mobile = useSmallScreen();
  const [params,setParams]=useSearchParams(),tab:Tab=params.get("tab")==="history"?"history":"subscriptions";
  const [q, setQ] = useState<Filters>(()=>defaults(tab)),
    location = useLocation(),
    token: unknown = location.state?.subscriptionDraft,
    [view, show] = useState<View | null>(() => {
      const filters = catalogueSelection(client, token, scope);
      return filters && tab === "subscriptions" ? { kind: "create", initialFilters: filters } : null;
    });
  useEffect(() => { dropCatalogueSelection(client, token); }, [client, token]);
  const [saved, setSaved] = useState<Filters | null>(null),
    [denied, deny] = useState(false);
  const history = tab === "history",
    key = ["portal-export-workspace", ...ownerKey(scope)],
    fromCatalogue = view?.kind === "create" && !!view.initialFilters,
    proofNumber = client.getQueryState(meKey)?.dataUpdateCount ?? 0,
    queryKey = fromCatalogue ? [...key, tab, q, locale, proofNumber] : [...key, tab, q, locale];
  const read = async (signal: AbortSignal, passive = false) => {
    const proof = fromCatalogue ? catalogSessionProof(client, catalogDownloadContext(me.user), proofNumber) : undefined;
    try {
      return await readWorkspace(scope, tab, q, signal, locale, passive);
    } catch (e) {
      if (!signal.aborted && scopeDenied(e)) {
        if (proof && e instanceof ApiError && e.status === 409) proof.refuse();
        else deny(true);
      }
      throw e;
    }
  };
  const query = useQuery({
    ...privateQuery,
    enabled: confirmed && !denied,
    queryKey,
    queryFn: ({ signal }) => read(signal),
  });
  const refresh = async () => {
    await client.invalidateQueries({ queryKey: key });
  };
  const write = useMutation({
    retry: false,
    mutationFn: ({ id, state }: { id: string; state: "active" | "paused" | "deleted" }) =>
      changeExport(scope, id, state),
    onSuccess: async () => {
      show(null);
      await refresh();
    },
    onError: (e) => {
      if (scopeDenied(e)) deny(true);
    },
  });
  const nextSlot = query.data?.items
    .map((r) => (!job(r) && r.nextRunAt ? Date.parse(r.nextRunAt) : Infinity))
    .reduce((a, b) => Math.min(a, b), Infinity);
  const due = useDueSlot(Number.isFinite(nextSlot) ? nextSlot : undefined);
  useLiveRefresh(
    confirmed &&
      !denied &&
      !query.isError &&
      (due || !!query.data?.items.some((r) => job(r) && r.state === "processing")),
    WORKFLOW_REFRESH_MS,
    () => client.fetchQuery({ ...privateQuery, staleTime: 0, queryKey, queryFn: ({ signal }) => read(signal, true) }),
  );
  const update = (patch: Partial<Filters>) => setQ((prev) => ({ ...prev, offset: 0, ...patch }));
  const switchTab = (value: string) => {
    const v = value === "history" ? "history" : "subscriptions";
    setParams(prev=>{const p=new URLSearchParams(prev);p.set("tab",v);return p});
    setQ(defaults(v));
    show(null);
    write.reset();
  };
  const sort = (field: string) =>
    update({
      sort: field,
      order:
        q.sort === field && q.order === "desc"
          ? "asc"
          : q.sort === field
            ? "desc"
            : ["createdOn", "count", "date"].includes(field)
              ? "desc"
              : "asc",
    });
  const main = () => show({ kind: history ? "once" : "create" }),
    mainAction = mobile ? null : (
      <Button
        primary
        icon={history ? "download-simple" : "plus"}
        label={t(history ? "once" : "create")}
        data-fa={history ? "report-new" : "subscription-new"}
        onClick={main}
      />
    );
  const permitted = confirmed && !denied && !query.isError && query.fetchStatus !== "paused";
  const page = permitted && !query.isError ? query.data : undefined;
  const label = (value: string) =>
    value === "csv" || value === "xlsx"
      ? value.toUpperCase()
      : ["daily", "weekly", "monthly"].includes(value)
        ? old("periods." + value)
        : t(value);
  const asOf = page?.asOf;
  const sortKeys = history
    ? ["date", "name", "count", "format", "status"]
    : ["createdOn", "name", "period", "format", "state"];
  const header = history
    ? [
        ["date", "date"],
        ["name", "reportParameters"],
        ["count", "count"],
        ["format", "format"],
        ["status", "state"],
        ["", "actions"],
      ]
    : [
        ["name", "selection"],
        ["", "parametersShort"],
        ["period", "period"],
        ["format", "format"],
        ["state", "state"],
        ["", "actions"],
      ];
  const filter = (key: "period" | "format" | "state", values: string[]) => (
    <Filter
      id={tab + "-" + key}
      label={t(key)}
      options={values.map((v) => ({ value: v, label: label(v) }))}
      value={q[key]}
      onChange={(v) => update({ [key]: v.map(String) })}
    />
  );
  const controls = (
    <>
      {!history && filter("period", ["daily", "weekly", "monthly"])}
      {filter("format", ["xlsx", "csv"])}
      {history && <PeriodFilter scope="exportHistory" value={{ from: q.from, to: q.to }} onChange={update} />}
      {filter("state", history ? ["ready", "delivered", "failed", "processing", "unavailable"] : ["active", "paused"])}
      <Choice
        iconSvg={<SortGlyph direction={q.order} size={14} />}
        id={tab + "-sort"}
        value={q.sort}
        options={sortKeys.map((v) => ({ value: v, label: t(v) }))}
        label={t("sort") + ": " + t(q.sort)}
        onChange={(v) => sort(String(v))}
      />
      {q.q || q.format.length || q.period.length || q.state.length || q.from || q.to ? (
        <button className="filter-reset" onClick={() => setQ(defaults(tab))}>
          {t("reset")}
        </button>
      ) : null}
    </>
  );
  const search = (
    <SearchInput value={q.q} onChange={(q) => update({ q })} placeholder={t(history ? "historySearch" : "search")} />
  );
  const selectionTokens = (r: Row) => {
    const f = r.filters as Record<string, unknown>;
    const tokens = Object.entries(f)
      // P1-07: Tier 3 продукции входит в «Tier 3», как в каталоге и форме; отдельно — только явное «нет».
      .filter(([k, v]) => k !== "sort" && !(k === "productTier3" && v === true) && v !== null && v !== "" && !(Array.isArray(v) && !v.length))
      .flatMap(([k, v]) => (Array.isArray(v) ? v : [v]).map((x) => k === "unifiedRegister" && typeof x === "boolean" ? ["eondiris", x ? "yes" : "no"] : [k, String(x)]));
    if (f.productTier3 === true && !(Array.isArray(f.tier) && f.tier.includes("tier_3"))) tokens.unshift(["tier", "tier_3"]);
    // P1-07: год и статус AGAR — одна грань «Программа AGAR», как в форме подписки.
    if (f.agarYear !== undefined && f.agarYear !== null)
      return [
        ...tokens.filter(([k]) => k !== "agarYear" && k !== "agarStatus"),
        ["agar", typeof f.agarStatus === "string" ? f.agarStatus : "all"],
      ];
    return tokens;
  };
  // P1-07: значения без подписи с сервера (Tier, группа, Adata, сотрудничество, своя работа, даты) — подписью интерфейса,
  // не ключом (`tier_3`); у справочных значений подпись по-прежнему присылает сервер.
  const known = (k: string, v: string): string | undefined => {
    if (k === "tier" && ["tier_1", "tier_2", "tier_3"].includes(v)) return cat("tier." + v);
    if (k === "group") return v==="none"?overview("ungrouped"):cat("groupValue", { group: v });
    if (k === "adata" && (v === "yes" || v === "no")) return cat(v === "yes" ? "adataYes" : "adataNo");
    // Подписи грани формы подписки (`subValueLabel` прототипа), а не «Да / Нет».
    if (k === "eondiris" && (v === "yes" || v === "no")) return cat(v === "yes" ? "eondirisYes" : "eondirisNo");
    if (k === "surveyed" && (v === "true" || v === "false")) return t(v === "true" ? "surveyDone" : "surveyMissing");
    if (k === "agarStatus" && ["under_assessment", "recommendations_issued", "in_implementation", "ceased"].includes(v)) return t(v);
    if (k === "agar" && ["under_assessment", "recommendations_issued", "in_implementation", "ceased"].includes(v))
      return t("agarChip", { status: t(v) });
    if (k === "agar" && v === "all") return t("agarAll");
    if (k === "updateStatus" && ["active", "outdated", "unresponsive"].includes(v)) return fresh(v);
    if (k === "work" && ["cooperation", "visits", "notes"].includes(v))
      return activity("title." + (v === "notes" ? "note" : v === "visits" ? "visit" : v));
    if (k === "worksWith" || k === "headcountMin" || k === "headcountMax")
      return /^\d+$/.test(v) ? fmt.number(Number(v)) : undefined;
    if (k === "certValidUntil" || k === "verifiedFrom" || k === "verifiedTo") return /^\d{4}-\d\d-\d\d$/.test(v) ? fmt.date(v) : undefined;
    return undefined;
  };
  const valueLabel = (r: Row, k: string, v: string) =>
    r.filterLabels?.[k]?.[v] ?? known(k, v) ?? (v === "true" ? t("yes") : v === "false" ? t("no") : v);
  const summary = (r: Row) => {
    const tokens = selectionTokens(r);
    return (
      <div className="op06-filter-chips">
        {tokens.length ? (
          tokens.slice(0, 3).map(([k, v]) => (
            <span key={k + v} title={t(k) + ": " + valueLabel(r, k, v)} className="op06-filter-chip">
              {valueLabel(r, k, v)}
            </span>
          ))
        ) : (
          <span className="op06-filter-chip">{t("allManufacturers")}</span>
        )}
        {tokens.length > 3 && (
          <span
            className="op06-filter-chip op06-filter-more"
            title={tokens.map(([k, v]) => t(k) + ": " + valueLabel(r, k, v)).join(", ")}
          >
            +{fmt.number(tokens.length - 3)}
          </span>
        )}
      </div>
    );
  };
  const details = (r: Row) => (
    <div className="rounded-[10px] border border-border bg-slate-50/70 p-4 space-y-3">
      {selectionTokens(r).length ? (
        selectionTokens(r).map(([k, v]) => (
          <p key={k + v} className="text-[13px] text-slate-700 break-words">
            {t(k)}: {valueLabel(r, k, v)}
          </p>
        ))
      ) : (
        <p className="text-[13px] text-slate-700">{t("allManufacturers")}</p>
      )}
    </div>
  );
  const time = long.time;
  const status = (r: Row) => (
    <Badge
      label={label(r.state)}
      tone={r.state === "ready" || r.state === "delivered" || r.state === "active" ? "success" : r.state === "failed" ? "danger" : "neutral"}
    />
  );
  const download = (r: PortalExportJob, primary = false) =>
    r.state === "ready" && r.fileId ? (
      <a className={buttonClass({ small: !primary, primary })} href={downloadLink(scope, r.fileId)}>
        <Icon name="download-simple" />
        {t("download")}
      </a>
    ) : null;
  const menu = (r: Row) => (
    <RowMenu
      name={r.name}
      fa={job(r) ? "report-menu" : "subscription-menu"}
      fv={r.id}
      items={
        job(r)
          ? [
              {
                id: "report-detail",
                label: t("details"),
                icon: "eye",
                onSelect: () => show({ kind: "detail", row: r }),
              },
            ]
          : [
              {
                id: "subscription-toggle",
                label: t(r.state === "paused" ? "resume" : "pause"),
                icon: "pause",
                onSelect: () => write.mutate({ id: r.id, state: r.state === "paused" ? "active" : "paused" }),
              },
              {
                id: "subscription-edit",
                label: t("edit"),
                icon: "pencil-simple",
                onSelect: () => show({ kind: "edit", row: r }),
              },
              {
                id: "subscription-delete",
                label: t("delete"),
                icon: "trash",
                danger: true,
                onSelect: () => show({ kind: "delete", row: r }),
              },
            ]
      }
    />
  );
  const title = (r: Row) => (
    <button
      type="button"
      data-fa={job(r) ? "report-detail" : "subscription-detail"}
      data-fv={r.id}
      className={"text-primary font-medium hover:underline text-left op06-name" + (job(r) ? " mb-1.5" : "")}
      onClick={() => show({ kind: "detail", row: r })}
    >
      {r.name}
    </button>
  );
  const pagination = page && (
    <Pagination
      scope={history ? "exportHistory" : "subscriptions"}
      page={Math.floor(q.offset / q.limit) + 1}
      pageSize={q.limit}
      total={page.total}
      onPage={(n) => update({ offset: (n - 1) * q.limit })}
      onPageSize={(limit) => update({ limit })}
    />
  );
  const savedDone = () => {
    show(null);
    setQ(defaults(tab));
    void refresh();
  };
  let contents: ReactNode;
  if (sessionError) contents = <EmptyState title={common("error")} icon="warning" action={<Button label={common("retry")} onClick={retrySession} />} />;
  else if (!confirmed || (!page && query.isPending && !denied)) contents = <p role="status">{t("loading")}</p>;
  else if (!permitted || query.isError || !page)
    contents = (
      <div className="imbc-card" role="alert">
        <EmptyState icon="warning-circle"
          title={t(denied ? "denied" : "loadError")}
          action={!denied && <Button label={t("retry")} onClick={() => void query.refetch()} />}
        />
      </div>
    );
  else if (page.unfilteredTotal === 0)
    contents = (
      <div className="imbc-card">
        <EmptyState icon="export"
          title={t(history ? "emptyHistory" : "emptySubs")}
          subtitle={t(history ? "emptyHistoryHint" : "emptySubsHint")}
          action={mainAction}
        />
      </div>
    );
  else
    contents = (
      <>
        {mobile ? (
          <MobileFilterDrawer
            scope={history ? "exportHistory" : "subscriptions"}
            count={q.period.length + q.state.length + q.format.length + Number(!!q.from || !!q.to)}
            search={search}
            onOpen={() => setSaved(q)}
            onApply={() => setSaved(null)}
            onCancel={() => {
              if (saved) setQ(saved);
            }}
            onReset={() => setQ(defaults(tab))}
          >
            {() => controls}
          </MobileFilterDrawer>
        ) : (
          <div className="filter-panel op06-filter-panel">
            <div className="op06-toolbar" data-op06-filters={history ? "history" : "subscriptions"}>
              {search}
              {controls}
            </div>
            {history && asOf && (
              <div className="op06-history-period">
                <span>{t("last90")}</span>
                <span className="tabular-nums">
                  {fmt.date(new Date(Date.parse(asOf) - 89 * 86400000))} — {fmt.date(asOf)}
                </span>
              </div>
            )}
          </div>
        )}
        {mobile ? (
          <div className="imbc-card overflow-hidden" data-mobile-cards-viewport="">
            {page.items.length ? (
              <MobileCardList label={t(tab)}>
                {page.items.map((r) => (
                  <MobileRowCard
                    key={r.id}
                    title={r.name}
                    open={{
                      fa: job(r) ? "report-detail" : "subscription-detail",
                      fv: r.id,
                      onClick: () => show({ kind: "detail", row: r }),
                    }}
                    badges={[status(r)]}
                    menu={job(r) ? menu(r) : undefined}
                    fields={
                      job(r)
                        ? [
                            {
                              label: t("date"),
                              value: (
                                <>
                                  {fmt.date(r.createdAt)}
                                  <span className="block text-xs text-slate-500 mt-1">{time(r.createdAt)}</span>
                                </>
                              ),
                            },
                            { label: t("count"), value: r.rowCount === null ? "—" : fmt.number(r.rowCount) },
                            { label: t("format"), value: <Badge label={r.format.toUpperCase()} /> },
                          ]
                        : [
                            {
                              label: t("period"),
                              value: (
                                <>
                                  {label(r.period)}
                                  <span className="op06-next-run">
                                    {r.state === "paused"
                                      ? t("paused")
                                      : r.nextRunAt
                                        ? t("nextShort") + ": " + fmt.date(r.nextRunAt)
                                        : "—"}
                                  </span>
                                </>
                              ),
                            },
                            { label: t("format"), value: <Badge label={r.format.toUpperCase()} /> },
                            { label: t("parametersShort"), value: summary(r) },
                          ]
                    }
                  />
                ))}
              </MobileCardList>
            ) : (
              <EmptyFiltered onReset={() => setQ(defaults(tab))} />
            )}{" "}
            {pagination}
          </div>
        ) : (
          <div className="imbc-card overflow-hidden">
            <table className="data-table op06-table">
              <colgroup>
                {(history ? [15, 39, 11, 9, 12, 14] : [23, 24, 19, 10, 16, 8]).map((w, i) => (
                  <col key={i} style={{ width: w + "%" }} />
                ))}
              </colgroup>
              <thead>
                <tr>
                  {header.map(([k, l], i) => (
                    <th
                      key={i}
                      scope="col"
                      aria-sort={
                        k ? (q.sort === k ? (q.order === "asc" ? "ascending" : "descending") : "none") : undefined
                      }
                    >
                      {k ? (
                        <button className="sort-header-button" data-sort-active={q.sort === k} onClick={() => sort(k)}>
                          <span title={t(l)}>{t(l)}</span>
                          <SortGlyph direction={q.sort === k ? q.order : null} />
                        </button>
                      ) : (
                        t(l)
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {page.items.map((r) => (
                  <tr
                    key={r.id}
                    className="hover:bg-slate-50/90 transition-colors cursor-pointer"
                    data-fa={job(r) ? "report-detail" : "subscription-detail"}
                    onClick={() => show({ kind: "detail", row: r })}
                  >
                    {job(r) ? (
                      <>
                        <td className="tabular-nums text-slate-700 whitespace-nowrap">
                          {fmt.date(r.createdAt)}
                          <span className="block text-xs text-slate-500 mt-1">{time(r.createdAt)}</span>
                        </td>
                        <td>
                          {title(r)}
                          {summary(r)}
                        </td>
                        <td className="tabular-nums font-medium text-slate-800">
                          {r.rowCount === null ? "—" : fmt.number(r.rowCount)}
                        </td>
                      </>
                    ) : (
                      <>
                        <td>{title(r)}</td>
                        <td>{summary(r)}</td>
                        <td className="text-slate-700 whitespace-nowrap">
                          {label(r.period)}
                          <span className="op06-next-run">
                            {r.state === "paused"
                              ? t("paused")
                              : r.nextRunAt
                                ? t("nextShort") + ": " + fmt.date(r.nextRunAt)
                                : "—"}
                          </span>
                        </td>
                      </>
                    )}
                    <td>
                      <Badge label={r.format.toUpperCase()} />
                    </td>
                    <td>{status(r)}</td>
                    <td className="row-actions-cell" onClick={(e) => e.stopPropagation()}>
                      <div className="op06-row-actions">
                        {job(r) && download(r)}
                        {menu(r)}
                      </div>
                    </td>
                  </tr>
                ))}
                {!page.items.length && (
                  <tr>
                    <td colSpan={6}>
                      <EmptyFiltered
                        scope={tab}
                        title={t(history ? "noExports" : "noSubs")}
                        subtitle={t("adjust")}
                        onReset={() => setQ(defaults(tab))}
                      />
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
            {pagination}
          </div>
        )}
      </>
    );
  const selected = view && "row" in view ? (page?.items.find((r) => r.id === view.row.id) ?? null) : null;
  return (
    <>
      <PortalTitle
        title={t("title")}
        subtitle={t("description")}
        actions={page && page.unfilteredTotal > 0 ? mainAction : null}
      />
      {mobile && !fromCatalogue && (
        <p className="mobile-desktop-hint">
          <Icon name="monitor" />
          <span>{t("desktopDelivery")}</span>
        </p>
      )}
      <Tabs
        scope="subscriptions"
        items={[
          ["subscriptions", t("subscriptions")],
          ["history", t("history")],
        ]}
        current={tab}
        onChange={switchTab}
      />
      <div className="space-y-5" data-cabinet-result={page ? "catalog-subscriptions" : undefined}>
        {contents}
      </div>
      {write.isError && <p role="alert">{t("uncertain")}</p>}
      {(permitted || (view?.kind === "create" && view.initialFilters && !denied)) &&
        view &&
        (!mobile || fromCatalogue || view.kind === "detail") &&
        (view.kind === "create" || view.kind === "once" || (view.kind === "edit" && selected && !job(selected))) && (
          <ExportSelectionForm
            scope={scope}
            me={me}
            mode={view.kind}
            initialFilters={view.kind === "create" ? view.initialFilters : undefined}
            visible={confirmed && !denied}
            onAcknowledgedOutOfView={() => show(null)}
            record={selected && !job(selected) ? selected : undefined}
            onClose={() => show(null)}
            onSaved={savedDone}
            onDenied={() => deny(true)}
          />
        )}
      {permitted && selected && view?.kind === "detail" && (
        <Panel
          open
          subscription
          kind={job(selected) ? "report-detail" : "subscription-detail"}
          icon={job(selected) ? "file-text" : "calendar-check"}
          title={t(job(selected) ? "reportDetails" : "subDetails")}
          onClose={() => show(null)}
          footer={
            <>
              {!mobile && !job(selected) && (
                <Button label={t("delete")} icon="trash" onClick={() => show({ kind: "delete", row: selected })} />
              )}
              <Button label={t("close")} data-fa="close-panel" />
              {job(selected)
                ? download(selected, true)
                : !mobile && (
                    <Button
                      primary
                      icon="pencil-simple"
                      label={t("edit")}
                      onClick={() => show({ kind: "edit", row: selected })}
                    />
                  )}
            </>
          }
        >
          <div className="space-y-5">
            {job(selected) ? (
              <>
                <div className="op06-report-heading">
                  <h3>{selected.name}</h3>
                  {status(selected)}
                </div>
                <div className="op06-report-meta">
                  <Property label={t("date")}>
                    <span className="tabular-nums">
                      {fmt.date(selected.createdAt)}
                      <span className="block">{time(selected.createdAt)}</span>
                    </span>
                  </Property>
                  <Property label={t("format")}>
                    <Badge label={selected.format.toUpperCase()} />
                  </Property>
                  <Property label={t("count")}>
                    <span className="tabular-nums">
                      {selected.rowCount === null ? "—" : fmt.number(selected.rowCount)}
                    </span>
                  </Property>
                </div>
                {details(selected)}
                {selected.expiresAt && <Property label={t("expires")}>{long.dateTime(selected.expiresAt)}</Property>}
              </>
            ) : (
              <>
                <Property label={t("selection")}>{selected.name}</Property>
                <div>{status(selected)}</div>
                <div className="grid grid-cols-2 gap-4">
                  <Property label={t("period")}>{label(selected.period)}</Property>
                  <Property label={t("format")}>
                    <Badge label={selected.format.toUpperCase()} />
                  </Property>
                </div>
                {details(selected)}
                <div className="subscription-delivery" data-subscription-delivery>
                  <Icon name="envelope-simple" />
                  <div>
                    <p>
                      {t("delivery")}: <strong>{me.user.email}</strong>
                    </p>
                    <small>{t("accountMail")}</small>
                  </div>
                </div>
                <Property label={t("createdOn")}>
                  <span className="tabular-nums">{fmt.date(selected.createdAt)}</span>
                </Property>
              </>
            )}
          </div>
        </Panel>
      )}
      {permitted && !mobile && selected && view?.kind === "delete" && (
        <Panel
          open
          alert
          kind="subscription-delete"
          icon="trash"
          title={t("deleteTitle")}
          onClose={() => show(null)}
          footer={
            <>
              <Button label={old("cancel")} data-fa="close-panel" />
              <Button
                danger
                icon="trash"
                label={t("delete")}
                disabled={write.isPending}
                onClick={() => write.mutate({ id: selected.id, state: "deleted" })}
              />
            </>
          }
        >
          {/* `subscription-delete` прототипа: название жирным и строка о сохранении готовых файлов. */}
          <div className="space-y-3">
            <p className="text-[13px] leading-relaxed text-slate-700">
              {t.rich("deleteLead", { name: selected.name, b: (chunks) => <strong className="text-slate-900">{chunks}</strong> })}
            </p>
            <p className="text-xs text-slate-500">{t("deleteKeep")}</p>
          </div>
        </Panel>
      )}
    </>
  );
}
