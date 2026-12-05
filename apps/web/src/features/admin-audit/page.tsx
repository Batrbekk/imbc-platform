// ADM-06 «Журнал аудита» администратора: перенос `auditView` / `auditDetail` / `export` из js/roles/admin.js.
// AUD-03 (delta v1.4): полный журнал с типом события, IP и «До/После»; CSV без IP до решения владельца.
import {
  ADMIN_AUDIT_KINDS,
  AUDIT_EXPORT_MAX_ROWS,
  CATALOG_DOWNLOAD_CONTEXT_HEADER,
  directorAuditDetailSchema,
  directorAuditPageSchema,
  ROLES,
  type DirectorAuditDetail,
  type DirectorAuditEvent,
} from "@imbc/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { keepPreviousWithin } from "@/lib/keep-previous";
import { Refreshing } from "@/portal/ui/refreshing";
import { type ReactNode, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { useTranslations } from "use-intl";

import { PageTitle } from "@/components/app/page-title";
import {
  catalogSessionProof,
  readCatalog,
  staleCatalogSession,
  type CatalogAuthority,
} from "@/features/catalog-downloads/session-proof";
import { useAuditLabels } from "@/features/director-audit/labels";
import { localizeAuditCsv, useAuditCsvLabels } from "@/features/director-audit/csv";
import { auditParams, patchAuditParams, readAuditParams } from "@/features/director-audit/params";
import { useFormat } from "@/i18n/format";
import { ApiError } from "@/lib/api";
import { Badge } from "@/portal/ui/badge";
import { Button } from "@/portal/ui/button";
import { DataTable } from "@/portal/ui/data-table";
import { EmptyFiltered } from "@/portal/ui/empty-state";
import { ErrorState } from "@/portal/ui/error-state";
import { Filter } from "@/portal/ui/filter";
import { InlineReset } from "@/portal/ui/filter-chips";
import { MobileCardEmpty, MobileCardList, MobileRowCard } from "@/portal/ui/mobile-cards";
import { MobileFilterDrawer } from "@/portal/ui/mobile-filter-drawer";
import { PortalPageTitle } from "@/portal/ui/page-title";
import { Pagination } from "@/portal/ui/pagination";
import { Panel } from "@/portal/ui/panel";
import { PeriodFilter } from "@/portal/ui/period-filter";
import { Property } from "@/portal/ui/property";
import { RowMenu } from "@/portal/ui/row-menu";
import { SearchInput } from "@/portal/ui/search-input";
import { SkeletonTable } from "@/portal/ui/skeleton";
import { useSmallScreen } from "@/portal/ui/use-small-screen";

const base = "/v1/audit/director/events";
const scope = "adminAudit";
/** `roleTone` прототипа. */
const roleTone: Record<string, string> = {
  operator: "info",
  observer: "neutral",
  director: "info",
  manufacturer: "success",
  expert: "info",
  administrator: "warning",
};
const resultTone = { success: "success", denied: "warning", failed: "danger", other: "neutral" } as const;
type Change = Record<string, string | string[] | null>;

function useAdminLabels() {
  const t = useTranslations("adminAudit"),
    director = useAuditLabels();
  return {
    ...director,
    action: (code: string) => {
      const key = "action." + code.replaceAll(".", "_");
      return t.has(key) ? t(key) : director.action(code);
    },
    role: (role: string | null) => t("roles." + (role && role in roleTone ? role : "unknown")),
    object: (e: DirectorAuditEvent) => {
      if (e.object.name) return e.object.name;
      return t.has("type." + e.object.type) ? t("type." + e.object.type) : director.object(e.object.type);
    },
  };
}

function RoleBadge({ role }: { role: string | null }) {
  const labels = useAdminLabels();
  return <Badge label={labels.role(role)} tone={role ? (roleTone[role] ?? "neutral") : "neutral"} />;
}

/** Рабочая область журнала: вызывается из `PortalAuditPage` для администратора после тех же проверок сеанса. */
export function AdminAuditWorkspace({ authority }: { authority: CatalogAuthority }) {
  const t = useTranslations("adminAudit"),
    audit = useTranslations("audit"),
    fmt = useFormat(),
    labels = useAdminLabels(),
    csvLabels = useAuditCsvLabels({ action: labels.action, role: labels.role }),
    mobile = useSmallScreen(),
    client = useQueryClient(),
    [params, set] = useSearchParams();
  // Ссылка с обзора `?event=<id>` открывает карточку события; сам параметр в фильтр не входит.
  const linked = params.get("event");
  const filterParams = new URLSearchParams(params);
  filterParams.delete("event");
  const signature = filterParams.toString();
  const [selected, select] = useState<string | null>(linked);
  const [download, setDownload] = useState<"idle" | "pending" | "failed" | "tooLarge">("idle");
  const [lastSelection, setLastSelection] = useState(signature);
  if (lastSelection !== signature) {
    setLastSelection(signature);
    setDownload("idle");
    select(null);
  }
  const current = useRef<AbortController | null>(null);
  useLayoutEffect(
    () => () => {
      current.current?.abort();
      current.current = null;
    },
    [signature],
  );
  // 20 rows per page on every width, as in the design (`ui.pageRows`).
  const parsed = readAuditParams(filterParams, false),
    query = parsed.success ? parsed.data : undefined;
  const serialize = (csv: boolean) => {
    if (!query) return "";
    const p = new URLSearchParams(auditParams(query, csv));
    for (const kind of query.kinds) p.append("kinds", kind);
    return p.toString();
  };
  const listQuery = serialize(false),
    fileQuery = serialize(true);
  const key = ["admin-audit", authority.identity, authority.proof];
  const list = useQuery({
    queryKey: [...key, listQuery],
    enabled: !!query,
    gcTime: 0,
    // Owner's remarks 03.12.2026: a new filter or page keeps the shown events (same proof) until the answer.
    placeholderData: keepPreviousWithin(key),
    retry: false,
    queryFn: async ({ signal }) =>
      directorAuditPageSchema.parse(await readCatalog(client, authority, base + "?" + listQuery, signal)),
  });
  const details = useQuery({
    queryKey: [...key, "event", selected],
    enabled: !!selected,
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      const data = directorAuditDetailSchema.parse(
        await readCatalog(client, authority, base + "/" + encodeURIComponent(selected!), signal),
      );
      if (data.id !== selected) throw Error("Unexpected audit event");
      return data;
    },
  });
  const change = (patch: Change, reset = true) => {
    const next = patchAuditParams(filterParams, patch, reset);
    set(next);
  };
  const resetAll = () => set({});
  const data = list.isError ? undefined : list.data;

  // P1-09: the list's total tells before the request whether one CSV can hold the selection.
  const overLimit = !!data && data.total > AUDIT_EXPORT_MAX_ROWS;
  const exportFile = async () => {
    if (!query || !data || !data.total || overLimit || current.current || mobile) return;
    const proof = catalogSessionProof(client, authority.identity, authority.proof);
    if (!proof) return;
    const req = new AbortController();
    current.current = req;
    setDownload("pending");
    const fresh = () => proof.current() && !req.signal.aborted && current.current === req;
    try {
      const res = await fetch("/api" + base + "/export?" + fileQuery, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        headers: { accept: "text/csv", [CATALOG_DOWNLOAD_CONTEXT_HEADER]: authority.identity },
        signal: req.signal,
      });
      if (!fresh()) return;
      if (res.status === 413) {
        setDownload("tooLarge");
        return;
      }
      if (!res.ok) {
        if (staleCatalogSession(res.status, (await res.json().catch(() => null))?.code)) {
          proof.refuse(true);
          return;
        }
        throw new Error("CSV unavailable");
      }
      if (res.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "text/csv")
        throw new Error("Unexpected media");
      const text = await res.text();
      if (!fresh()) return;
      if (!text) throw Error("Empty CSV");
      // LANG-01/02: headers and event codes in the interface language.
      const file = new Blob([localizeAuditCsv(text, csvLabels)], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(file);
      try {
        const link = document.createElement("a");
        link.href = url;
        link.download = "IMBC-audit.csv";
        document.body.append(link);
        try {
          link.click();
        } finally {
          link.remove();
        }
      } finally {
        const revoke = URL.revokeObjectURL.bind(URL);
        setTimeout(() => revoke(url), 1000);
      }
      setDownload("idle");
    } catch {
      if (fresh()) setDownload("failed");
    } finally {
      if (current.current === req) current.current = null;
    }
  };
  // `desktopButton` прототипа: выгрузка только на компьютере (NFR-14).
  // C-48 (SYS-05): an empty selection has nothing to export — the button is off and says why.
  const nothing = !!data && data.total === 0;
  const exportButton =
    !mobile && data ? (
      <>
        <Button
          label={t(download === "pending" ? "exporting" : "export")}
          icon="download-simple"
          disabled={download === "pending" || overLimit || nothing}
          title={nothing ? t("exportEmpty") : undefined}
          aria-describedby={overLimit ? "admin-audit-export-limit" : nothing ? "admin-audit-export-empty" : undefined}
          onClick={() => void exportFile()}
        />
        {nothing ? (
          <span id="admin-audit-export-empty" className="sr-only">
            {t("exportEmpty")}
          </span>
        ) : null}
      </>
    ) : undefined;

  const failed = (err: unknown, retry: () => void) => (
    <ErrorState
      title={err instanceof ApiError && [401, 403, 404, 409].includes(err.status) ? audit("forbidden") : audit("error")}
      onRetry={retry}
    />
  );
  return (
    <section data-screen="ADM-06" className="admin-page space-y-5">
      <PageTitle title={t("title")} />
      <PortalPageTitle title={t("title")} subtitle={t("subtitle")} actions={exportButton} />
      {!mobile && overLimit && (
        <p id="admin-audit-export-limit" role="status" className="admin-secondary">
          {t("exportLimit", { total: fmt.number(data.total), limit: fmt.number(AUDIT_EXPORT_MAX_ROWS) })}
        </p>
      )}
      {(download === "failed" || download === "tooLarge") && (
        <p role="alert" className="admin-error">
          {t(download === "tooLarge" ? "exportTooLarge" : "exportError")}
        </p>
      )}
      {!query ? (
        <div role="alert" className="imbc-card p-4">
          {t("invalid")} <Button small label={t("reset")} onClick={resetAll} />
        </div>
      ) : (
        <>
          <Toolbar query={query} change={change} reset={resetAll} />
          {list.isError ? (
            failed(list.error, () => void list.refetch())
          ) : !data ? (
            <SkeletonTable />
          ) : (
            <Refreshing busy={list.isPlaceholderData} dim><Rows data={data} mobile={mobile} open={select} reset={resetAll} change={change} /></Refreshing>
          )}
        </>
      )}
      {selected && (
        <EventPanel
          close={() => {
            select(null);
            if (linked) set(filterParams, { replace: true });
          }}
          entry={details.isError ? undefined : details.data}
          status={
            details.isError ? failed(details.error, () => void details.refetch()) : details.isPending ? <SkeletonTable /> : null
          }
          labels={labels}
          fmt={fmt}
        />
      )}
    </section>
  );
}

type Query = NonNullable<ReturnType<typeof readAuditParams>["data"]>;

/**
 * `filter-panel` прототипа: поиск, «Роль», «Тип события», «Период», сброс; на телефоне — шторка «Фильтры».
 * P2-17: как в `auditView` (чипы — только у черновиков выгрузок, `F.isDraftScope`), активное условие видно в самом
 * фильтре, а общий сброс — один, `InlineReset`; отдельной строки чипов с повторным «Сбросить» нет.
 */
function Toolbar({ query, change, reset }: { query: Query; change: (patch: Change) => void; reset: () => void }) {
  const t = useTranslations("adminAudit"),
    labels = useAdminLabels(),
    [term, setTerm] = useState(query.q),
    [previous, setPrevious] = useState(query.q),
    [draft, setDraft] = useState<Change | null>(null);
  if (previous !== query.q) {
    setPrevious(query.q);
    setTerm(query.q);
  }
  const update = useEffectEvent((q: string) => change({ q: q || null }));
  useEffect(() => {
    if (term.trim() === query.q) return;
    const timer = setTimeout(() => update(term.trim()), 240);
    return () => clearTimeout(timer);
  }, [term, query.q]);
  const write = (patch: Change) => (draft ? setDraft({ ...draft, ...patch }) : change(patch));
  const list = (k: "roles" | "kinds") => (draft && k in draft ? (draft[k] as string[]) : query[k]);
  const single = (k: "from" | "to") => (draft && k in draft ? String(draft[k] ?? "") : (query[k] ?? ""));
  const roleOptions = ROLES.map((r) => ({ value: r, label: labels.role(r) }));
  const kindOptions = ADMIN_AUDIT_KINDS.map((k) => ({ value: k, label: t("kinds." + k) }));
  const count = query.roles.length + query.kinds.length + Number(!!query.from || !!query.to);
  const active = count > 0 || !!query.q;
  return (
    <>
      <MobileFilterDrawer
        scope={scope}
        count={count}
        search={<SearchInput value={term} onChange={setTerm} placeholder={t("search")} className="admin-audit-search" />}
        onOpen={() => setDraft({})}
        onApply={() => {
          if (draft) change(draft);
          setDraft(null);
        }}
        onCancel={() => setDraft(null)}
        onReset={() => setDraft({ roles: [], kinds: [], from: null, to: null })}
      >
        {(field) => (
          <div className="admin-toolbar">
            {field}
            <Filter
              id="adminAudit-role"
              label={t("role")}
              options={roleOptions}
              value={list("roles")}
              onChange={(v) => write({ roles: v.map(String) })}
            />
            <Filter
              id="adminAudit-kind"
              label={t("kind")}
              options={kindOptions}
              value={list("kinds")}
              onChange={(v) => write({ kinds: v.map(String) })}
            />
            <PeriodFilter
              scope={scope}
              value={{ from: single("from"), to: single("to") }}
              onChange={({ from, to }) => write({ from: from || null, to: to || null })}
            />
            <InlineReset
              scope={scope}
              active={active}
              onReset={() => {
                setTerm("");
                reset();
              }}
            />
          </div>
        )}
      </MobileFilterDrawer>
    </>
  );
}

function Rows({
  data,
  mobile,
  open,
  reset,
  change,
}: {
  data: ReturnType<typeof directorAuditPageSchema.parse>;
  mobile: boolean;
  open: (id: string) => void;
  reset: () => void;
  change: (patch: Change, reset?: boolean) => void;
}) {
  const t = useTranslations("adminAudit"),
    fmt = useFormat(),
    labels = useAdminLabels();
  const menu = (e: DirectorAuditEvent) => (
    <RowMenu
      name={labels.action(e.action)}
      fa="admin-audit-menu"
      fv={e.id}
      items={[{ id: "admin-audit-detail", label: t("details"), icon: "file-text", onSelect: () => open(e.id) }]}
    />
  );
  const event = (e: DirectorAuditEvent) => (
    <button
      type="button"
      className="text-primary hover:underline font-medium text-left"
      data-mobile-title=""
      data-fa="admin-audit-detail"
      data-fv={e.id}
      onClick={() => open(e.id)}
    >
      {labels.action(e.action)}
    </button>
  );
  const actor = (e: DirectorAuditEvent) => (
    <>
      <div className="admin-title-cell">
        <span translate="no">{e.actor.name ?? e.actor.organizationName ?? "—"}</span>
      </div>
      <div className="admin-secondary">
        <RoleBadge role={e.actor.role} />
      </div>
    </>
  );
  const object = (e: DirectorAuditEvent) => <span translate="no">{labels.object(e)}</span>;
  const pager = (
    <Pagination
      scope={scope}
      page={1 + Math.floor(data.offset / data.limit)}
      pageSize={data.limit}
      total={data.total}
      onPage={(v) => change({ offset: String((v - 1) * data.limit) }, false)}
      onPageSize={(v) => change({ limit: String(v) })}
    />
  );
  const empty = <EmptyFiltered scope={scope} title={t("empty")} subtitle={t("emptyHint")} onReset={reset} />;
  if (mobile)
    return (
      <div className="imbc-card overflow-hidden" data-cabinet-result="admin-audit">
        <MobileCardList label={t("title")}>
          {data.items.length ? (
            data.items.map((e) => (
              <MobileRowCard
                key={e.id}
                title={labels.action(e.action)}
                open={{ fa: "admin-audit-detail", fv: e.id, onClick: () => open(e.id) }}
                menu={menu(e)}
                badges={[<RoleBadge key="role" role={e.actor.role} />]}
                fields={[
                  { label: t("column.time"), value: fmt.dateTime(e.at) },
                  { label: t("column.object"), value: object(e) },
                  { label: t("column.ip"), value: e.ip ?? "—" },
                ]}
              />
            ))
          ) : (
            <MobileCardEmpty>{empty}</MobileCardEmpty>
          )}
        </MobileCardList>
        {data.items.length ? pager : null}
      </div>
    );
  return (
    <div data-cabinet-result="admin-audit">
      <DataTable
        rows={data.items}
        rowKey={(e) => e.id}
        columnWidths={[15, 22, 23, 19, 13, 8]}
        columns={[
          { id: "time", header: t("column.time"), cell: (e) => <span className="tabular-nums">{fmt.dateTime(e.at)}</span> },
          { id: "actor", header: t("column.actor"), cell: actor },
          { id: "event", header: t("column.event"), cell: event },
          { id: "object", header: t("column.object"), cell: object },
          { id: "ip", header: t("column.ip"), cell: (e) => <span className="tabular-nums">{e.ip ?? "—"}</span> },
        ]}
        rowActions={menu}
        empty={empty}
        footer={data.items.length ? pager : null}
      />
    </div>
  );
}

/** `auditDetail` прототипа: свойства события и блоки «До изменения» / «После изменения» (`pre.admin-diff`). */
function EventPanel({
  entry,
  status,
  close,
  labels,
  fmt,
}: {
  entry?: DirectorAuditDetail;
  status: ReactNode;
  close: () => void;
  labels: ReturnType<typeof useAdminLabels>;
  fmt: ReturnType<typeof useFormat>;
}) {
  const t = useTranslations("adminAudit"),
    director = useTranslations("directorAudit");
  const block = (label: string, value: DirectorAuditDetail["before"]) => (
    <div>
      <Property label={label}>
        <pre className="admin-diff">{value == null ? "—" : JSON.stringify(value, null, 2)}</pre>
      </Property>
    </div>
  );
  return (
    <Panel
      open
      onClose={close}
      title={t("details")}
      kind="admin-audit-detail"
      icon="clipboard-text"
      footer={<Button label={t("close")} data-fa="close-panel" />}
    >
      {status ??
        (entry ? (
          <div className="admin-audit-detail">
            <div className="admin-properties">
              <Property label={t("column.time")}>{fmt.dateTime(entry.at)}</Property>
              <Property label={t("column.actor")}>
                <span translate="no">{entry.actor.name ?? entry.actor.organizationName ?? "—"}</span>{" "}
                <RoleBadge role={entry.actor.role} />
              </Property>
              <Property label={t("column.event")}>{labels.action(entry.action)}</Property>
              <Property label={t("column.object")}>
                <span translate="no">{labels.object(entry)}</span>
              </Property>
              <Property label={t("column.result")}>
                <Badge label={director("result." + entry.result)} tone={resultTone[entry.result]} />
              </Property>
              <Property label="IP">{entry.ip ?? "—"}</Property>
            </div>
            {block(t("column.before"), entry.before ?? null)}
            {block(t("column.after"), entry.after ?? null)}
          </div>
        ) : null)}
    </Panel>
  );
}
