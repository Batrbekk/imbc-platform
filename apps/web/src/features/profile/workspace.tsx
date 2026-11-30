import { COMPLETENESS_SECTIONS, displayCompleteness, type OwnProfile, type SectionKind } from "@imbc/contracts";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { useTranslations } from "use-intl";
import { PageTitle } from "@/components/app/page-title";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { useManufacturerPortal } from "@/features/manufacturer-portal/data";
import { useFormat } from "@/i18n/format";
import { api, ApiError } from "@/lib/api";
import { useRefreshOrigin } from "@/lib/live-refresh";
import { Button as PortalButton, buttonClass } from "@/portal/ui/button";
import { Icon } from "@/portal/ui/icon";
import { PortalPageTitle } from "@/portal/ui/page-title";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { FreshnessPanel } from "./freshness-panel";
import { sectionPath, useOwnSections, useSubmissionState } from "./profile-data";
import { useOwnProfileAuthority } from "./scope";
import { SubmissionWorkflow } from "./submission-workflow";
import {
  ProfileChangesContext,
  ProfileEditModeContext,
  ProfileReturnedContext,
  ProfileReviewLockContext,
} from "./workspace-state";
import { ProfileView } from "./workspace-summary";
import "./workspace.css";

export const WORKSPACE_SECTIONS = [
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
    nav = useTranslations("nav"),
    common = useTranslations("common"),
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
  const editMode = summary && !mobile ? { editing, setEditing } : null;
  const percent = summary ? displayCompleteness(summary.completenessPct) : null;
  const done = summary?.sections.filter(
    (s) =>
      (COMPLETENESS_SECTIONS as readonly SectionKind[]).includes(s.kind) &&
      s.available &&
      s.completeness.percent >= 100,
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
  const links = WORKSPACE_SECTIONS.map((k) => {
    const s = summary?.sections.find((x) => x.kind === k);
    const notes = privateReturn ? (view?.remarks.filter((x) => x.kind === k).length ?? 0) : 0;
    const attention = notes > 0 || s?.revisionState === "submitted";
    const state = attention ? "attention" : s?.available && s.completeness.percent >= 100 ? "complete" : "incomplete";
    const label = e(`sections.${k}`),
      stateLabel = notes
        ? t("remarks", { count: notes })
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
  // REV-06, REV-08: the expert's comment is on the section; the returned notice carries every
  // returned section with its comment and a link, so the manufacturer does not hunt for it below.
  const remarks = privateReturn ? (view?.remarks ?? []) : [];
  const returnedNotice = (
    <div className="mfr-notice mfr-notice-warning" role="region" aria-label={t("returnedTitle")}>
      <Icon name="warning-circle" />
      <div className="min-w-0">
        <span>{t(remarks.length ? "returnedWithRemarks" : "returned")}</span>
        {remarks.length > 0 && (
          <ul>
            {remarks.map((r) => (
              <li key={r.kind} className="break-words">
                <Link
                  to={sectionPath(r.kind)}
                  className="font-medium underline"
                  aria-current={r.kind === kind ? "location" : undefined}
                >
                  {e(`sections.${r.kind}`)}
                </Link>
                {": "}
                <span className="whitespace-pre-wrap">{r.comment?.trim() ? r.comment : t("remarkNoComment")}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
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
            <Alert variant="destructive">
              <AlertDescription>{p("loadError")}</AlertDescription>
              <Button variant="outline" size="sm" onClick={() => void reload().catch(() => {})}>
                {common("retry")}
              </Button>
            </Alert>
          ) : (
            <Skeleton className="h-96" />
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
                          {t("count", { count: done ?? 0, total: COMPLETENESS_SECTIONS.length })}
                        </p>
                      </div>
                    )}
                    <div className="grid gap-2">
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
              {privateReturn
                ? returnedNotice
                : pendingReview
                  ? notice(t("pending"), true)
                  : reviewInProgress
                    ? notice(t("waiting"))
                    : null}
              {active?.available === false ? (
                notice(e(kind === "production" ? "optionalSoon" : "requiredSoon"))
              ) : (
                <ProfileReturnedContext.Provider value={privateReturn}>
                  <ProfileReviewLockContext.Provider value={locked}>
                    {children}
                  </ProfileReviewLockContext.Provider>
                </ProfileReturnedContext.Provider>
              )}
              {home && summary && profile.data && (
                <>
                  <details className="mfr-summary">
                    <summary>{t("additional")}</summary>
                    <ProfileView profile={profile.data} overview={summary} state={state} />
                    <p className="text-sm text-muted-foreground">{p("accountHint")}</p>
                    <Link className={buttonClass({})} to="/account">
                      {nav("account")}
                    </Link>
                  </details>
                  {profile.data.status === "verified" && summary.profileStatus === "verified" && (
                    <FreshnessPanel profileId={profile.data.profileId} />
                  )}
                </>
              )}
            </article>
          </div>
        )}
      </section>
     </ProfileEditModeContext.Provider>
    </ProfileChangesContext.Provider>
  );
}
