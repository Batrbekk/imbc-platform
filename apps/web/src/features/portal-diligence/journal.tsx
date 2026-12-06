import { isLegalFormCode, type SmeDiligenceRun } from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from "react-router";
import { useTranslations } from "use-intl";
import { PageTitle } from "@/components/app/page-title";
import { PortalPageTitle } from "@/portal/ui/page-title";
import { Panel } from "@/portal/ui/panel";
import { DataTable, SortGlyph } from "@/portal/ui/data-table";
import { EmptyState } from "@/portal/ui/empty-state";
import { FilterChips } from "@/portal/ui/filter-chips";
import { Pagination } from "@/portal/ui/pagination";
import { Button } from "@/portal/ui/button";
import { Badge } from "@/portal/ui/badge";
import { Property } from "@/portal/ui/property";
import { Icon } from "@/portal/ui/icon";
import { SearchInput } from "@/portal/ui/search-input";
import { Filter } from "@/portal/ui/filter";
import { PeriodFilter } from "@/portal/ui/period-filter";
import { Choice } from "@/portal/ui/choice";
import { MobileFilterDrawer } from "@/portal/ui/mobile-filter-drawer";
import { RowMenu } from "@/portal/ui/row-menu";
import { linkClass } from "@/portal/ui/field";
import { usePortalFormat } from "@/portal/ui/use-portal-format";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { useLiveRefresh, useRefreshOrigin, WORKFLOW_REFRESH_MS } from "@/lib/live-refresh";
import type { Me } from "@/lib/session";
import { useActor, identity, useClient, type Client } from "./client";
import { Feedback, ThreadLink } from "./card";
import { ReportPanel } from "./report";
import { JournalForm } from "./journal-form";
const scope = "smeChecks";
type JournalDraft = { risk: string[]; initiator: string[]; from: string; to: string; sort: string };
function Detail({ client, id, close }: { client: Client; id: string; close: () => void }) {
  const t = useTranslations("smeJournal"),
    o = useRefreshOrigin();
  const q = useQuery({
    queryKey: ["sme-journal-record", client.owner, client.instance, id],
    queryFn: ({ signal }) => client.journalRun(id, signal, o.passive.current),
    gcTime: 0,
    retry: false,
  });
  const item = q.isError ? undefined : q.data;
  useLiveRefresh(!!item && (item.state === "queued" || item.state === "running"), WORKFLOW_REFRESH_MS, () =>
    o.run(() => q.refetch({ throwOnError: true, cancelRefetch: false })),
  );
  if (item?.report)
    return (
      <ReportPanel
        report={item.report}
        company={item.companyName ?? item.bin}
        close={close}
        context={
          item.basis || item.threadId ? (
            <div className="sme-info">
              {item.basis ? (
                <>
                  <strong className="block text-xs font-medium text-slate-500">{t("basis")}</strong>
                  <p className="mt-1 text-[13px] text-slate-900 break-words">{item.basis}</p>
                </>
              ) : null}
              {item.threadId ? <ThreadLink threadId={item.threadId} /> : null}
            </div>
          ) : null
        }
      />
    );
  return (
    <Panel open title={t("show")} eyebrow={item?.companyName ?? undefined} kind="sme-dd-result" onClose={close}>
      {!item ? (
        <Feedback retry={q.isError ? () => void q.refetch() : undefined} />
      ) : (
        <div className="sme-form">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <Property label={t("bin")}>
              <span className="tabular-nums">{item.bin}</span>
            </Property>
            <Badge label={t(item.state)} tone={item.state === "failed" ? "danger" : item.state === "succeeded" ? "success" : "info"} />
          </div>
          {item.failure ? (
            <p role="alert" className="sme-error text-[13px]">
              {t(item.failure)}
            </p>
          ) : (
            <p className="text-[13px] text-slate-600">{t("progress")}</p>
          )}
          {item.basis ? (
            <div className="sme-info">
              <strong className="block text-xs font-medium text-slate-500">{t("basis")}</strong>
              <p className="mt-1 text-[13px] text-slate-900 break-words">{item.basis}</p>
            </div>
          ) : null}
          {item.threadId ? <ThreadLink threadId={item.threadId} /> : null}
        </div>
      )}
    </Panel>
  );
}
export function SmeJournalPage() {
  const m = useActor(),
    t = useTranslations("smeJournal"),
    p = useTranslations("portalDiligence");
  return (
    <>
      <PageTitle title={t("dd")} />
      {m === undefined ? (
        <Feedback />
      ) : m?.user.role === "expert" ? (
        <Journal me={m} key={identity(m)} />
      ) : (
        <p role="status">{p("denied")}</p>
      )}
    </>
  );
}
function Journal({ me }: { me: Me }) {
  const t = useTranslations("smeJournal"),
    c = useClient(me),
    f = usePortalFormat(),
    small = useSmallScreen(),
    origin = useRefreshOrigin(),
    nav = useNavigate(),
    [search, setSearch] = useSearchParams(),
    location = useLocation(),
    [prior, setPrior] = useState<SmeDiligenceRun>(),
    [draft, setDraft] = useState<JournalDraft | null>(null);
  const values = (key: string, allowed: string[]) => [
      ...new Set(search.getAll(key).filter((v) => allowed.includes(v))),
    ],
    risk = values("risk", ["green", "amber", "red"]),
    source = values("initiator", ["operator", "imbc"]);
  const current = search.get("run"),
    request = search.get("request"),
    show = search.get("new") === "1" || !!request,
    sort = values("sort", ["newest", "oldest", "name"])[0] ?? "newest",
    size = [10, 20, 50, 100].includes(Number(search.get("size"))) ? Number(search.get("size")) : 10,
    page = Math.max(1, Math.min(50000, Number.parseInt(search.get("page") ?? "", 10) || 1)),
    params = new URLSearchParams({ limit: String(size), offset: String((page - 1) * size), sort });
  for (const key of ["q", "from", "to"]) if (search.get(key)) params.set(key, search.get(key)!);
  for (const v of risk) params.append("risk", v);
  for (const v of source) params.append("initiator", v);
  const patch = (data: Record<string, string | string[] | null>, reset = true) => {
    const n = new URLSearchParams(search);
    if (reset) n.delete("page");
    for (const [k, v] of Object.entries(data)) {
      n.delete(k);
      for (const x of Array.isArray(v) ? v : [v]) if (x) n.append(k, x);
    }
    setSearch(n);
  };
  const q = useQuery({
    queryKey: ["sme-journal", c.owner, c.instance, params.toString()],
    queryFn: ({ signal }) => c.journal(params, signal, origin.passive.current),
    gcTime: 0,
    retry: false,
  });
  const data = q.isError ? undefined : q.data;
  const pending = useQuery({
    queryKey: ["sme-journal-inbox", c.owner, c.instance],
    queryFn: ({ signal }) => c.tasks("pending", 0, 20, signal, origin.passive.current),
    enabled: !!data?.summary.pendingRequests,
    gcTime: 0,
    retry: false,
  });
  // SME-07 → SME-04: «Провести проверку» in a DD request thread opens the run panel for that request.
  const fromThread = search.get("thread") ? pending.data?.items.find((v) => v.threadId === search.get("thread")) : undefined;
  useEffect(() => {
    if (fromThread) patch({ request: small ? null : fromThread.id, thread: null }, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromThread?.id]);
  useLiveRefresh(!show && !current && !q.isError, WORKFLOW_REFRESH_MS, () =>
    origin.run(async () => {
      await q.refetch({ throwOnError: true, cancelRefetch: false });
      if (data?.summary.pendingRequests) await pending.refetch({ throwOnError: true, cancelRefetch: false });
    }),
  );
  const open = (v: SmeDiligenceRun) => patch({ run: v.id }, false),
    close = () => {
      setPrior(undefined);
      patch({ run: null, request: null, new: null }, false);
    };
  if (data && page > 1 && (page - 1) * size >= data.total) {
    const n = new URLSearchParams(search);
    n.set("page", String(Math.max(1, Math.ceil(data.total / size))));
    return <Navigate replace to={{ search: n.toString() }} />;
  }
  const badge = (v: SmeDiligenceRun) => {
    const state = v.risk === "green" ? "low" : v.risk === "amber" ? "medium" : v.risk === "red" ? "high" : null;
    const label = state ? t(state) : v.state === "succeeded" ? t("unknown") : t(v.state);
    // A-12 (SME-04): the status reads in full on one line (Badge nowrap, Hug); the column is sized for the longest one.
    return (
      <Badge
        label={label}
        tone={state === "low" ? "success" : state === "medium" ? "warning" : state === "high" ? "danger" : "neutral"}
      />
    );
  };
  const menu = (v: SmeDiligenceRun) => (
    <RowMenu
      name={v.companyName ?? v.bin}
      fa="sme-dd-menu"
      fv={v.id}
      items={[
        { id: "sme-report", label: t(v.reportId ? "report" : "show"), icon: "file-text", onSelect: () => open(v) },
        ...(v.profileId
          ? [
              {
                id: "sme-profile",
                label: t("company"),
                icon: "buildings",
                onSelect: () => nav("/companies/" + v.profileId),
              },
            ]
          : []),
        ...(!small && ["failed", "succeeded"].includes(v.state)
          ? [
              {
                id: "sme-recheck",
                label: t("update"),
                icon: "arrow-clockwise",
                onSelect: () => {
                  setPrior(v);
                  patch({ new: "1" }, false);
                },
              },
            ]
          : []),
      ]}
    />
  );
  const footer = data ? (
    <Pagination
      scope={scope}
      page={page}
      pageSize={size}
      total={data.total}
      onPage={(v) => patch({ page: String(v) }, false)}
      onPageSize={(v) => patch({ size: String(v) })}
    />
  ) : null;
  const sourceLabel = (v: SmeDiligenceRun) =>
    v.initiator ? t(v.initiator === "operator" ? "operatorSource" : "imbcSource") : t("unknown");
  const companyCell = (v: SmeDiligenceRun) => (
    <div className="sme-cell">
      <strong>
        {v.profileId ? (
          <Link className={small ? "sme-link inline-flex min-h-11 items-center align-top" : "sme-link"} to={"/companies/" + v.profileId}>
            {v.companyName ?? t("unknown")}
          </Link>
        ) : (
          (v.companyName ?? t("unknown"))
        )}
      </strong>
      <small>
        {v.bin}
        {!v.profileId ? " / " + t("outside") : ""}
      </small>
    </div>
  );
  return (
    <section className="space-y-5" data-screen="SME-04" data-journal-total={data?.total}>
      <PortalPageTitle
        title={t("dd")}
        subtitle={t("ddSub")}
        actions={
          !small ? (
            <Button
              primary
              icon="plus"
              label={t("newDD")}
              onClick={() => {
                setPrior(undefined);
                patch({ new: "1", request: null }, false);
              }}
            />
          ) : null
        }
      />
      {data ? (
        <div className="sme-kpis">
          {(
            [
              // A-10 (M-05.1): the KPI counts completed checks of the whole journal, not the rows of the filtered table.
              ["checks", "reports", "files"],
              ["lowRisk", "lowRisk", "shield-check"],
              ["otherRisk", "otherRisk", "warning-circle"],
              ["fromOperators", "pendingRequests", "tray"],
            ] as const
          ).map(([key, n, icon]) => (
            <article key={key} className="kpi-card sme-kpi">
              <span className="sme-kpi-head">
                <span>{t(key)}</span>
                <span className="sme-kpi-icon">
                  <Icon name={icon} />
                </span>
              </span>
              <strong className="kpi-value tabular-nums" data-journal-stat={n}>{f.number(data.summary[n])}</strong>
              {n === "reports" ? <small className="text-xs text-slate-500">{t("checksScope")}</small> : null}
            </article>
          ))}
        </div>
      ) : null}
      {data && data.summary.pendingRequests > 0 ? (
        <section className="imbc-card sme-block">
          <header>
            <h2 className="section-title">{t("inboxDD")}</h2>
          </header>
          {pending.isError ? (
            <Feedback retry={() => void pending.refetch()} />
          ) : pending.data ? (
            <div>
              <ul className="sme-list">
                {pending.data.items.map((v) => (
                  <li key={v.id}>
                    <div className="sme-cell">
                      <strong>{v.companyName}</strong>
                      {/* sme.js `diligence`: БИН, автор, организация оператора, дата и тема запроса — одной строкой. */}
                      <small>
                        {[v.bin, v.authorName, v.organizationName, f.date(v.createdAt), v.subject].filter(Boolean).join(", ")}
                      </small>
                    </div>
                    {!small ? (
                      <Button
                        small
                        icon="shield-check"
                        label={t("run")}
                        onClick={() => patch({ request: v.id, new: null }, false)}
                      />
                    ) : (
                      <span className="text-[13px]">
                        <ThreadLink threadId={v.threadId} />
                      </span>
                    )}
                  </li>
                ))}
              </ul>
              {/* Очередь запросов (OP-03, путь специалиста; принято в delta) — вне макета, ссылка в подвале блока. */}
              <footer className="sme-block-footer">
                <Link className={linkClass} to="/imbc/due-diligence/tasks">
                  {t("queue")}
                </Link>
              </footer>
            </div>
          ) : (
            <Feedback />
          )}
        </section>
      ) : null}
      <h2 className="section-title">{t(data?.items.some((v) => v.state !== "succeeded") ? "journal" : "checks")}</h2>
      <MobileFilterDrawer
        scope={scope}
        count={risk.length + source.length + Number(!!search.get("from") || !!search.get("to"))}
        desktopPanelClass="filter-panel sme-filter"
        search={<SearchInput value={search.get("q") ?? ""} placeholder={t("find")} onChange={(v) => patch({ q: v })} />}
        onOpen={() => setDraft({ risk, initiator: source, from: search.get("from") ?? "", to: search.get("to") ?? "", sort })}
        onApply={() => {
          if (draft) patch({ risk: draft.risk, initiator: draft.initiator, from: draft.from || null, to: draft.to || null, sort: draft.sort });
          setDraft(null);
        }}
        onCancel={() => setDraft(null)}
        onReset={() => setDraft((d) => (d ? { ...d, risk: [], initiator: [], from: "", to: "" } : d))}
      >
        {(searchField) => {
          // sme.js `filterBar`: on a phone the facets are edited as a draft inside the «Фильтры» sheet.
          const f = draft ?? { risk, initiator: source, from: search.get("from") ?? "", to: search.get("to") ?? "", sort };
          const set = (next: Partial<JournalDraft>) =>
            draft
              ? setDraft({ ...draft, ...next })
              : patch(
                  Object.fromEntries(
                    Object.entries(next).map(([k, v]) => [k, Array.isArray(v) ? v : v || null]),
                  ) as Record<string, string | string[] | null>,
                );
          return (
            <>
              {searchField}
              <Filter
                id={scope + "-risk"}
                label={t("risk")}
                options={(["green", "amber", "red"] as const).map((v, i) => ({
                  value: v,
                  label: t((["low", "medium", "high"] as const)[i]!),
                }))}
                value={f.risk}
                onChange={(v) => set({ risk: v.map(String) })}
              />
              <Filter
                id={scope + "-source"}
                label={t("initiator")}
                options={["operator", "imbc"].map((v) => ({
                  value: v,
                  label: t(v === "operator" ? "operatorSource" : "imbcSource"),
                }))}
                value={f.initiator}
                onChange={(v) => set({ initiator: v.map(String) })}
              />
              <PeriodFilter scope={scope} value={{ from: f.from, to: f.to }} onChange={(v) => set(v)} />
              <span className="sme-sort">
                <Choice
                  id={scope + "-sort"}
                  ariaLabel={t("sort")}
                  iconSvg={<SortGlyph direction={f.sort === "oldest" ? "asc" : "desc"} />}
                  value={f.sort}
                  options={["newest", "oldest", "name"].map((v) => ({ value: v, label: t(v === "name" ? "nameSort" : v) }))}
                  onChange={(v) => set({ sort: v })}
                />
              </span>
              {!draft ? (
                <FilterChips
                  scope={scope}
                  state={{
                    q: search.get("q") ?? "",
                    from: search.get("from") ?? "",
                    to: search.get("to") ?? "",
                    filters: { risk, initiator: source },
                  }}
                  facets={{
                    risk: ["green", "amber", "red"].map((value, i) => ({ value, label: t(["low", "medium", "high"][i]!) })),
                    initiator: ["operator", "imbc"].map((value) => ({
                      value,
                      label: t(value === "operator" ? "operatorSource" : "imbcSource"),
                    })),
                  }}
                  onRemove={(k, v) => patch({ [k]: (k === "risk" ? risk : source).filter((x) => x !== v) })}
                  onClearPeriod={() => patch({ from: null, to: null })}
                  onReset={() => patch({ risk: null, initiator: null, from: null, to: null, q: null })}
                />
              ) : null}
            </>
          );
        }}
      </MobileFilterDrawer>
      {!data ? (
        <Feedback retry={q.isError ? () => void q.refetch() : undefined} />
      ) : !data.items.length ? (
        <EmptyState icon="shield-check" title={t("noItems")} />
      ) : small ? (
        <ul className="mobile-card-list">
          {data.items.map((v) => (
            <li key={v.id} className="mobile-row-card card">
              <header className="mobile-card-header">
                <div className="mobile-card-heading">{companyCell(v)}</div>
                {menu(v)}
              </header>
              <dl className="mobile-card-fields">
                {[
                  [t("risk"), badge(v)],
                  [t("checkedOn"), v.checkedAt ? f.date(v.checkedAt) : "—"],
                  [t("source"), sourceLabel(v)],
                  [t("owner"), v.expertName ?? "—"],
                ].map(([k, value]) => (
                  <div className="mobile-card-field" key={String(k)}>
                    <dt className="mobile-card-label">{k}</dt>
                    <dd className="mobile-card-value">{value}</dd>
                  </div>
                ))}
              </dl>
            </li>
          ))}
        </ul>
      ) : (
        <DataTable
          rows={data.items}
          rowKey={(v) => v.id}
          empty={t("noItems")}
          columnWidths={[25, 19, 12, 16, 18, 10]}
          columns={[
            {
              id: "company",
              header: t("companyBin"),
              cell: companyCell,
            },
            { id: "risk", header: t("risk"), cell: badge },
            { id: "checked", header: t("checkedOn"), cell: (v) => (v.checkedAt ? f.date(v.checkedAt) : "—") },
            { id: "source", header: t("source"), cell: sourceLabel },
            { id: "owner", header: t("owner"), cell: (v) => v.expertName ?? "—" },
          ]}
          rowActions={menu}
        />
      )}
      {footer}
      {current ? (
        <Detail client={c} id={current} close={close} />
      ) : show ? (
        <JournalForm
          key={request ?? prior?.id ?? "new"}
          client={c}
          me={me}
          prior={prior}
          preset={presetCompany(location.state)}
          request={request ?? undefined}
          close={close}
          saved={(v) => {
            setPrior(undefined);
            patch({ new: null, request: null, run: v.id }, false);
            void q.refetch();
          }}
        />
      ) : null}
    </section>
  );
}

/** Компания из меню ⋯ каталога («Провести Due Diligence»): только из состояния истории, не из адреса. */
function presetCompany(state: unknown) {
  const value = (state as { ddCompany?: unknown } | null)?.ddCompany as Record<string, unknown> | undefined;
  return value && typeof value.profileId === "string" && typeof value.bin === "string" && typeof value.name === "string"
    ? { profileId: value.profileId, bin: value.bin, name: value.name, legalForm: isLegalFormCode(value.legalForm) ? value.legalForm : null }
    : undefined;
}
