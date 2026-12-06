import { AGAR_PROGRAM_STATUSES, agarRosterPageSchema, type AgarRosterPage, type AgarRosterParticipant } from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, Navigate, useLocation, useSearchParams } from "react-router";
import { useTranslations } from "use-intl";

import { PageTitle } from "@/components/app/page-title";
import { identity, staffAllowed } from "@/features/agar-cdp/data";
import { AGAR_STATUS_ORDER, AGAR_STATUS_TONE } from "@/features/operator-overview/agar-status";
import { useFormat } from "@/i18n/format";
import { api, ApiError } from "@/lib/api";
import { useMe } from "@/lib/session";
import { Button } from "@/portal/ui/button";
import { DataTable } from "@/portal/ui/data-table";
import { EmptyFiltered, EmptyState } from "@/portal/ui/empty-state";
import { Choice } from "@/portal/ui/choice";
import { MobileFilterDrawer } from "@/portal/ui/mobile-filter-drawer";
import { PortalPageTitle } from "@/portal/ui/page-title";
import { Pagination } from "@/portal/ui/pagination";
import { SearchInput } from "@/portal/ui/search-input";
import { SkeletonCards, SkeletonTable } from "@/portal/ui/skeleton";
import { usePortalFormat } from "@/portal/ui/use-portal-format";
import { useSmallScreen } from "@/portal/ui/use-small-screen";

/**
 * Реестр участников программы AGAR/CDP (IMBC-23/24, OP-01; комментарий Специалиста IMBC от 03.12.2026): все компании
 * годового состава, сводка по тем же четырём статусам, что в блоке AGAR на «Обзоре» (клик по статусу фильтрует), поиск
 * по названию и БИН, фильтры года и статуса. Читают SME и ГД IMBC (`imbc_records.read`); решает сервер (GEN-08).
 */
type Status = (typeof AGAR_PROGRAM_STATUSES)[number];
type Draft = { year: string; status: string };
const scope = "agarRoster";
const SIZES = [10, 20, 50, 100];
const isStatus = (value: string | null): value is Status => AGAR_PROGRAM_STATUSES.some((s) => s === value);

async function readRoster(params: URLSearchParams, signal: AbortSignal) {
  const parsed = agarRosterPageSchema.safeParse(await api(`/v1/imbc/agar-participants?${params}`, { signal }));
  if (!parsed.success) throw new ApiError(503, "invalid_response", "");
  return parsed.data;
}

export function AgarRosterPage() {
  const me = useMe(),
    t = useTranslations("agarRoster");
  return (
    <>
      <PageTitle title={t("title")} />
      {me.isPending ? (
        <p role="status">{t("loading")}</p>
      ) : me.data && staffAllowed(me.data) ? (
        <Roster key={identity(me.data)} />
      ) : (
        <p role="status">{t("denied")}</p>
      )}
    </>
  );
}

function Roster() {
  const t = useTranslations("agarRoster"),
    statusLabel = useTranslations("portal.overview.agar.status"),
    f = usePortalFormat(),
    format = useFormat(),
    small = useSmallScreen(),
    [search, setSearch] = useSearchParams(),
    location = useLocation(),
    [draft, setDraft] = useState<Draft | null>(null);
  const yearParam = /^[2-9]\d{3}$/.test(search.get("year") ?? "") ? search.get("year")! : "",
    status = isStatus(search.get("status")) ? (search.get("status") as Status) : null,
    q = (search.get("q") ?? "").slice(0, 200),
    size = SIZES.includes(Number(search.get("size"))) ? Number(search.get("size")) : 20,
    page = Math.max(1, Math.min(50000, Number.parseInt(search.get("page") ?? "", 10) || 1));
  const params = new URLSearchParams({ limit: String(size), offset: String((page - 1) * size) });
  if (yearParam) params.set("year", yearParam);
  if (status) params.set("status", status);
  if (q.trim()) params.set("q", q.trim());
  const patch = (next: Record<string, string | null>, reset = true) => {
    const n = new URLSearchParams(search);
    if (reset) n.delete("page");
    for (const [k, v] of Object.entries(next)) {
      if (v) n.set(k, v);
      else n.delete(k);
    }
    setSearch(n);
  };
  const query = useQuery({
    queryKey: ["agar-roster", params.toString()],
    queryFn: async ({ signal }) => ({ status, page: await readRoster(params, signal) }),
    // The summary stays while a new filter loads, without a blank flash.
    placeholderData: (previous) => previous,
    gcTime: 0,
    retry: false,
  });
  const answer = query.isError ? undefined : query.data;
  const data: AgarRosterPage | undefined = answer?.page;
  // A-28 (pack 2, SYS-07): the table, its counter and pagination belong to the pressed KPI. While the answer of another
  // KPI is still on screen as a placeholder, the summary stays and the table is a skeleton — never the old rows.
  const listed: AgarRosterPage | undefined = answer && answer.status === status ? answer.page : undefined;
  if (listed && page > 1 && (page - 1) * size >= listed.total && listed.total > 0) {
    const n = new URLSearchParams(search);
    n.set("page", String(Math.max(1, Math.ceil(listed.total / size))));
    return <Navigate replace to={{ search: n.toString() }} />;
  }
  const year = data ? String(data.year) : yearParam;
  const years = data ? [...new Set([data.year, ...data.years])].sort((a, b) => b - a) : [];
  const filtered = !!status || !!q.trim();
  const badge = (value: Status) => <span className={`agar-badge agar-tone-${AGAR_STATUS_TONE[value]}`}>{statusLabel(value)}</span>;
  const company = (v: AgarRosterParticipant) => (
    <div className="sme-cell">
      <strong>
        <Link
          className={small ? "sme-link inline-flex min-h-11 items-center align-top" : "sme-link"}
          to={`/imbc/profiles/${v.profileId}/agar-cdp`}
          // B-05, B-41: карточка возвращает в эту выборку и показывает ту же метку видимости.
          state={{ from: `/imbc/agar-cdp${location.search}`, catalogued: v.catalogued }}
          aria-label={t("open", { company: v.organizationName })}
        >
          {v.organizationName}
        </Link>
      </strong>
      {!v.catalogued ? <small>{t("notCatalogued")}</small> : null}
    </div>
  );
  const records = (v: AgarRosterParticipant) => (v.records ? f.number(v.records) : "—");
  const yearChoice = (value: string, set: (v: string) => void) => (
    <Choice
      id={scope + "-year"}
      prefix={t("year")}
      value={value}
      options={years.map((y) => ({ value: String(y), label: String(y) }))}
      onChange={set}
    />
  );
  const statusChoice = (value: string, set: (v: string) => void) => (
    <Choice
      id={scope + "-status"}
      prefix={t("status")}
      value={value}
      options={[
        { value: "", label: t("allStatuses") },
        ...AGAR_STATUS_ORDER.map((s) => ({ value: s, label: statusLabel(s) })),
      ]}
      onChange={set}
    />
  );
  return (
    <section className="space-y-5" data-screen="AGAR-REG" data-roster-total={data?.total}>
      <PortalPageTitle title={t("title")} subtitle={t("subtitle", { year: year || "—" })} />
      {data ? (
        <div className="agar-kpis" role="group" aria-label={t("summary", { year: String(data.year) })}>
          {(["all", ...AGAR_STATUS_ORDER] as const).map((key) => {
            const count = key === "all" ? data.summaryTotal : data.counts[key];
            const pressed = key === "all" ? !status : status === key;
            return (
              <button
                key={key}
                type="button"
                className={`agar-kpi agar-tone-${key === "all" ? "all" : AGAR_STATUS_TONE[key]}`}
                data-agar-kpi={key}
                aria-pressed={pressed}
                onClick={() => patch({ status: key === "all" || status === key ? null : key })}
              >
                <span className="agar-kpi-label">
                  {key !== "all" && <span className="agar-dot" aria-hidden="true" />}
                  {key === "all" ? t("total") : statusLabel(key)}
                </span>
                <strong className="kpi-number tabular-nums">{f.number(count)}</strong>
                <span className="agar-kpi-caption">{data.summaryTotal ? format.percent(count / data.summaryTotal) : "—"}</span>
              </button>
            );
          })}
        </div>
      ) : null}
      <MobileFilterDrawer
        scope={scope}
        count={Number(!!status) + Number(!!yearParam)}
        desktopPanelClass="filter-panel sme-filter"
        search={<SearchInput value={q} placeholder={t("find")} onChange={(v) => patch({ q: v })} />}
        onOpen={() => setDraft({ year, status: status ?? "" })}
        onApply={() => {
          if (draft) patch({ year: draft.year || null, status: draft.status || null });
          setDraft(null);
        }}
        onCancel={() => setDraft(null)}
        onReset={() => setDraft((d) => (d ? { year: "", status: "" } : d))}
      >
        {(searchField) => {
          const current = draft ?? { year, status: status ?? "" };
          const set = (next: Partial<Draft>) =>
            draft
              ? setDraft({ ...draft, ...next })
              : patch(Object.fromEntries(Object.entries(next).map(([k, v]) => [k, v || null])));
          return (
            <>
              {searchField}
              {years.length ? yearChoice(current.year, (v) => set({ year: v })) : null}
              {statusChoice(current.status, (v) => set({ status: v }))}
              {!draft && filtered ? (
                <Button small icon="x" label={t("reset")} onClick={() => patch({ status: null, q: null })} />
              ) : null}
            </>
          );
        }}
      </MobileFilterDrawer>
      {!data ? (
        query.isError ? (
          <div role="alert" className="imbc-card p-5">
            <p className="text-[13px]">{t("loadError")}</p>
            <Button small icon="arrow-clockwise" label={t("retry")} onClick={() => void query.refetch()} />
          </div>
        ) : (
          <p role="status">{t("loading")}</p>
        )
      ) : !listed ? (
        <div aria-busy="true" role="status" aria-label={t("loading")}>
          {small ? <SkeletonCards /> : <SkeletonTable />}
        </div>
      ) : !listed.items.length ? (
        filtered ? (
          <EmptyFiltered scope={scope} onReset={() => patch({ status: null, q: null })} />
        ) : (
          <EmptyState icon="chart-line-up" title={t("empty", { year: String(data.year) })} subtitle={t("emptyHint")} />
        )
      ) : small ? (
        <ul className="mobile-card-list">
          {listed.items.map((v) => (
            <li key={v.profileId} className="mobile-row-card card" data-roster-row={v.profileId}>
              <header className="mobile-card-header">
                <div className="mobile-card-heading">{company(v)}</div>
              </header>
              <dl className="mobile-card-fields">
                {(
                  [
                    [t("bin"), <span className="tabular-nums">{v.bin ?? "—"}</span>],
                    [t("status"), badge(v.status)],
                    [t("year"), String(v.year)],
                    [t("records"), records(v)],
                    [t("updated"), f.date(v.updatedAt)],
                  ] as const
                ).map(([k, value]) => (
                  <div className="mobile-card-field" key={k}>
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
          rows={listed.items}
          rowKey={(v) => v.profileId}
          empty={t("empty", { year: String(data.year) })}
          columnWidths={[32, 14, 8, 18, 13, 15]}
          columns={[
            { id: "company", header: t("company"), cell: company },
            { id: "bin", header: t("bin"), cell: (v) => <span className="tabular-nums">{v.bin ?? "—"}</span> },
            { id: "year", header: t("year"), cell: (v) => <span className="tabular-nums">{v.year}</span> },
            { id: "status", header: t("status"), cell: (v) => badge(v.status) },
            { id: "records", header: t("records"), cell: records },
            { id: "updated", header: t("updated"), cell: (v) => f.date(v.updatedAt) },
          ]}
        />
      )}
      {listed && listed.total > 0 ? (
        <Pagination
          scope={scope}
          page={page}
          pageSize={size}
          total={listed.total}
          onPage={(v) => patch({ page: String(v) }, false)}
          onPageSize={(v) => patch({ size: String(v) })}
        />
      ) : null}
      {listed && !filtered && listed.items.length ? <p className="text-[13px] text-slate-600">{t("note")}</p> : null}
    </section>
  );
}
