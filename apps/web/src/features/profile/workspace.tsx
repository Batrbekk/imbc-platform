import { displayCompleteness, type OwnProfile, type SectionKind } from "@imbc/contracts";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { useTranslations } from "use-intl";
import { PageTitle } from "@/components/app/page-title";
import { useManufacturerPortal } from "@/features/manufacturer-portal/data";
import { useFormat } from "@/i18n/format";
import { api, ApiError } from "@/lib/api";
import { useRefreshOrigin } from "@/lib/live-refresh";
import { Button as PortalButton, buttonClass } from "@/portal/ui/button";
import { Icon } from "@/portal/ui/icon";
import { ErrorState } from "@/portal/ui/error-state";
import { SkeletonCards } from "@/portal/ui/skeleton";
import { sectionRemarks, useOwnReview } from "./review-notes";
import { PortalPageTitle } from "@/portal/ui/page-title";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { sectionPath, useOwnSections, useSubmissionState } from "./profile-data";
import { useOwnProfileAuthority } from "./scope";
import { FreshnessPanel } from "./freshness-panel";
import { SubmissionWorkflow } from "./submission-workflow";
import {
  ProfileChangesContext,
  ProfileEditModeContext,
  ProfileReturnedContext,
  ProfileReviewLockContext,
} from "./workspace-state";
import "./workspace.css";

const WORKSPACE_SECTIONS = [
  "main_information",
  "contacts",
  "personnel",
  "certificates",
  "documents",
  "products",
  "production",
] as const satisfies readonly SectionKind[];

export function ProfileWorkspace({
  kind,
  home = false,
  children,
}: {
  kind: SectionKind;
  home?: boolean;
  children: ReactNode;
}) {
  const t = useTranslations("manufacturerProfileWorkspace"),
    e = useTranslations("profileEditor"),
    p = useTranslations("profile"),
    format = useFormat();
  const mobile = useSmallScreen(),
    scope = useOwnProfileAuthority("own"),
    origin = useRefreshOrigin(),
    portal = useManufacturerPortal();
  const [pending, setPending] = useState(false),
    rail = useRef<HTMLElement>(null);
  const profile = useQuery({
    queryKey: scope.queryKey,
    enabled: scope.allowed,
    queryFn: ({ signal }) =>
      scope.read(signal, () => api<OwnProfile>("/v1/profiles/own", { signal, passive: origin.passive.current })),
  });
  const overview = useOwnSections(origin.passive);
  const submission = useSubmissionState(() =>
    origin.run(() =>
      Promise.allSettled([
        profile.refetch({ cancelRefetch: false, throwOnError: true }),
        overview.refetch({ cancelRefetch: false, throwOnError: true }),
      ]),
    ),
  );
  const denied =
    !scope.allowed ||
    scope.authorityDenied ||
    overview.authorityDenied ||
    submission.authorityDenied ||
    [profile.error, overview.error, submission.error].some(
      (x) => x instanceof ApiError && [401, 403, 404].includes(x.status),
    );
  const summary =
    !denied && profile.data && overview.data && profile.data.profileId === overview.data.profileId
      ? overview.data
      : undefined;
  const view = portal.view && portal.view.profileId === summary?.profileId ? portal.view : undefined;
  const stage = view?.lifecycle;
  const privateReturn = stage === "needs_revision" || (!stage && summary?.profileStatus === "returned");
  const reviewInProgress =
    stage === "under_review" ||
    (!stage && (summary?.profileStatus === "under_review" || summary?.profileStatus === "submitted"));
  const pendingReview = stage === "pending_changes" || (!stage && summary?.hasPendingChanges);
  const published = view?.published ?? summary?.profileStatus === "verified";
  const preview = (
    <Link to="/manufacturer/preview" className={buttonClass({})}>
      <Icon name="eye" />
      {t(published ? "previewLive" : "previewDraft")}
    </Link>
  );
  const state = submission.data?.profileId === summary?.profileId ? submission.data : undefined;
  // MAN-45: one edit mode for the whole published profile, kept in the query cache so that it survives
  // moving between sections (each section route remounts the workspace), as `beginEdit` in the prototype.
  const client = useQueryClient();
  const editKey = ["profile", "edit-mode", summary?.profileId ?? "none"] as const;
  const editFlag = useQuery<boolean>({ queryKey: editKey, queryFn: skipToken, initialData: false, gcTime: Infinity }).data;
  const locked = Boolean(summary?.readOnly || reviewInProgress || pendingReview || state?.activeAssignmentId);
  const canBeginEdit = (state?.profileStatus ?? summary?.profileStatus) === "verified" && !privateReturn && !locked;
  // As in the prototype, the sidebar offers «Отправить изменения» only in edit mode; saved, unsent changes
  // are announced in the section (MAN-46) and sent after «Редактировать профиль».
  const editing = Boolean(canBeginEdit && editFlag);
  const setEditing = (value: boolean) => client.setQueryData(editKey, value);
  useEffect(() => {
    if (summary && state && !canBeginEdit && editFlag) client.setQueryData(editKey, false);
  });
  // «Редактировать профиль» on the overview (P:459 beginEdit) arrives with `state.beginEdit`.
  const location = useLocation();
  const begin = (location.state as { beginEdit?: boolean } | null)?.beginEdit === true;
  const begun = useRef<string | null>(null);
  useEffect(() => {
    // Once per navigation entry: a later «Отменить изменения» must not be undone by a refetch.
    if (!begin || !canBeginEdit || mobile || !summary || begun.current === location.key) return;
    begun.current = location.key;
    client.setQueryData(["profile", "edit-mode", summary.profileId], true);
  }, [begin, canBeginEdit, mobile, summary, client, location.key]);
  // Without the sections summary there is no sidebar: the section keeps its own Edit button.
  const editMode = summary && !mobile ? { editing, setEditing, canBegin: canBeginEdit } : null;
  const percent = summary ? displayCompleteness(summary.completenessPct) : null;
  // PP:574 `completedCount`: «N из 7 секций заполнено» — по всем семи разделам рабочей области, как в прототипе;
  // процент остаётся серверным (обязательные разделы, COMPLETENESS_SECTIONS).
  const done = summary?.sections.filter(
    (s) => (WORKSPACE_SECTIONS as readonly SectionKind[]).includes(s.kind) && s.available && s.completeness.percent >= 100,
  ).length;
  const active = summary?.sections.find((s) => s.kind === kind);
  useEffect(() => {
    const node = rail.current?.querySelector<HTMLElement>("[aria-current]");
    if (!mobile || !node || !rail.current) return;
    const box = node.getBoundingClientRect(),
      area = rail.current.getBoundingClientRect();
    if (box.left < area.left) rail.current.scrollLeft += box.left - area.left;
    else if (box.right > area.right) rail.current.scrollLeft += box.right - area.right;
  }, [kind, mobile, summary]);
  // MAN-44, REV-06…08: `navLink` прототипа (PP:560) — число замечаний SME у раздела (комментарий раздела, замечания к
  // полям, отклонённые документы и сертификаты); без подробностей проверки — по разделам, возвращённым в портале.
  const review = useOwnReview(privateReturn);
  const links = WORKSPACE_SECTIONS.map((k) => {
    const s = summary?.sections.find((x) => x.kind === k);
    const notes = !privateReturn
      ? 0
      : review
        ? sectionRemarks(review.sections.find((x) => x.kind === k)).count
        : (view?.remarks.filter((x) => x.kind === k).length ?? 0);
    const attention = notes > 0 || s?.revisionState === "submitted";
    const state = attention ? "attention" : s?.available && s.completeness.percent >= 100 ? "complete" : "incomplete";
    const label = e(`sections.${k}`),
      stateLabel = notes
        ? t("remarks", { count: format.number(notes) })
        : t(s && !s.available ? "unavailable" : state === "complete" ? "complete" : "incomplete");
    const body = (
      <>
        <span className="mfr-nav-status">
          <Icon name={attention ? "warning-circle" : state === "complete" ? "check-circle" : "circle"} />
        </span>
        <span>{label}</span>
        {notes > 0 && <small>{format.number(notes)}</small>}
      </>
    );
    const props = {
      "data-state": state,
      "aria-label": `${label}, ${stateLabel}`,
      className: "mfr-nav-item",
      "aria-current": k === kind ? (mobile ? ("location" as const) : ("page" as const)) : undefined,
    };
    return s && !s.available ? (
      <span key={k} {...props} aria-disabled="true">
        {body}
      </span>
    ) : (
      <Link key={k} {...props} to={sectionPath(k)}>
        {body}
      </Link>
    );
  });
  async function reload() {
    const results = await Promise.allSettled([
      profile.refetch({ throwOnError: true }),
      overview.refetch({ throwOnError: true }),
      submission.refetch({ throwOnError: true }),
    ]);
    for (const res of results) if (res.status === "rejected") throw res.reason;
  }
  const error = denied || ((profile.isError || overview.isError) && !summary);
  const navRail = (
    <nav
      ref={rail}
      id={mobile ? "manufacturer-section-tabs" : undefined}
      aria-label={t("sections")}
      className={mobile ? "profile-tabs imbc-card" : "p-2"}
    >
      {links}
    </nav>
  );
  const notice = (label: string, warning = false) => (
    <div className={`mfr-notice${warning ? " mfr-notice-warning" : ""}`}>
      <Icon name={warning ? "warning-circle" : "info"} />
      <span>{label}</span>
    </div>
  );
  return (
    <ProfileChangesContext.Provider value={setPending}>
     <ProfileEditModeContext.Provider value={editMode}>
      <section data-screen="MFR-02" data-manufacturer-profile="" className="space-y-4 min-w-0">
        <PageTitle title={home ? t("title") : e(`sections.${kind}`)} />
        <PortalPageTitle title={t("title")} actions={mobile && preview} />
        {home && (error || !summary) ? (
          error ? (
            <ErrorState title={p("loadError")} onRetry={() => void reload().catch(() => {})} />
          ) : (
            <SkeletonCards cards={2} />
          )
        ) : (
          <div className={mobile ? "space-y-3" : "flex items-start gap-4"}>
            {mobile ? (
              navRail
            ) : (
              <aside className="mfr-profile-sidebar w-72 max-w-[260px] shrink-0">
                <div className="profile-card">
                  <header className="profile-card-header">
                    <h2>{t("sections")}</h2>
                  </header>
                  {navRail}
                  <div className="border-t border-border p-3 space-y-3">
                    {percent !== null && (
                      <div className="space-y-1">
                        <p className="flex items-center justify-between gap-2 text-xs text-slate-600">
                          <span>{t("progress")}</span>
                          <strong className="font-semibold tabular-nums text-slate-900">
                            {format.number(percent)}%
                          </strong>
                        </p>
                        <div
                          className="flex w-full h-2 overflow-hidden rounded-full bg-slate-100"
                          role="progressbar"
                          aria-label={t("progress")}
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={percent}
                        >
                          <span className="bg-primary" style={{ width: percent + "%" }} />
                        </div>
                        <p className="text-xs text-slate-500">
                          {t("count", { count: format.number(done ?? 0), total: format.number(WORKSPACE_SECTIONS.length) })}
                        </p>
                      </div>
                    )}
                    <div className="mfr-sidebar-actions grid gap-2">
                      {preview}
                      {summary && canBeginEdit && !editing ? (
                        <PortalButton
                          primary
                          icon="pencil-simple"
                          label={e("edit")}
                          onClick={() => setEditing(true)}
                        />
                      ) : summary && (
                        <SubmissionWorkflow
                          overview={summary}
                          state={state}
                          stateError={profile.isError || overview.isError || submission.isError}
                          reload={reload}
                          pendingEdits={pending}
                        />
                      )}
                    </div>
                  </div>
                </div>
              </aside>
            )}
            <article
              id="manufacturer-profile-active"
              data-profile-section={kind}
              aria-label={e(`sections.${kind}`)}
              className="mfr-stack min-w-0 flex-1"
            >
              {mobile && notice(t("mobile"))}
              {/* REV-06, REV-08: замечания SME — в самом разделе (`reviewBanner`, PP:590), а не общим списком сверху. */}
              {privateReturn
                ? null
                : pendingReview
                  ? notice(t("pending"), true)
                  : reviewInProgress
                    ? notice(t("waiting"))
                    : null}
              {active?.available === false ? (
                // Решение владельца 06.12.2026: «Производство» обязательно, как и остальные разделы (MAN-41).
                notice(e("requiredSoon"))
              ) : (
                <ProfileReturnedContext.Provider value={privateReturn}>
                  <ProfileReviewLockContext.Provider value={locked}>
                    {children}
                  </ProfileReviewLockContext.Provider>
                </ProfileReturnedContext.Provider>
              )}
              {home && summary && profile.data?.status === "verified" && summary.profileStatus === "verified" && (
                <FreshnessPanel profileId={profile.data.profileId} />
              )}
            </article>
          </div>
        )}
      </section>
     </ProfileEditModeContext.Provider>
    </ProfileChangesContext.Provider>
  );
}
