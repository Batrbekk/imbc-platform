// REV-02, REV-03 и таблица прав v1.4 (SME видит все профили): чужая или закрытая проверка анкеты — только просмотр.
// Те же разделы и решения, что у назначенного специалиста; кнопок решения, замечаний и результата нет. Сервер отдаёт
// это чтение любому SME (`/view`), а запись по-прежнему разрешает только назначенному (GEN-08).
import { SECTION_KINDS, reviewFieldTargets, type Locale, type SectionKind } from "@imbc/contracts";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useLocation } from "react-router";
import { useLocale, useTranslations } from "use-intl";
import { PageTitle } from "@/components/app/page-title";
import { useFormat } from "@/i18n/format";
import { ApiError } from "@/lib/api";
import { useMe } from "@/lib/session";
import { Badge } from "@/portal/ui/badge";
import { Button as PortalButton, buttonClass } from "@/portal/ui/button";
import { Icon } from "@/portal/ui/icon";
import { FieldNotes } from "@/features/profile/field-remark-context";
import { reviewOwnerName } from "./data";
import { reviewKeys, reviewsApi } from "./api";
import { ReviewDecisionEditor } from "./decision-editor";
import { compareSection } from "./comparison";
import { ReviewDiffCards } from "./diff-cards";
import { ReviewFailure } from "./feedback";
import { ReviewSectionView, type ReviewReadMap } from "./section-read";
import { ReviewRegistrationContact } from "./registration-contact";

const PROTOTYPE_ORDER: readonly SectionKind[] = ["main_information", "contacts", "personnel", "certificates", "documents", "products", "production"];
const never = () => Promise.reject(new ApiError(403, "forbidden", ""));
const nothing = () => undefined;

export function ReviewObservationPage({ assignmentId }: { assignmentId: string }) {
  const t = useTranslations("reviewWorkflow"),
    r = useTranslations("smeReview"),
    profile = useTranslations("profile"),
    sectionName = useTranslations("profileEditor.sections"),
    msg = useTranslations(),
    format = useFormat(),
    location = useLocation();
  const me = useMe(),
    actor = me.data?.user;
  const allowed = actor?.role === "expert" && actor.organizationType === "imbc";
  const from: unknown = (location.state as { from?: unknown } | null)?.from;
  const back = typeof from === "string" && (from === "/reviews" || from.startsWith("/reviews?")) ? from : "/reviews";
  const [picked, setPicked] = useState<SectionKind | null>(null);
  const view = useQuery({
    queryKey: [...reviewKeys.observation(assignmentId), actor?.id],
    enabled: allowed,
    retry: false,
    queryFn: async ({ signal }) => {
      const data = await reviewsApi.view(assignmentId, signal);
      if (data.assignment.id !== assignmentId) throw new ApiError(409, "assignment_changed", "");
      return data;
    },
  });
  const exact = view.data;
  const sections = useQueries({
    queries: SECTION_KINDS.map((kind) => ({
      queryKey: [...reviewKeys.observation(assignmentId), kind, actor?.id],
      enabled: !!exact,
      retry: false,
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const response = await reviewsApi.viewSection(assignmentId, kind, signal),
          expected = exact?.sections.find((value) => value.kind === kind);
        if (response.kind !== kind || !expected || response.revisionId !== expected.revisionId)
          throw new ApiError(409, "review_section_changed", "");
        return response;
      },
    })),
  });
  const graph: ReviewReadMap = Object.fromEntries(sections.flatMap((query) => (query.data ? [[query.data.kind, query.data]] : [])));
  const listed = [...(exact?.sections ?? [])].sort((a, b) => PROTOTYPE_ORDER.indexOf(a.kind) - PROTOTYPE_ORDER.indexOf(b.kind));
  const active = picked ?? listed[0]?.kind ?? "main_information";
  const pos = listed.findIndex((section) => section.kind === active);
  const diff = exact?.hasPendingChanges === true;
  // P2-22: the read-only view of a change review shows the same «Было / Стало» pairs as the assigned SME's workbench;
  // the server sends the published baseline (`accepted`) to this view too.
  const locale = useLocale() as Locale;
  const diffs = Object.fromEntries(Object.entries(graph).map(([k, v]) => [k, compareSection(v, msg, locale, format)]));
  const title = exact?.organizationName ? t("reviewTitle", { name: exact.organizationName }) : t("workbenchTitle");
  const bin = graph.main_information?.kind === "main_information" ? graph.main_information.data.bin : null;
  const name = reviewOwnerName(exact?.assignment.expertName);
  const owner = name ?? (exact?.assignment.expertId ? r("ownerUnnamed") : r("ownerNone"));
  // P2-22: the header names the assigned employee together with the role, not a bare account name.
  const ownerLabel = name ? r("ownerWithRole", { name }) : owner;
  return (
    <section className="review-page" data-screen="SME-REVIEW-VIEW" data-review-readonly="">
      <PageTitle title={title} />
      <header className="imbc-card review-heading">
        <nav className="profile-breadcrumbs" aria-label={r("tasks")}>
          <Link className={buttonClass({ small: true })} aria-label={t("backToQueue")} to={back}>
            <Icon name="arrow-left" />
            <span>{r("tasks")}</span>
          </Link>
          <span>/</span>
          <span>{r(diff ? "diff" : "initial")}</span>
        </nav>
        <div className="review-identity">
          <div>
            <h1 className="page-title" aria-label={title}>
              {exact?.organizationName ?? title}
            </h1>
            {exact && (
              <div className="review-meta">
                {bin && (
                  <span>
                    {msg("profile.bin")} <b className="tabular-nums">{bin}</b>
                  </span>
                )}
                <ReviewRegistrationContact registration={exact.registration} />
                <Badge
                  tone={exact.assignment.closedAt ? "neutral" : "info"}
                  label={exact.assignment.closedAt ? r("viewClosed") : profile(`statusValue.${exact.profileStatus}`)}
                />
                <span>{t("receivedDate", { date: format.dateTime(exact.assignment.receivedAt) })}</span>
                <Badge label={ownerLabel} />
                <Badge label={r("viewOnly")} tone="warning" />
              </div>
            )}
          </div>
        </div>
        {exact && (
          <div className="review-counters" data-review-view-notice="">
            <Icon name="eye" />
            <span>
              {exact.assignment.closedAt
                ? r("viewOnlyClosedHint", { date: format.dateTime(exact.assignment.closedAt) })
                : r("viewOnlyHint", { name: owner })}
            </span>
          </div>
        )}
      </header>
      {me.isPending ? (
        <p role="status">{t("loading")}</p>
      ) : !allowed ? (
        <ReviewFailure error={new ApiError(403, "forbidden", "")} />
      ) : view.isError ? (
        <ReviewFailure error={view.error} retry={() => void view.refetch()} />
      ) : !exact ? (
        <p role="status">{t("loading")}</p>
      ) : (
        <div className="review-columns">
          <aside className="profile-card review-sidebar">
            <h2>{r("navigation")}</h2>
            <nav aria-label={t("sections")}>
              {listed.map((v) => (
                <button
                  key={v.kind}
                  type="button"
                  className="review-nav-item"
                  aria-label={sectionName(v.kind) + " · " + (v.decision ? t(`outcome.${v.decision.outcome}`) : t("decisionMissing"))}
                  aria-current={v.kind === active ? "page" : undefined}
                  onClick={() => setPicked(v.kind)}
                >
                  <Icon name={v.decision?.outcome === "rejected" ? "chat-text" : v.decision ? "check-circle" : "circle"} />
                  <span>
                    <strong>{sectionName(v.kind)}</strong>
                    <small>{v.decision ? t(`outcome.${v.decision.outcome}`) : r("unchecked")}</small>
                  </span>
                  {diff && v.reviewRequired && !!diffs[v.kind]?.length && (
                    <Badge label={format.number(diffs[v.kind]?.length ?? 0)} tone="info" />
                  )}
                </button>
              ))}
            </nav>
          </aside>
          <article className="review-workspace mfr-stack">
            {listed.map((metadata) => {
              const query = sections[SECTION_KINDS.indexOf(metadata.kind)],
                v = query?.data,
                targets = v ? reviewFieldTargets(v.kind, "editable" in v.data ? v.data.editable : v.data) : [],
                fieldNotes = new Map(targets.flatMap(f => { const note=metadata.decision?.fieldRemarks?.find(n=>n.path===f.path); return note ? [[f.formPath,note.text] as const] : []; }));
              return (
                <section key={metadata.revisionId} hidden={active !== metadata.kind} className="mfr-stack" aria-label={sectionName(metadata.kind)}>
                  <div className="review-section-title">
                    <h2>{sectionName(metadata.kind)}</h2>
                    <Badge label={metadata.decision ? t(`outcome.${metadata.decision.outcome}`) : r("unchecked")} />
                  </div>
                  <ReviewDecisionEditor
                    readOnly
                    disabled
                    evidenceLoaded={!!v && !query?.isError}
                    assignmentId={assignmentId}
                    section={metadata}
                    targets={targets}
                    unverifiable={new Set()}
                    fileBlocked
                    blocked={nothing}
                    saved={nothing}
                    reload={never}
                    authorityLost={nothing}>
                    {query?.isError ? (
                      <ReviewFailure error={query.error} retry={() => void query.refetch()} />
                    ) : !v ? (
                      <p role="status">{t("loading")}</p>
                    ) : diff && metadata.reviewRequired ? (
                      <>
                        <ReviewDiffCards delta={diffs[metadata.kind]} />
                        <details open={metadata.items.length > 0}>
                          <summary>{r("allData")}</summary>
                          <FieldNotes.Provider value={fieldNotes}><ReviewSectionView section={v} graph={graph} /></FieldNotes.Provider>
                        </details>
                      </>
                    ) : (
                      <FieldNotes.Provider value={fieldNotes}><ReviewSectionView section={v} graph={graph} /></FieldNotes.Provider>
                    )}
                  </ReviewDecisionEditor>
                </section>
              );
            })}
            <nav className="review-section-actions" aria-label={r("navigation")}>
              <PortalButton small label={r("previous")} icon="caret-left" disabled={pos <= 0} onClick={() => setPicked(listed[pos - 1]!.kind)} />
              <span>{r("page", { current: format.number(pos + 1), total: format.number(listed.length) })}</span>
              <PortalButton
                small
                label={r("next")}
                icon="caret-right"
                disabled={pos < 0 || pos + 1 >= listed.length}
                onClick={() => setPicked(listed[pos + 1]!.kind)}
              />
            </nav>
          </article>
        </div>
      )}
    </section>
  );
}
