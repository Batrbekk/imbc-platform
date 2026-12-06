import { DataTable } from "@/portal/ui/data-table";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "use-intl";
import { Link } from "react-router";
import {
  forecastAdminPreviewSchema,
  forecastPublicationStatement,
  portalForecastDeskSchema,
  portalForecastReleaseListSchema,
  forecastEditionPublicationReceiptSchema,
  MAX_FILE_BYTES,
  type PortalForecastRelease,
} from "@imbc/contracts";
import { api, ApiError } from "@/lib/api";
import { usePortalFormat } from "@/portal/ui/use-portal-format";
import { Panel } from "@/portal/ui/panel";
import { RowMenu } from "@/portal/ui/row-menu";
import { Button } from "@/portal/ui/button";
import { Icon } from "@/portal/ui/icon";
import { Field, inputClass } from "@/portal/ui/field";
import { PortalPageTitle } from "@/portal/ui/page-title";
import { Pagination } from "@/portal/ui/pagination";
import { EmptyState } from "@/portal/ui/empty-state";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { PdfRows, PdfPanel } from "./edition-documents";
import { fh, polling, useForecastRoutes, type ForecastScope } from "./publication-session";
const hist = (scope: ForecastScope, offset = 0) => ["portal-forecast-history", scope, offset] as const;
function useHistory(scope: ForecastScope, off = 0) {
  const ep = useForecastRoutes().api + "/editions";
  return useQuery({
    queryKey: hist(scope, off),
    queryFn: ({ signal }) =>
      api<unknown>(ep + (off ? "?offset=" + off : ""), { headers: fh(scope), signal, passive: true }).then((v) =>
        portalForecastReleaseListSchema.parse(v),
      ),
    ...polling,
  });
}
const reason = (e: unknown) =>
  e instanceof ApiError && (e.status === 409 || e.status === 403) ? ("conflict" as const) : ("error" as const);
export function ForecastAdminHome({
  scope,
  openImport,
  registry,
  children,
}: {
  scope: ForecastScope;
  openImport: () => void;
  registry: ReactNode;
  children?: ReactNode;
}) {
  const t = useTranslations("portalForecastEditions"),
    routes = useForecastRoutes(),
    ep = routes.api + "/editions",
    small = useSmallScreen(),
    fmt = usePortalFormat(),
    qc = useQueryClient(),
    [offset, at] = useState(0),
    q = useHistory(scope, offset);
  const [view, show] = useState<null | { id: string; restore?: boolean; base?: string }>(null),
    [why, write] = useState(""),
    [key, setKey] = useState(""),
    [pending, working] = useState(false),
    [err, error] = useState(""),
    [pdfs, openPdfs] = useState<string | null>(null);
  const d = q.isError ? undefined : q.data,
    current = d?.current;
  const caption = (r: PortalForecastRelease) => r.title ?? t("unspecified", { date: fmt.date(r.at) });
  const start = (r: PortalForecastRelease, restore = false) => {
    error("");
    write("");
    setKey(crypto.randomUUID());
    show({ id: r.id, restore, base: current?.id });
  };
  const active = view && (d?.items.find((r) => r.id === view.id) ?? (current?.id === view.id ? current : null));
  // Discard a desktop-only proposal before committing the compact layout; keep read-only release details.
  if (small && view?.restore) show(null);
  const restore = async () => {
    if (!active || !current || !view?.base || current.id !== view.base || !why.trim() || pending || small || q.isError)
      return;
    working(true);
    error("");
    try {
      await api(ep + "/" + active.id + "/restore", {
        method: "POST",
        headers: fh(scope),
        json: { expectedCurrentReleaseId: view.base, operationKey: key, reason: why.trim() },
      });
      show(null);
      await qc.invalidateQueries({ queryKey: ["portal-forecast-history", scope] });
    } catch (e) {
      error(t(reason(e)));
    } finally {
      working(false);
    }
  };
  function menu(r: PortalForecastRelease) {
    return (
      <RowMenu
        name={caption(r)}
        fa="pub-history-menu"
        fv={r.id}
        items={[
          { id: "pub-history-view", label: t("view"), icon: "eye", onSelect: () => start(r) },
          ...(!small && !r.current
            ? [
                {
                  id: "pub-restore",
                  label: t("restore"),
                  icon: "clock-counter-clockwise",
                  // Решение владельца 01.12.2026: PDF по направлениям необязателен, выпуск без них восстанавливается.
                  onSelect: () => start(r, true),
                },
              ]
            : []),
        ]}
      />
    );
  }
  return (
    <div className="space-y-4" data-publication="forecast">
      <PortalPageTitle
        title={t("forecast")}
        subtitle={
          current
            ? t("versionInfo", { date: fmt.date(current.at), count: current.rowCount, pdfs: current.documents })
            : t(q.isError ? "error" : q.isLoading ? "load" : "empty")
        }
        actions={
          <>
            {current && <Button icon="files" label={t("byCommodity")} onClick={() => openPdfs(current.versionId)} />}{" "}
            {!small && <Button primary icon="plus" label={t("import")} onClick={openImport} />}
          </>
        }
      />
      {children}
      <section className="imbc-card pub-section" aria-label={t("archive")}>
        <h2 className="section-title">{t("history")}</h2>
        {q.isError ? (
          <p role="alert">
            {t("error")} <Button label={t("retry")} onClick={() => void q.refetch()} />
          </p>
        ) : !d ? (
          <p role="status">{t("load")}</p>
        ) : !d.items.some((r) => !r.current) ? (
          <EmptyState icon="clock-counter-clockwise" title={t("noHistory")} subtitle={t("historyHint")} />
        ) : small ? (
          <div className="pub-mobile-list" role="list">
            {d.items
              .filter((r) => !r.current)
              .map((r) => (
                <article key={r.id} role="listitem" className="mobile-row-card card">
                  <header className="mobile-card-header">
                    <h3 className="mobile-card-heading">{caption(r)}</h3>
                    {menu(r)}
                  </header>
                  <dl className="mobile-card-fields">
                    {[
                      { label: t("date"), value: fmt.date(r.at) },
                      { label: t("author"), value: r.author ?? "—" },
                      { label: t("items"), value: fmt.number(r.rowCount) },
                    ].map((v) => (
                      <div className="mobile-card-field" key={v.label}>
                        <dt className="mobile-card-label">{v.label}</dt>
                        <dd className="mobile-card-value">{v.value}</dd>
                      </div>
                    ))}
                  </dl>
                </article>
              ))}
          </div>
        ) : (
          <DataTable
            rows={d.items.filter((r) => !r.current)}
            rowKey={(r) => r.id}
            columns={[
              { id: "version", header: t("version"), cell: caption },
              { id: "date", header: t("date"), cell: (r) => fmt.date(r.at) },
              { id: "author", header: t("author"), cell: (r) => r.author ?? "—" },
              { id: "items", header: t("items"), cell: (r) => fmt.number(r.rowCount) },
            ]}
            rowActions={menu}
            empty={t("noHistory")}
          />
        )}
        {d && d.total > 25 && (
          <Pagination page={offset / 25 + 1} pageSize={25} total={d.total} onPage={(p) => at((p - 1) * 25)} />
        )}
      </section>
      {/* Подготовленные, но не опубликованные книги (черновики сервера); в прототипе черновик живёт только в окне. */}
      {registry}
      {pdfs && current && pdfs === current.versionId && (
        <Panel open kind="forecast-documents" icon="files" title={t("byCommodity")} dirty={false} onClose={() => openPdfs(null)}>
          <ForecastEditionDesk scope={scope} version={current.versionId} readOnly />
        </Panel>
      )}
      {active && view && !view.restore && (
        <Panel
          open
          kind="forecast-history"
          icon="clock-counter-clockwise"
          title={caption(active)}
          dirty={false}
          onClose={() => show(null)}
        >
          <div className="pub-meta">
            {active.author && <span translate="no">{active.author}</span>}
            <span>{fmt.date(active.at)}</span>
            <span>
              {t("items")}: {fmt.number(active.rowCount)}
            </span>
          </div>
          {active.notes && <p>{active.notes}</p>}
          <ForecastEditionDesk scope={scope} version={active.versionId} readOnly />
          <Link to={routes.pages + "/" + active.versionId}>{t("review")}</Link>
        </Panel>
      )}
      {active && view?.restore && !small && (
        <Panel
          open
          alert
          kind="forecast-restore"
          title={t("restore")}
          icon="clock-counter-clockwise"
          onClose={() => {
            if (!pending) show(null);
          }}
          dirty={false}
          footer={
            <Button
              danger
              label={t("confirm")}
              disabled={!why.trim() || pending || !current || active.current || view.base !== current.id}
              onClick={() => void restore()}
            />
          }
        >
          <p>{t("restoreHint")}</p>
          <label className="pub-form">
            {t("reason")}
            <textarea maxLength={1000} rows={3} value={why} onChange={(e) => write(e.target.value)} />
          </label>
          {err && <p role="alert">{err}</p>}
        </Panel>
      )}
    </div>
  );
}
export function ForecastEditionDesk({
  scope,
  version,
  readOnly = false,
  initial,
  afterPublish,
  actionsTarget,
}: {
  scope: ForecastScope;
  version: string;
  initial?: { title: string; notes: string };
  readOnly?: boolean;
  afterPublish?: () => void;
  /** Нижняя панель окна: туда выносятся подтверждение и «Опубликовать версию». */
  actionsTarget?: HTMLElement | null;
}) {
  const fieldId = useId();
  const routes = useForecastRoutes(),
    ep = routes.api + "/editions";
  const t = useTranslations("portalForecastEditions"),
    small = useSmallScreen(),
    fmt = usePortalFormat(),
    qc = useQueryClient(),
    qs = ["portal-forecast-desk", scope, version],
    q = useQuery({
      queryKey: qs,
      queryFn: ({ signal }) =>
        api<unknown>(ep + "/" + version, { headers: fh(scope), signal, passive: true }).then((v) =>
          portalForecastDeskSchema.parse(v),
        ),
      ...polling,
    }),
    history = useHistory(scope),
    [view, setView] = useState<string | null>(null),
    [dirty, write] = useState<null | { base: number; title: string; notes: string }>(null),
    [message, tell] = useState(""),
    [busy, working] = useState(false),
    [approval, approve] = useState<null | {
      revision: number;
      release: string | null;
      hash: string;
      prior: string | null;
      key: string;
    }>(null);
  const d = q.isError ? undefined : q.data,
    editable = !!d && d.state === "draft" && !readOnly && !small,
    // A published commodity without a PDF can get one later; nothing attached is replaced.
    attachable = !!d && d.state === "current" && d.revision > 0 && !small;
  const review = useQuery({
    queryKey: ["portal-forecast-preview", scope, version],
    queryFn: ({ signal }) =>
      api<unknown>(routes.api + "/versions/" + version + "/preview?" + new URLSearchParams(scope), {
        signal,
        passive: true,
      }).then((v) => forecastAdminPreviewSchema.parse(v)),
    ...polling,
    enabled: editable,
  });
  // A-22 (дизайнер, 06.12.2026): the title and notes typed on step 1 of the import are stored with the staged draft at
  // once, so «Prepared books» and the draft desk show them after F5. Once per desk; a failure leaves the usual
  // «Save» with the same text in the form.
  const seeded = useRef(false),
    seedTitle = initial?.title.trim() ?? "",
    seedNotes = initial?.notes ?? "";
  useEffect(() => {
    if (seeded.current || !seedTitle || !d || d.versionId !== version || d.state !== "draft" || d.title || d.revision !== 0) return;
    if (readOnly || small) return;
    seeded.current = true;
    api<unknown>(ep + "/" + version, {
      method: "PUT",
      headers: fh(scope),
      json: { title: seedTitle, notes: seedNotes, revision: 0 },
    })
      .then((value) => {
        const saved = portalForecastDeskSchema.parse(value);
        if (saved.versionId === version) qc.setQueryData(["portal-forecast-desk", scope, version], saved);
      })
      .catch(() => undefined);
  }, [seedTitle, seedNotes, d, version, readOnly, small, ep, scope, qc]);
  if (!d) return <p role={q.isError ? "alert" : "status"}>{t(q.isError ? "error" : "load")}</p>;
  const missingPdf = d.items.filter((i) => !i.available).length;
  const item = d.items.find((i) => i.commodityId === view && i.available),
    initialForm = !d.title && d.revision === 0 && initial ? { base: 0, ...initial } : null,
    form = dirty ?? initialForm ?? { base: d.revision, title: d.title ?? "", notes: d.notes };
  const current = history.isError ? undefined : history.data?.current,
    rev = review.isError ? undefined : review.data;
  const complete =
    editable &&
    !dirty &&
    !!d.title &&
    d.items.length > 0 &&
    !!rev &&
    rev.state === "draft" &&
    rev.eligibleRows > 0 &&
    current !== undefined;
  const accepted =
    !!approval &&
    complete &&
    approval.revision === d.revision &&
    approval.hash === rev?.scopeSha256 &&
    approval.release === (current?.id ?? null) &&
    approval.prior === rev?.expectedCurrentVersionId;
  async function mutate(path: string, options: RequestInit & { json?: unknown }, isPublish = false) {
    if (!(editable || attachable) || busy) return;
    working(true);
    tell("");
    try {
      const data = await api<unknown>(path, options);
      if (isPublish) {
        forecastEditionPublicationReceiptSchema.parse(data);
        await Promise.all([
          qc.invalidateQueries({ queryKey: ["portal-forecast-history", scope] }),
          q.refetch(),
          review.refetch(),
        ]);
        afterPublish?.();
      } else {
        const saved = portalForecastDeskSchema.parse(data);
        if (saved.versionId !== version) throw Error();
        qc.setQueryData(qs, saved);
        if (attachable) void qc.invalidateQueries({ queryKey: ["portal-forecast-history", scope] });
        write(null);
        tell(t("reviewed"));
      }
      approve(null);
    } catch (e) {
      tell(t(reason(e)));
      if (e instanceof ApiError && e.status === 409) {
        await q.refetch();
        approve(null);
      }
    } finally {
      working(false);
    }
  }
  const publishControls = (
        <div className={actionsTarget ? "pub-publish-actions" : "pub-form"}>
          <label>
            <input
              type="checkbox"
              checked={accepted}
              disabled={!complete || busy}
              onChange={(e) =>
                approve(
                  e.target.checked && rev
                    ? {
                        revision: d.revision,
                        hash: rev.scopeSha256,
                        prior: rev.expectedCurrentVersionId,
                        release: current?.id ?? null,
                        key: crypto.randomUUID(),
                      }
                    : null,
                )
              }
            />
            {t("attest")}
          </label>
          <Button
            primary
            label={t("publish")}
            disabled={!accepted || busy}
            onClick={() => {
              if (accepted && approval)
                void mutate(
                  ep + "/" + version + "/publish",
                  {
                    method: "POST",
                    headers: fh(scope),
                    json: {
                      statement: forecastPublicationStatement,
                      operationKey: approval.key,
                      expectedCurrentVersionId: approval.prior,
                      reviewedScopeSha256: approval.hash,
                      revision: approval.revision,
                      expectedCurrentReleaseId: approval.release,
                    },
                  },
                  true,
                );
            }}
          />
        </div>
  );
  return (
    <section className="pub-section">
      {editable && (
        <>
          <h3>{t("step3")}</h3>
          <div className="pub-form">
            <Field id={fieldId + "-title"} label={t("versionTitle")}>
              <input
                id={fieldId + "-title"}
                className={inputClass}
                value={form.title}
                maxLength={120}
                onChange={(e) => write({ ...form, title: e.target.value })}
              />
            </Field>
            <Field id={fieldId + "-notes"} label={t("notes")}>
              <textarea
                id={fieldId + "-notes"}
                className={inputClass + " h-auto py-2"}
                value={form.notes}
                maxLength={2000}
                rows={2}
                onChange={(e) => write({ ...form, notes: e.target.value })}
              />
            </Field>
            <Button
              label={t("save")}
              disabled={(!dirty && !initialForm) || !form.title.trim() || busy || small}
              onClick={() =>
                void mutate(ep + "/" + version, {
                  method: "PUT",
                  headers: fh(scope),
                  json: { title: form.title.trim(), notes: form.notes, revision: form.base },
                })
              }
            />
          </div>
          <p className="section-subtitle">{t("pdfHelp")}</p>
        </>
      )}
      {(editable || attachable) && missingPdf > 0 && (
        <p className="pub-callout" role="status" data-forecast-missing-pdf={missingPdf}>
          <Icon name="info" />
          {t("pdfMissingCount", { count: missingPdf, total: fmt.number(missingPdf) })}
          {attachable && " " + t("pdfLater")}
        </p>
      )}
      <PdfRows
        items={d.items}
        open={(i) => setView(i.commodityId)}
        busy={busy || !!dirty || !d.revision}
        uploadable={(row) => editable || (attachable && !row.document)}
        upload={
          editable || attachable
            ? (cid, file) => {
                if (!file.size || file.size > MAX_FILE_BYTES || !file.name.toLowerCase().endsWith(".pdf")) {
                  tell(t("badPdf"));
                  return;
                }
                const fd = new FormData();
                fd.set("file", file);
                void mutate(ep + "/" + version + "/commodities/" + cid + "/pdf", {
                  method: "POST",
                  headers: { ...fh(scope), "x-imbc-forecast-revision": String(d.revision) },
                  body: fd,
                });
              }
            : undefined
        }
      />
      {editable && (actionsTarget ? createPortal(publishControls, actionsTarget) : publishControls)}
      {message && <p role="status">{message}</p>}
      {item && <PdfPanel scope={scope} target={version} item={item} admin close={() => setView(null)} />}
    </section>
  );
}
