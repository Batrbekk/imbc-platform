import {useLinkedRecord} from "@/lib/use-linked-record";
import {
  AUDIT_EXPORT_MAX_ROWS,
  CATALOG_DOWNLOAD_CONTEXT_HEADER,
  can,
  catalogDownloadContext,
  directorAuditDetailSchema,
  directorAuditPageSchema,
  type DirectorAuditPage,
} from "@imbc/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { keepPreviousWithin } from "@/lib/keep-previous";
import { Refreshing } from "@/portal/ui/refreshing";
import { SkeletonLines, SkeletonTable } from "@/portal/ui/skeleton";
import { useLayoutEffect, useRef, useState } from "react";
import { Navigate, useSearchParams } from "react-router";
import { useTranslations } from "use-intl";
import { PageTitle } from "@/components/app/page-title";
import { SessionStatus } from "@/components/auth/session-status";
import {
  catalogSessionProof,
  readCatalog,
  staleCatalogSession,
  useCatalogSessionInvalidated,
  type CatalogAuthority,
} from "@/features/catalog-downloads/session-proof";
import { ApiError } from "@/lib/api";
import { meKey, useMe } from "@/lib/session";
import { Button } from "@/portal/ui/button";
import { Icon } from "@/portal/ui/icon";
import { ErrorState } from "@/portal/ui/error-state";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { useFormat } from "@/i18n/format";
import { AuditPage } from "@/routes/app/audit";
import { AdminAuditWorkspace } from "@/features/admin-audit/page";
import { localizeAuditCsv, useAuditCsvLabels } from "./csv";
import { AuditEventPanel, AuditRows } from "./rows";
import { AuditToolbar } from "./toolbar";
import { auditParams, patchAuditParams, readAuditParams } from "./params";

const base = "/v1/audit/director/events";
const metrics = [
  ["entries", "list-checks"],
  ["success", "check-circle"],
  ["denied", "shield-warning"],
  ["failed", "warning-circle"],
  ["users", "users"],
  ["organizations", "buildings"],
] as const;
function Summary({ summary }: { summary: DirectorAuditPage["summary"] }) {
  const t = useTranslations("directorAudit"),
    fmt = useFormat();
  return (
    <div className="overview-kpi-grid">
      {metrics.map(([key, icon]) => (
        <article className="kpi-card min-w-0 space-y-2" data-audit-kpi={key} key={key}>
          <div className="flex items-center justify-between gap-2">
            <span className="overview-kpi-label">{t("metric." + key)}</span>
            <span
              className="w-8 h-8 rounded-[8px] bg-primary-soft text-primary flex items-center justify-center shrink-0"
              aria-hidden="true"
            >
              <Icon name={icon} />
            </span>
          </div>
          <div className="kpi-value">{fmt.number(summary[key])}</div>
        </article>
      ))}
    </div>
  );
}
export function PortalAuditPage() {
  const me = useMe({ revalidateSensitiveView: true }),
    client = useQueryClient(),
    invalid = useCatalogSessionInvalidated(client),
    [params] = useSearchParams(),
    t = useTranslations("audit");
  if (me.isError || !me.data || me.isFetching || invalid)
    return <SessionStatus error={me.isError || invalid} retry={() => void me.refetch()} />;
  const user = me.data.user,
    g = me.data.gates;
  if (user.role !== "director" && user.role !== "administrator") return <AuditPage />;
  if (
    user.organizationType !== "imbc" ||
    !g.mfa ||
    !g.responsibility ||
    g.initialNdaRequired ||
    !can(user.role, "audit.read", "e_administration")
  )
    return <p role="alert">{t("forbidden")}</p>;
  if (params.get("archive") === "1") {
    const canonical = new URLSearchParams(params);
    canonical.delete("archive");
    return <Navigate replace to={{ pathname: "/admin/audit", search: canonical.toString() }} />;
  }
  const authority = {
    identity: catalogDownloadContext(user),
    proof: client.getQueryState(meKey)?.dataUpdateCount ?? 0,
  };
  // AUD-03 (delta v1.4): the administrator reads the same journal in the design of js/roles/admin.js.
  if (user.role === "administrator")
    return <AdminAuditWorkspace key={authority.identity + ":" + authority.proof} authority={authority} />;
  return <Workspace key={authority.identity + ":" + authority.proof} authority={authority} />;
}
function Workspace({ authority }: { authority: CatalogAuthority }) {
  const csvLabels = useAuditCsvLabels();
  const t = useTranslations("directorAudit"),
    a = useTranslations("audit"),
    format = useFormat(),
    mobile = useSmallScreen(),
    client = useQueryClient(),
    [params, set] = useSearchParams();
  const [selected, select] = useLinkedRecord("audit"),
    [download, setDownload] = useState<"idle" | "pending" | "failed" | "tooLarge">("idle");
  const current = useRef<AbortController | null>(null);
  const signature = params.toString();
  const [lastSelection, setLastSelection] = useState(signature);
  if (lastSelection !== signature) {
    setLastSelection(signature);
    setDownload("idle");
    select(null);
  }
  useLayoutEffect(
    () => () => {
      current.current?.abort();
      current.current = null;
    },
    [signature],
  );
  const parsed = readAuditParams(params, mobile),
    query = parsed.data,
    listQuery = query ? auditParams(query) : "",
    fileQuery = query ? auditParams(query, true) : "";
  const scope = ["director-audit", authority.identity, authority.proof];
  const list = useQuery({
    queryKey: [...scope, listQuery],
    enabled: !!query,
    gcTime: 0,
    // Owner's remarks 03.12.2026: a new filter or page keeps the shown events (same proof) until the answer.
    placeholderData: keepPreviousWithin(scope),
    retry: false,
    queryFn: async ({ signal }) =>
      directorAuditPageSchema.parse(await readCatalog(client, authority, base + "?" + listQuery, signal)),
  });
  const details = useQuery({
    queryKey: [...scope, "event", selected, listQuery],
    enabled: !!query && list.isSuccess && !!selected,
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      const data = directorAuditDetailSchema.parse(
        await readCatalog(client, authority, base + "/" + encodeURIComponent(selected!) + "?" + fileQuery, signal),
      );
      if (data.id !== selected) throw Error("Unexpected audit event");
      return data;
    },
  });
  const change = (p: Record<string, string | string[] | null>, reset = true) => set(patchAuditParams(params, p, reset));
  const failed = (err: unknown, retry: () => void) => (
    <ErrorState
      title={a(err instanceof ApiError && [401, 403, 404, 409].includes(err.status) ? "forbidden" : "error")}
      onRetry={retry}
    />
  );
  const data = list.isError ? undefined : list.data;
  // P1-09: the list's total tells before the request whether one CSV can hold the selection.
  const overLimit = !!data && data.total > AUDIT_EXPORT_MAX_ROWS;
  const exportFile = async () => {
    if (!query || !data || !data.total || overLimit || current.current) return;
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
  // C-48 (SYS-05): an empty selection has nothing to export — the button is off and says why.
  const nothing = !!data && data.total === 0;
  const exportButton = data ? (
    <>
      <Button
        label={t(download === "pending" ? "exporting" : "export")}
        icon="download-simple"
        disabled={download === "pending" || overLimit || nothing}
        title={nothing ? t("exportEmpty") : undefined}
        aria-describedby={overLimit ? "director-audit-export-limit" : nothing ? "director-audit-export-empty" : undefined}
        onClick={() => void exportFile()}
      />
      {nothing ? (
        <span id="director-audit-export-empty" className="sr-only">
          {t("exportEmpty")}
        </span>
      ) : null}
    </>
  ) : null;
  return (
    <section className="space-y-5" data-screen="GD-audit" data-read-workspace="">
      <PageTitle title={t("auditTitle")} />
      <div className="page-header flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="page-title">{t("auditTitle")}</h1>
          <p className="section-subtitle">{t("auditSubtitle")}</p>
        </div>
        {!mobile && exportButton}
      </div>
      {overLimit && (
        <p id="director-audit-export-limit" role="status" className="section-subtitle">
          {t("exportLimit", { total: format.number(data.total), limit: format.number(AUDIT_EXPORT_MAX_ROWS) })}
        </p>
      )}
      {(download === "failed" || download === "tooLarge") && (
        <p role="alert">{t(download === "tooLarge" ? "exportTooLarge" : "exportError")}</p>
      )}
      {!query ? (
        <div role="alert">
          {a("invalid")} <Button label={a("reset")} onClick={() => set({})} />
        </div>
      ) : (
        <>
          {data && <Summary summary={data.summary} />}
          <AuditToolbar
            mobileExport={mobile ? exportButton : null}
            query={query}
            choices={data?.facets}
            change={change}
            reset={() => set({})}
          />
          {list.isError ? (
            failed(list.error, () => void list.refetch())
          ) : !data ? (
            <SkeletonTable />
          ) : (
            <Refreshing busy={list.isPlaceholderData} dim><AuditRows data={data} mobile={mobile} open={select} reset={() => set({})} change={change} /></Refreshing>
          )}
        </>
      )}
      {selected && query && data && (
        <AuditEventPanel
          id={selected}
          close={() => select(null)}
          filter={(conditions) => {
            select(null);
            change(conditions);
          }}
          entry={details.isError ? undefined : details.data}
          status={
            details.isError ? (
              failed(details.error, () => void details.refetch())
            ) : details.isPending ? (
              <SkeletonLines lines={4} />
            ) : null
          }
        />
      )}
    </section>
  );
}
