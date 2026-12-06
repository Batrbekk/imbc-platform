import {
  type ManufacturerPortal,
  type OwnSectionsOverview,
  type SectionKind,
  displayCompleteness,
  catalogDownloadContext,
  portalInquiryListSchema,
} from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { useTranslations } from "use-intl";
import { PageTitle } from "@/components/app/page-title";
import { sectionPath, useOwnSections } from "@/features/profile/profile-data";
import { useOwnProfileAuthority } from "@/features/profile/scope";
import { api } from "@/lib/api";
import { useMe } from "@/lib/session";
import { REQUEST_REFRESH_MS, useLiveRefresh } from "@/lib/live-refresh";
import { Badge } from "@/portal/ui/badge";
import { buttonClass } from "@/portal/ui/button";
import { EmptyState } from "@/portal/ui/empty-state";
import { ErrorState } from "@/portal/ui/error-state";
import { Icon } from "@/portal/ui/icon";
import { CompanyLogo } from "@/portal/ui/logo";
import { PortalPageTitle } from "@/portal/ui/page-title";
import { Property } from "@/portal/ui/property";
import { usePortalFormat } from "@/portal/ui/use-portal-format";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { useManufacturerPortal } from "./data";
import { agarRecordsKey, readAgarRecords } from "./agar-records";
import { Development, FreshnessBanner } from "./development";

const order: SectionKind[] = [
  "main_information",
  "contacts",
  "personnel",
  "certificates",
  "documents",
  "products",
  "production",
];
const icons = ["buildings", "users", "identification-card", "certificate", "files", "package", "factory"];
export function ManufacturerOverviewPage() {
  return <PortalRoute />;
}
export function ManufacturerDevelopmentPage() {
  return <PortalRoute development />;
}
function PortalRoute({ development = false }: { development?: boolean }) {
  const { view, pending, refetch } = useManufacturerPortal(),
    t = useTranslations("manufacturerPortal");
  const title = t(development ? "development.title" : "overview");
  return (
    <>
      <PageTitle title={title} />
      {pending ? (
        <p role="status" aria-busy="true">
          {t("load")}
        </p>
      ) : !view ? (
        <ErrorState onRetry={() => void refetch()} />
      ) : development ? (
        !view.expanded ? (
          <section className="space-y-4" data-cabinet-result="manufacturer-limited">
            <PortalPageTitle title={title} />
            <p role="status">{t("restricted")}</p>
            <Link className={buttonClass({})} to="/manufacturer/overview">
              {t("back")}
            </Link>{" "}
          </section>
        ) : (
          // В прототипе над «Развитием» ссылки на NDA нет: соглашение открывается в «Прогнозе спроса» и «STR и KTRE».
          <Development key={view.accountId + view.profileId} view={view} />
        )
      ) : (
        <Overview key={view.accountId + view.profileId} view={view} />
      )}
    </>
  );
}
function Overview({ view }: { view: ManufacturerPortal }) {
  const secs = useOwnSections(),
    t = useTranslations("manufacturerPortal"),
    labels = useTranslations("profileEditor.sections"),
    tierLabel = useTranslations("portal.catalogue.tier"),
    format = usePortalFormat();
  const small = useSmallScreen(),
    lifecycle = view.lifecycle,
    sent = lifecycle === "pending_changes" || lifecycle === "under_review";
  const s = secs.data;
  if (secs.isError || secs.authorityDenied || (s && view.profileId !== s.profileId))
    return <ErrorState onRetry={() => void secs.refetch()} />;
  if (!s) return <p role="status">{t("load")}</p>;
  const pct = displayCompleteness(s.completenessPct),
    dates = view.certificates.filter((x) => x.expiresOn),
    days = (d: string) => Math.round((Date.parse(d) - Date.parse(view.asOfDate)) / 86400000);
  const eligible = view.expanded;
  // IMBC-11, REV-07: "Published" only when operators see the company; a verified profile without a
  // green or amber due-diligence result is "Verified" with a neutral note (no check details, GEN-08).
  const live = view.published && view.visibleToOperators;
  // P2-12: after a return the working state is «Требует доработки»; that operators still see the previously
  // accepted version is a separate line under it, not the main badge.
  const revising = lifecycle === "needs_revision";
  const first = view.remarks[0];
  return (
    <section className="space-y-5" data-screen="MFR-01" data-lifecycle={lifecycle}>
      <PortalPageTitle title={t("overview")} subtitle={t("overviewDescription", { company: view.organizationName })} />
      {lifecycle === "needs_revision" && (
        <section className="rounded-[8px] border border-amber-200 bg-amber-50 p-4 space-y-3" data-manufacturer-remarks>
          <div className="flex items-center gap-2">
            {/* Prototype `renderOverview`: the remarks heading always carries «Требует доработки» (P2-12). */}
            <Badge tone="warning" label={t("state.needs_revision")} />
            <h2 className="section-title">{t(view.remarks.length ? "remarksTitle" : "allRemarksFixed")}</h2>
          </div>
          <ul className="space-y-2">
            {view.remarks.map((r) => (
              <li key={r.kind} className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm text-slate-700">
                  <strong>{labels(r.kind)}</strong> {r.comment}
                </p>
                <Link className={buttonClass({ small: true })} to={sectionPath(r.kind)}>
                  <span>{labels(r.kind)}</span>
                  <Icon name="arrow-right" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      {sent && (
        <div
          className={
            "rounded-[8px] border p-4 flex flex-wrap items-center gap-2 " +
            (lifecycle === "pending_changes" ? "border-amber-200 bg-amber-50" : "border-primary-border bg-primary-soft")
          }
        >
          <Badge
            tone={lifecycle === "pending_changes" ? "warning" : "info"}
            label={t(lifecycle === "pending_changes" ? "pendingLabel" : "state.under_review")}
          />
          <p className="text-sm text-slate-700">
            {t(lifecycle === "pending_changes" ? "pendingNotice" : "reviewNotice", {
              date: view.submittedAt ? format.date(view.submittedAt) : "—",
            })}
          </p>
        </div>
      )}
      {eligible && <FreshnessBanner profile={view} link />}
      <section className="imbc-card p-5 space-y-4" data-manufacturer-status>
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <CompanyLogo name={view.organizationName} large />
            <div className="min-w-0 space-y-2">
              <h2 className="section-title break-words" translate="no">
                {view.organizationName}
              </h2>
              <div className="flex flex-wrap gap-2">
                <Badge
                  label={t(revising ? "state.needs_revision" : live ? "published" : view.published ? "verifiedHidden" : "state." + lifecycle)}
                  tone={
                    revising
                      ? "warning"
                      : live
                        ? "success"
                        : view.published
                          ? "info"
                          : lifecycle === "under_review"
                            ? "info"
                            : "neutral"
                  }
                />
                {eligible && view.tier && <Badge tone="info" label={tierLabel(view.tier)} />}{" "}
                {eligible && view.surveyed && <Badge tone="success" label={t("surveyed")} />}
              </div>
              {view.published && !view.visibleToOperators && (
                <p className="text-sm text-slate-600" data-manufacturer-visibility>
                  {t("verifiedHiddenNotice")}
                </p>
              )}

            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link className={buttonClass({})} to="/manufacturer/preview">
              <Icon name="eye" />
              {t(eligible ? "viewAsOperator" : "previewCard")}
            </Link>
            {!small && !sent && (
              <Link
                className={buttonClass({ primary: true })}
                // P:459 «Редактировать профиль» opens the profile already in edit mode (`beginEdit`).
                state={eligible && !first ? { beginEdit: true } : undefined}
                to={
                  first && lifecycle === "needs_revision"
                    ? sectionPath(first.kind)
                    : eligible
                      ? "/profile"
                      : "/profile#submission"
                }
              >
                <Icon name={eligible || first ? "pencil-simple" : "paper-plane-tilt"} />
                {t(
                  eligible
                    ? "editProfile"
                    : first
                      ? "fixRemarks"
                      : lifecycle === "needs_revision"
                        ? "resubmit"
                        : "submitTitle",
                )}
              </Link>
            )}
          </div>
        </div>
        {revising && live && (
          <p className="text-sm text-slate-600" data-manufacturer-visibility>
            <Icon name="info" /> {t("publishedEarlierNotice")}
          </p>
        )}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
            <strong>
              {t("progress", {
                percent: format.number(pct),
                count: format.number(s.sections.filter((x) => x.completeness.percent === 100).length),
                total: 7,
              })}
            </strong>
            <span>{t("updated", { date: format.date(view.updatedAt) })}</span>
          </div>
          <div
            className="operational-summary-bar flex h-1.5 rounded-full overflow-hidden bg-slate-100"
            role="progressbar"
            aria-label={t("completion")}
            aria-valuenow={pct}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <span className="bg-primary" style={{ width: pct + "%" }} />
          </div>
        </div>
      </section>
      {!eligible ? (
        <Checklist view={view} sections={s} />
      ) : (
        <Published view={view} pct={pct} expiring={dates.filter((c) => days(c.expiresOn!) <= 60).length} />
      )}
    </section>
  );
}
function Checklist({ view, sections }: { view: ManufacturerPortal; sections: OwnSectionsOverview }) {
  const t = useTranslations("manufacturerPortal"),
    labels = useTranslations("profileEditor.sections");
  return (
    <section className="imbc-card p-5 space-y-4">
      <div>
        <h2 className="section-title">{t("checklistTitle")}</h2>
        <p className="section-subtitle">{t("checklistDescription")}</p>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {order.map((kind, i) => {
          const row = sections.sections.find((x) => x.kind === kind),
            rejected = view.lifecycle === "needs_revision" && view.remarks.some((r) => r.kind === kind),
            done = row?.completeness.percent === 100;
          return (
            <Link
              key={kind}
              to={sectionPath(kind)}
              className="operational-summary-row w-full text-left rounded-[8px] border border-border px-3 py-2.5 hover:bg-slate-50 cursor-pointer min-w-0"
              data-fa="manufacturer-section"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-2 min-w-0 text-sm font-medium text-slate-900">
                  <Icon name={icons[i]!} />
                  {labels(kind)}
                </span>
                <Icon name="caret-right" />
              </div>
              <div className="flex flex-wrap gap-2 mt-2">
                <Badge
                  label={t(rejected ? "requiresReview" : done ? "complete" : "incomplete")}
                  tone={rejected ? "warning" : done ? "success" : "neutral"}
                />
                {kind !== "production" && <Badge label={t("required")} />}
              </div>
            </Link>
          );
        })}
      </div>
    </section>
  );
}
function Kpi({
  label,
  value,
  tone,
  icon,
  sub,
}: {
  label: string;
  value: string;
  tone: string;
  icon: string;
  sub?: string;
}) {
  return (
    <article className="requests-kpi" data-tone={tone}>
      <span className="requests-kpi-label">
        {label}
        <span className="requests-kpi-icon">
          <Icon name={icon} />
        </span>
      </span>
      <strong>{value}</strong>
      {sub && <span className="text-xs text-slate-600">{sub}</span>}
    </article>
  );
}
function Published({ view, pct, expiring }: { view: ManufacturerPortal; pct: number; expiring: number }) {
  const t = useTranslations("manufacturerPortal"),
    f = usePortalFormat(),
    tierLabel = useTranslations("portal.catalogue.tier"),
    me = useMe(),
    scope = useOwnProfileAuthority("manufacturer-overview-incoming");
  const incoming = useQuery({
    queryKey: scope.queryKey,
    enabled: scope.allowed && !!me.data,
    queryFn: ({ signal }) =>
      scope.read(signal, async () =>
        portalInquiryListSchema.parse(
          await api("/v1/inquiries?direction=incoming&status=open&sort=date&order=desc&offset=0&limit=3", {
            signal,
            passive: true,
            headers: { "x-imbc-inquiry-context": catalogDownloadContext(me.data!.user) },
          }),
        ),
      ),
  });
  useLiveRefresh(scope.allowed, REQUEST_REFRESH_MS, () =>
    incoming.refetch({ cancelRefetch: false, throwOnError: true }),
  );
  const agar = useTranslations("portal.overview.agar.status"),
    states = useTranslations("agarCdp.statuses"),
    inquiries = useTranslations("portalInquiries");
  // A-26 (MAK-16): the status comes from the product records of «Развитие» (the same request and cache entry), not only
  // from the annual AGAR roster; «Нет сведений» only when both are really empty.
  const records = useQuery({
    queryKey: agarRecordsKey(view, 0),
    enabled: view.expanded,
    queryFn: ({ signal }) => readAgarRecords(view, 0, signal),
  });
  const firstRecord = records.data?.items[0];
  const agarState = records.data && records.data.total > 1
    ? t("assessmentRecords", { count: records.data.total, total: f.number(records.data.total) })
    : firstRecord
      ? firstRecord.assessmentStatus ? agar(firstRecord.assessmentStatus) : states(firstRecord.status)
      : view.agarProgramme
        ? agar(view.agarProgramme.status)
        : view.expanded && !records.isSuccess ? "—" : t("assessmentNone");
  const rows = !incoming.isError && !scope.authorityDenied ? incoming.data : undefined;
  const deadlines = view.certificates.filter((c) => c.expiresOn).slice(0, 4);
  return (
    <>
      <div className="requests-kpis">
        <Kpi label={t("waiting")} value={rows ? f.number(rows.total) : "—"} icon="envelope-simple" tone="info" />
        <Kpi label={t("completion")} value={f.number(pct) + "%"} icon="clipboard-text" tone="success" />
        <Kpi
          label={t("certificates")}
          value={f.number(view.certificates.length)}
          icon="certificate"
          tone={expiring ? "warning" : "info"}
          sub={t("certificatesExpiring", { count: f.number(expiring) })}
        />
        <Kpi
          label={t("imbcStatus")}
          value={
            view.tier
              ? tierLabel(view.tier)
              : t(view.visibleToOperators ? "state.verified" : "verifiedHidden")
          }
          icon="shield-check"
          tone="success"
          sub={t(view.surveyed ? "development.surveyDone" : "development.surveyAvailable")}
        />
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-stretch">
        <section className="operational-mini-section" data-manufacturer-waiting>
          <div className="operational-mini-header">
            <h2 className="section-title">{t("request.waitingOverview")}</h2>
          </div>
          <div className="operational-summary-card imbc-card p-4 space-y-2">
            {!rows ? (
              incoming.isError ? (
                <ErrorState onRetry={() => void incoming.refetch()} />
              ) : (
                <p role="status">{t("load")}</p>
              )
            ) : !rows.items.length ? (
              <EmptyState icon="envelope-simple" title={t("request.noWaiting")} />
            ) : (
              rows.items.map((row) => (
                <article key={row.id} className="rounded-[8px] border border-border p-3 space-y-2">
                  <div className="flex flex-wrap gap-2 items-center justify-between">
                    <span className="text-[13px] font-medium break-words">{row.subject}</span>
                    <Link
                      className={buttonClass({ small: true })}
                      to={"/manufacturer/requests/inbox?inquiry=" + row.id}
                    >
                      {t("request.replyAction")}
                      <Icon name="arrow-right" />
                    </Link>
                  </div>
                  <div className="flex flex-wrap gap-2 items-center">
                    {row.counterparty === "imbc" ? (
                      <Badge label={inquiries("support")} tone="info" />
                    ) : row.anonymous && !row.counterpartyName ? (
                      <Badge label={inquiries("anonymousSender")} />
                    ) : (
                      <span className="requests-recipient-name" translate="no">
                        {row.counterpartyName ?? inquiries(row.counterparty)}
                      </span>
                    )}
                    <time className="text-xs text-slate-500 tabular-nums">{f.date(row.createdAt)}</time>
                  </div>
                </article>
              ))
            )}
          </div>
        </section>
        <section className="operational-mini-section flex flex-col gap-3 min-w-0">
          <div className="operational-mini-header">
            <div>
              <h2 className="section-title">{t("deadlinesAndHistory")}</h2>
              <p className="section-subtitle">{t("deadlinesDescription")}</p>
            </div>
          </div>
          <div className="operational-summary-card imbc-card p-5 flex flex-col flex-1 gap-4 min-w-0">
            <div className="space-y-2">
              {deadlines.length ? (
                deadlines.map((d) => (
                  <div key={d.id} className="border-b border-slate-100 py-2 flex flex-wrap justify-between gap-2">
                    <span className="text-sm font-medium text-slate-800">{d.label ?? "—"}</span>
                    <span className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                      {d.expiresOn! < view.asOfDate ? (
                        <Badge label={t("expired")} tone="danger" />
                      ) : Date.parse(d.expiresOn!) - Date.parse(view.asOfDate) <= 60 * 86400000 ? (
                        <Badge label={t("expiresSoon")} tone="warning" />
                      ) : null}
                      {f.date(d.expiresOn!)}
                    </span>
                  </div>
                ))
              ) : (
                <EmptyState icon="calendar-blank" title={t("noDeadlines")} />
              )}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <Property label={t("surveyStatus")}>
                {t(view.surveyed ? "development.surveyDone" : "development.surveyAvailable")}
              </Property>
              <Property label={t("assessmentStatus")}>
                {agarState}
              </Property>
              <Link className={buttonClass({ small: true })} to="/manufacturer/development">
                {t("development.title")}
                <Icon name="arrow-right" />
              </Link>
            </div>
            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-slate-900">{t("historyTitle")}</h3>
              {view.history.slice(0, 5).map((h, i) => (
                <div
                  key={h.at + h.kind + i}
                  className="flex flex-wrap items-center justify-between gap-2 text-sm text-slate-700"
                >
                  <span>{t("history." + h.kind)}</span>
                  <time dateTime={h.at} className="text-xs text-slate-600 tabular-nums">
                    {f.date(h.at)}
                  </time>
                </div>
              ))}
            </div>
          </div>
        </section>
      </div>
    </>
  );
}
