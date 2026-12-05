import { can, catalogDownloadContext, staffWorkPageSchema, staffWorkPageSize } from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { Link, Navigate, useLocation, useParams, useSearchParams } from "react-router";
import { useTranslations } from "use-intl";

import { PageTitle } from "@/components/app/page-title";
import { api } from "@/lib/api";
import { useMe, type Me } from "@/lib/session";
import { Badge, type BadgeTone } from "@/portal/ui/badge";
import { Button, buttonClass } from "@/portal/ui/button";
import { EmptyState } from "@/portal/ui/empty-state";
import { ErrorState } from "@/portal/ui/error-state";
import { Icon } from "@/portal/ui/icon";
import { PortalPageTitle } from "@/portal/ui/page-title";
import { SkeletonCards } from "@/portal/ui/skeleton";
import { Tabs } from "@/portal/ui/tabs";
import { usePortalFormat } from "@/portal/ui/use-portal-format";

type Kind = "note" | "visit";
const DECISION_TONE: Record<"waiting" | "validated" | "rejected", BadgeTone> = {
  waiting: "warning",
  validated: "success",
  rejected: "danger",
};

/**
 * The kinds an IMBC reader may open. P1-05 (owner's decision 05.12.2026, instead of OPR-22 «visible to SME and director»
 * of 30.11.2026): operator notes and visits are visible to the operator's own organisation only — no IMBC role opens
 * them, so the page shows «unavailable» and the server refuses the API (GEN-08).
 */
function readable(user: Me["user"]): Kind[] {
  if (user.organizationType !== "imbc" || (user.role !== "expert" && user.role !== "director")) return [];
  return [
    ...(can(user.role, "operator_notes.read") !== null ? (["note"] as const) : []),
    ...(can(user.role, "operator_notes.read") !== null && can(user.role, "imbc_records.read") !== null ? (["visit"] as const) : []),
  ];
}

/**
 * Operator notes and visits of a company for the IMBC specialist and General Director (OPR-22, IMBC-04), read only.
 * Owner's decision 30.11.2026 (delta v1.4): the earlier notes and visits pages are gone; their records were moved into
 * the operator's «Работа с компанией» (migration 0107), and this page reads only that section, so nothing appears
 * twice. A visit moved from the earlier page keeps the IMBC decision it had there. The server decides the rights (GEN-08).
 */
export function StaffActivityPage() {
  const profileId = useParams().profileId ?? "";
  const [search, setSearch] = useSearchParams();
  const t = useTranslations("privateWork.staff");
  const me = useMe();
  const location = useLocation();
  if (me.isPending) return <div aria-busy="true" role="status" aria-label={t("loading")}><SkeletonCards /></div>;
  const user = me.data?.user;
  const kinds = user ? readable(user) : [];
  const wanted = search.get("kind");
  const kind: Kind | undefined = kinds.find((k) => k === wanted) ?? kinds[0];
  const company = "/companies/" + encodeURIComponent(profileId);
  const back = (
    <Link className={buttonClass()} to={company} state={{ from: (location.state as { companyFrom?: unknown } | null)?.companyFrom }}>
      <Icon name="arrow-left" />
      <span>{t("backCompany")}</span>
    </Link>
  );
  if (!user || !kind)
    return (
      <section className="space-y-5" data-screen="SME-OPERATOR-ACTIVITY">
        <PageTitle title={t("tabs")} />
        <PortalPageTitle title={t("tabs")} actions={back} />
        <div className="imbc-card">
          <EmptyState icon="lock-simple" title={t("forbidden")} />
        </div>
      </section>
    );
  const title = t(kind === "note" ? "pageNote" : "pageVisit");
  return (
    <section className="space-y-5" data-screen="SME-OPERATOR-ACTIVITY" data-activity-kind={kind}>
      <PageTitle title={title} />
      <PortalPageTitle title={title} subtitle={t(kind === "note" ? "hintNote" : "hintVisit")} actions={back} />
      {kinds.length > 1 ? (
        <Tabs
          scope={t("tabs")}
          items={kinds.map((k) => [k, t(k === "note" ? "pageNote" : "pageVisit")] as const)}
          current={kind}
          onChange={(value) => setSearch({ kind: value }, { replace: true, state: location.state })}
        />
      ) : null}
      <ActivityList key={kind + ":" + catalogDownloadContext(user)} profileId={profileId} user={user} kind={kind} />
    </section>
  );
}

function ActivityList({ profileId, user, kind }: { profileId: string; user: Me["user"]; kind: Kind }) {
  const t = useTranslations("privateWork.staff");
  const states = useTranslations("operatorVisits.states");
  const fmt = usePortalFormat();
  const [search, setSearch] = useSearchParams();
  const location = useLocation();
  const raw = Number(search.get("offset") ?? "0");
  const offset = Number.isInteger(raw) && raw >= 0 && raw % staffWorkPageSize === 0 ? raw : 0;
  const identity = catalogDownloadContext(user);
  const path = "/v1/profiles/" + encodeURIComponent(profileId) + "/operator-activity";
  const page = useQuery({
    queryKey: ["staff-operator-activity", identity, profileId, kind, offset],
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) =>
      staffWorkPageSchema.parse(
        await api(path + "?" + new URLSearchParams({ kind, offset: String(offset) }), {
          signal,
          headers: { "x-imbc-work-context": identity },
        }),
      ),
  });
  const go = (next: number) =>
    setSearch({ kind, ...(next ? { offset: String(next) } : {}) }, { state: location.state });
  if (page.isPending)
    return (
      <div aria-busy="true" role="status" aria-label={t("loading")}>
        <SkeletonCards />
      </div>
    );
  if (page.isError)
    return (
      <div className="imbc-card">
        <ErrorState title={t("unavailable")} onRetry={() => void page.refetch()} />
      </div>
    );
  return (
    <div className="space-y-3">
      {page.data.items.length ? (
        <div className="imbc-card divide-y divide-slate-100">
          {page.data.items.map((r) => (
            <article key={r.id} className="profile-work-record px-5 py-4" data-work-record={r.id} data-work-kind={r.kind}>
              <span className="w-8 h-8 rounded-[8px] bg-slate-100 text-slate-600 flex items-center justify-center shrink-0">
                <Icon name={r.kind === "visit" ? "calendar-check" : "note-pencil"} />
              </span>
              <div className="flex-1 min-w-0">
                <div className="profile-work-record-heading flex flex-wrap items-center gap-2">
                  <span className="font-medium text-[13px] tabular-nums">{fmt.date(r.date)}</span>
                  {r.legacyDecision ? (
                    <span className="inline-flex flex-wrap items-center gap-1.5" data-legacy-decision={r.legacyDecision}>
                      <span className="text-xs text-slate-500">{t("decision")}</span>
                      <Badge label={states(r.legacyDecision)} tone={DECISION_TONE[r.legacyDecision]} />
                    </span>
                  ) : null}
                </div>
                <p className="profile-work-meta text-xs text-slate-500 mt-0.5 break-words" translate="no">
                  {t("author", { author: r.authorName ?? "—", organization: r.organizationName })}
                </p>
                {r.text ? (
                  <p className="text-[13px] text-slate-700 mt-2 whitespace-pre-wrap break-words" translate="no">
                    {r.text}
                  </p>
                ) : null}
                {r.attachments.length ? (
                  <ul className="mt-2 space-y-1" aria-label={t("attachments")}>
                    {r.attachments.map((f) => (
                      <li key={f.id} className="flex items-center gap-2 text-[13px]">
                        <Icon name="paperclip" />
                        {/* A BFF address, not an SPA route (apps/web/AGENTS.md). */}
                        <a className="text-primary hover:underline break-all" translate="no" href={`/api${path}/${r.id}/attachments/${f.id}`}>
                          {f.name}
                        </a>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            </article>
          ))}
        </div>
      ) : (
        <div className="imbc-card">
          <EmptyState icon="clock-counter-clockwise" title={t("empty")} />
        </div>
      )}
      {offset > 0 || page.data.hasMore ? (
        <div className="flex flex-wrap gap-2">
          <Button label={t("previous")} icon="caret-left" disabled={offset === 0} onClick={() => go(Math.max(0, offset - staffWorkPageSize))} />
          <Button label={t("next")} icon="caret-right" disabled={!page.data.hasMore} onClick={() => go(offset + staffWorkPageSize)} />
        </div>
      ) : null}
    </div>
  );
}

/**
 * Addresses of the earlier operator pages (owner's decision 30.11.2026, delta v1.4): the operator is sent to
 * «Работа с компанией» of the company, an IMBC reader to the operator records above or to the cooperation review.
 */
function EarlierOperatorPage({ kind }: { kind: Kind | "cooperation" }) {
  const profileId = useParams().profileId ?? "";
  const me = useMe();
  const location = useLocation();
  const t = useTranslations("privateWork.staff");
  if (me.isPending) return <p role="status">{t("loading")}</p>;
  const company = "/companies/" + encodeURIComponent(profileId);
  const imbc = me.data?.user.organizationType === "imbc";
  const to = !imbc
    ? company + "?tab=work"
    : kind === "cooperation"
      ? "/imbc/profiles/" + encodeURIComponent(profileId) + "/operator-cooperation"
      : company + "/operator-activity?kind=" + kind;
  return <Navigate to={to} replace state={location.state} />;
}
export const EarlierNotesPage = () => <EarlierOperatorPage kind="note" />;
export const EarlierVisitsPage = () => <EarlierOperatorPage kind="visit" />;
export const EarlierCooperationPage = () => <EarlierOperatorPage kind="cooperation" />;
