import { can, SECTION_KINDS, type Locale, type ProfileTier, type ReviewSubmitResult, type SectionKind } from "@imbc/contracts";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useBeforeUnload, useBlocker, useLocation, useNavigate } from "react-router";
import { useLocale, useTranslations } from "use-intl";
import { PageTitle } from "@/components/app/page-title";
import { Badge } from "@/portal/ui/badge";
import { Icon } from "@/portal/ui/icon";
import { buttonClass, Button as PortalButton } from "@/portal/ui/button";
import { SMALL_SCREEN_QUERY, useSmallScreen } from "@/portal/ui/use-small-screen";
import { Panel } from "@/portal/ui/panel";
import { PreviewContent } from "@/features/manufacturer-portal/preview";
import { readCatalogVisibility } from "@/features/diligence/api";
import { reviewFieldTargets } from "@imbc/contracts";
import { compareSection } from "./comparison";
import { ReviewDiffCards } from "./diff-cards";
import { UnsavedDialog } from "@/features/profile/unsaved-dialog";
import { useFormat } from "@/i18n/format";
import { ApiError } from "@/lib/api";
import { useMe } from "@/lib/session";
import { linkClass } from "@/portal/ui/field";
import { toast } from "@/portal/ui/toast-store";
import { reviewKeys, reviewsApi } from "./api";
import { ReviewFailure } from "./feedback";
import { FieldRemarkSummary } from "./field-remark-editor";
import { ReviewDecisionEditor, type ReviewShortcuts } from "./decision-editor";
import { FieldNotes } from "@/features/profile/field-remark-context";
import { ReviewSectionView, type ReviewReadMap } from "./section-read";
import { InitialApprovalPanel } from "./initial-approval-panel";
const PROTOTYPE_ORDER: readonly SectionKind[] = ["main_information", "contacts", "personnel", "certificates", "documents", "products", "production"];
import { reviewAuthorityLost, reviewSectionFileBlocked, reviewUnverifiableItems } from "./data";
import { ReviewRegistrationContact } from "./registration-contact";

export function ReviewWorkbenchPage({ assignmentId }: { assignmentId: string }) {
  const t = useTranslations("reviewWorkflow"),
    sectionName = useTranslations("profileEditor.sections"),
    profile = useTranslations("profile"),
    format = useFormat();
  const msg = useTranslations(),
    r = useTranslations("smeReview"),
    editor = useTranslations("profileEditor"),
    locale = useLocale() as Locale,
    small = useSmallScreen();
  const [preview, setPreview] = useState(false),
    [context, setContext] = useState(false),
    [picked, setPicked] = useState<SectionKind | null>(null);
  const editorCommands = useRef<ReviewShortcuts>(null);
  const me = useMe(),
    actor = me.data?.user,
    client = useQueryClient(),
    location = useLocation(),
    navigate = useNavigate(),
    visibility = useTranslations("catalogVisibility");
  const allowed = actor?.role === "expert" && can(actor.role, "profile.verify") !== null;
  const from: unknown = (location.state as { from?: unknown } | null)?.from;
  const back = typeof from === "string" && (from === "/reviews" || from.startsWith("/reviews?")) ? from : "/reviews";
  const key = [...reviewKeys.workbench(assignmentId), actor?.id],
    started = useRef(false);
  const [opened, setOpened] = useState(false),
    [blockedKinds, setBlockedKinds] = useState<Partial<Record<SectionKind, boolean>>>({});
  // REV-07, REV-08: which result the expert is about to send, so the dialog says what will happen.
  const [confirm, setConfirm] = useState<"return" | "approve" | null>(null),
    [closed, setClosed] = useState<ReviewSubmitResult | null>(null);
  const [authorityError, setAuthorityError] = useState<unknown>(null),
    [reloadingAuthority, setReloadingAuthority] = useState(false);
  const authorityLost = useCallback(
    (error: unknown) => {
      setAuthorityError(error);
      setConfirm(null);
      // Keep drafts mounted, but mark server metadata stale without issuing another automatic write/read.
      void client.invalidateQueries({
        queryKey: [...reviewKeys.workbench(assignmentId), actor?.id],
        refetchType: "none",
      });
    },
    [client, assignmentId, actor?.id],
  );
  const trigger = useRef<HTMLButtonElement>(null);
  const open = useMutation({
    mutationFn: () => reviewsApi.open(assignmentId),
    retry: false,
    onSuccess: (data) => {
      client.setQueryData(key, data);
      setOpened(true);
      void client.invalidateQueries({ queryKey: reviewKeys.queues });
    },
  });
  useEffect(() => {
    if (allowed && !small && !started.current) {
      started.current = true;
      open.mutate();
    }
  }, [allowed, small, open]);
  const workbench = useQuery({
    queryKey: key,
    queryFn: async ({ signal }) => {
      const data = await reviewsApi.read(assignmentId, signal);
      if (data.assignment.id !== assignmentId) throw new ApiError(409, "assignment_changed", "");
      if (data.assignment.expertId !== actor?.id) throw new ApiError(403, "forbidden", "");
      return data;
    },
    enabled: allowed && (opened || small) && !closed && authorityError === null,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
  const exact = allowed ? workbench.data : undefined,
    sections = useQueries({
      queries: SECTION_KINDS.map((kind) => ({
        queryKey: [...reviewKeys.section(assignmentId, kind), actor?.id, small],
        enabled: allowed && (opened || small) && !!exact && !closed && !workbench.isError && authorityError === null,
        queryFn: async ({ signal }: { signal: AbortSignal }) => {
          const response = await reviewsApi.section(assignmentId, kind, signal, small),
            expected = exact?.sections.find((value) => value.kind === kind);
          if (response.kind !== kind || !expected || response.revisionId !== expected.revisionId)
            throw new ApiError(409, "review_section_changed", "");
          return response;
        },
        refetchOnWindowFocus: false,
      })),
    });
  const graph: ReviewReadMap = Object.fromEntries(
    sections.flatMap((query) => (query.data ? [[query.data.kind, query.data]] : [])),
  );
  const submit = useMutation({
    mutationFn: ({ tier }: { tier?: ProfileTier; approve: boolean }) => reviewsApi.submit(assignmentId, tier),
    retry: false,
    onSuccess: (data, { approve }) => {
      setClosed(data);
      void announce(data, approve);
      setConfirm(null);
      void client.invalidateQueries({ queryKey: reviewKeys.queues });
      void client.invalidateQueries({ queryKey: reviewKeys.workbench(assignmentId), refetchType: "none" });
    },
    onError: (error) => {
      if (reviewAuthorityLost(error)) authorityLost(error);
    },
  });
  /**
   * js/sme-profile-review.js `resolve`: окно закрывается, эксперт возвращается к задачам, тост «Профиль опубликован» /
   * «Замечания отправлены производителю». IMBC-11, REV-07: тот же тост говорит, видят ли компанию операторы, и при
   * отсутствии или «красном» результате благонадёжности ведёт к его указанию — раньше это показывал экран результата.
   */
  const announce = async (data: ReviewSubmitResult, approve: boolean) => {
    const result = r(approve ? "approved" : "revised"),
      readable = actor?.organizationType === "imbc" && can(actor.role, "imbc_records.read") !== null;
    const seen = readable ? await readCatalogVisibility(data.profileId).catch(() => null) : null;
    if (!seen) return toast(result);
    const settable =
      actor?.role === "expert" &&
      can(actor.role, "imbc_records.edit") !== null &&
      (seen.hiddenReason === "no_diligence_result" || seen.hiddenReason === "diligence_red");
    const state = seen.visibleToOperators
      ? visibility("visible")
      : `${visibility("hidden")}${seen.hiddenReason ? ` ${visibility(`reason.${seen.hiddenReason}`)}` : ""}`;
    toast(t("resultToast", { result, visibility: state }), {
      type: seen.visibleToOperators ? "success" : "warning",
      important: !seen.visibleToOperators,
      ...(settable && {
        openLabel: visibility("setResult"),
        open: () => void navigate(`/imbc/profiles/${data.profileId}/due-diligence`, { state: { from: back } }),
      }),
    });
  };
  const dirty = Object.values(blockedKinds).some(Boolean),
    // После отправки результата черновиков нет: уход к задачам не спрашивает «Уйти без сохранения?».
    navigating = !closed && (dirty || submit.isPending);
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) => navigating && currentLocation.pathname !== nextLocation.pathname,
  );
  // js/sme-profile-review.js `back()`: после отправки результата — к списку задач (флоу прототипа). Эффект объявлен после
  // useBlocker: тот обновляет условие в своём эффекте, и переход проверяется уже по текущему условию.
  useEffect(() => {
    if (closed && !submit.isPending) void navigate(back);
  }, [closed, submit.isPending, navigate, back]);
  useBeforeUnload(
    useCallback(
      (event) => {
        if (navigating) {
          event.preventDefault();
          event.returnValue = "";
        }
      },
      [navigating],
    ),
  );
  const blocked = useCallback(
    (kind: SectionKind, value: boolean) =>
      setBlockedKinds((current) => (current[kind] === value ? current : { ...current, [kind]: value })),
    [],
  );
  const reload = async () => {
    setReloadingAuthority(true);
    try {
      const result = await workbench.refetch();
      if (result.isError || !result.data) throw result.error;
      if (result.data.assignment.id !== assignmentId) throw new ApiError(409, "assignment_changed", "");
      if (result.data.assignment.expertId !== actor?.id) throw new ApiError(403, "forbidden", "");
      setAuthorityError(null);
      return result.data;
    } catch (error) {
      if (reviewAuthorityLost(error)) authorityLost(error);
      throw error;
    } finally {
      setReloadingAuthority(false);
    }
  };
  const changed =
    authorityError !== null ||
    reloadingAuthority ||
    workbench.isError ||
    sections.some((query) => query.error instanceof ApiError && [403, 409].includes(query.error.status));
  const unavailable = sections.some((query) => query.isError || query.isPending || query.isFetching);
  const title = exact?.organizationName ? t("reviewTitle", { name: exact.organizationName }) : t("workbenchTitle");
  const previewQuery = useQuery({
    queryKey: ["review-operator-preview", assignmentId, actor?.id, actor?.organizationId],
    enabled: allowed && preview && !closed && !changed && !!exact,
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const data = await reviewsApi.preview(assignmentId, signal);
      if (data.profileId !== exact?.profileId || data.accountId !== actor?.id) throw new ApiError(403, "forbidden", "");
      return data;
    },
  });
  const diffs = Object.fromEntries(Object.entries(graph).map(([k, v]) => [k, compareSection(v, msg, locale, format)]));
  // sme-profile-review.js: sections are listed in the prototype's order (certificates and documents before products).
  const byPrototype = <T extends { kind: SectionKind }>(rows: readonly T[]) =>
    [...rows].sort((a, b) => PROTOTYPE_ORDER.indexOf(a.kind) - PROTOTYPE_ORDER.indexOf(b.kind));
  const listed = byPrototype(exact?.sections ?? []);
  const diff = exact?.hasPendingChanges === true,
    required = listed.filter((v) => v.reviewRequired);
  const active = picked ?? (diff ? required[0]?.kind : undefined) ?? "main_information";
  const ordered = diff && !context ? required : listed,
    pos = ordered.findIndex((v) => v.kind === active);
  const rejected = exact?.sections.some((v) => v.reviewRequired && v.decision?.outcome === "rejected");
  // Решение владельца 30.11.2026: публикация первичной анкеты — панель с выбором Tier. Если сохранённое отклонение
  // раздела вернёт анкету на доработку, остаётся прежнее окно подтверждения (уровня у возвращённой анкеты нет).
  const keptRejection = exact?.sections.some((v) => v.decision?.outcome === "rejected") ?? false;
  const initialApprove = confirm === "approve" && !diff && !keptRejection;
  // Сохранённое отклонение вернёт анкету производителю: окно — «Замечания для производителя», как у «Вернуть».
  const returning = confirm === "return" || (confirm === "approve" && !diff && keptRejection);
  const submitDisabled =
    !exact?.canSubmitResult || dirty || changed || unavailable || workbench.isFetching || submit.isPending;
  const notesIn=(v: NonNullable<typeof exact>["sections"][number])=>{
    const d=v.decision, fields=d?.outcome==="rejected" ? d.fieldRemarks??[] : [];
    return fields.length+Number(d?.outcome==="rejected" && !!d.comment && d.comment!==fields[0]?.text)+v.items.filter(item=>item.decision?.outcome==="rejected").length;
  };
  const nav = (v: NonNullable<typeof exact>["sections"][number]) => (
    <button
      key={v.kind}
      type="button"
      className="review-nav-item"
      aria-label={
        sectionName(v.kind) + " · " + (v.decision ? t(`outcome.${v.decision.outcome}`) : t("decisionMissing"))
      }
      aria-current={v.kind === active ? "page" : undefined}
      onClick={() => setPicked(v.kind)}
    >
      <Icon
        name={
          v.decision?.outcome === "rejected" ? "chat-text" : v.decision ? "check-circle" : diff ? "git-diff" : "circle"
        }
      />
      <span>
        <strong>{sectionName(v.kind)}</strong>
        {!diff && <small>{v.decision ? t(`outcome.${v.decision.outcome}`) : r("unchecked")}</small>}
      </span>
      {notesIn(v)>0 && <Badge label={r("notes",{count:format.number(notesIn(v))})} tone="warning" />}
      {!!diffs[v.kind]?.length && <Badge label={format.number(diffs[v.kind]?.length ?? 0)} tone="info" />}
    </button>
  );
  // js/sme-profile-review.js: «Замечаний: N» и «Вернуть на доработку (N)» — замечания к полям и к разделу целиком.
  const remarkCount = (exact?.sections ?? []).reduce((count,v)=>count+notesIn(v),0);
  const bin = !changed && graph.main_information?.kind === "main_information" ? graph.main_information.data.bin : null;
  return (
    <section className="review-page" data-screen={diff ? "SME-REVIEW-DIFF" : "SME-REVIEW-INITIAL"}>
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
                {/* REV-07, REV-08: after the result is sent the header shows the status it produced. */}
                <Badge
                  tone={closed ? (closed.profileStatus === "verified" ? "success" : "warning") : "info"}
                  label={
                    closed
                      ? profile(`statusValue.${closed.profileStatus}`)
                      : diff
                        ? t("pendingChanges")
                        : profile(`statusValue.${exact.profileStatus}`)
                  }
                />
                {/* P2-22: the assigned employee (the workbench opens only for them) with the role. */}
                {actor?.fullName && <Badge label={r("ownerWithRole", { name: actor.fullName })} />}
              </div>
            )}
          </div>
          {exact && !closed && (
            <div className="review-decisions">
              {!diff && (
                <PortalButton
                  small
                  label={r("preview")}
                  icon="eye"
                  disabled={changed}
                  onClick={() => setPreview(true)}
                />
              )}{" "}
              {small ? (
                <Badge label={r("locked")} />
              ) : (
                <>
                  <PortalButton
                    small
                    icon="arrow-u-up-left"
                    label={r(diff ? "reject" : "return") + (remarkCount ? ` (${format.number(remarkCount)})` : "")}
                    disabled={submitDisabled || !rejected}
                    onClick={() => setConfirm("return")}
                  />
                  <button
                    type="button"
                    ref={trigger}
                    className={buttonClass({ primary: true, small: true })}
                    disabled={submitDisabled || !!rejected}
                    onClick={() => setConfirm("approve")}
                  >
                    <Icon name="check" />
                    <span>{r(diff ? "approve" : "publish")}</span>
                  </button>
                </>
              )}
            </div>
          )}
        </div>
        {exact && (
          <div className="review-counters">
            <Icon name={diff ? "git-diff" : "list-checks"} />
            <span>
              {diff
                ? r("sectionsChanged", { count: format.number(required.length) })
                : r("reviewed", { count: format.number(exact.sections.filter((v) => v.decision).length) })}
            </span>
            <span>
              {diff
                ? unavailable || required.some((section) => !diffs[section.kind])
                  ? "—"
                  : r("fieldsChanged", {
                      count: format.number(Object.values(diffs).reduce((n, d) => n + (d?.length ?? 0), 0)),
                    })
                : r("notes", { count: format.number(remarkCount) })}
            </span>
          </div>
        )}
      </header>
      {me.isPending ? (
        <p role="status">{t("loading")}</p>
      ) : !allowed ? (
        <ReviewFailure error={new ApiError(403, "forbidden", "")} />
      ) : open.isError && !small ? (
        <ReviewFailure error={open.error} retry={() => open.mutate()} />
      ) : !exact || (!opened && !small) ? (
        workbench.isError ? (
          <ReviewFailure error={workbench.error} retry={() => void workbench.refetch()} />
        ) : (
          <p role="status">{t("opening")}</p>
        )
      ) : closed ? (
        <p role="status">{t("resultSaved")}</p>
      ) : (
        <>
          {workbench.isError && (
            <ReviewFailure error={workbench.error} retry={() => void reload().catch(() => undefined)} />
          )}
          {authorityError !== null && (
            <section className="space-y-3" aria-label={t("reload")}>
              <ReviewFailure error={authorityError} />
              <p className="text-sm">{t("reloadPreservesIntent")}</p>
              <PortalButton
                label={t("reload")}
                disabled={reloadingAuthority}
                onClick={() => void reload().catch(() => undefined)}
              />
            </section>
          )}
          <div className="review-columns">
            <aside className="profile-card review-sidebar">
              <h2>{r(diff ? "changed" : "navigation")}</h2>
              <nav aria-label={t("sections")}>
                {(diff ? required : listed).map(nav)}
                {diff && required.length < exact.sections.length && (
                  <div className="review-unchanged">
                    <button
                      type="button"
                      className="review-context-toggle"
                      aria-expanded={context}
                      onClick={() => {
                        if (context && !required.some((v) => v.kind === active)) setPicked(null);
                        setContext(!context);
                      }}
                    >
                      <Icon name={context ? "caret-down" : "caret-right"} />
                      {r("unchanged")}
                    </button>
                    {context && listed.filter((v) => !v.reviewRequired).map(nav)}
                  </div>
                )}
              </nav>
            </aside>
            <article className="review-workspace mfr-stack">
              {exact.sections.map((metadata) => {
                const query = sections[SECTION_KINDS.indexOf(metadata.kind)],
                  v = query?.data,
                  delta = diffs[metadata.kind],
                  targets = v ? reviewFieldTargets(v.kind,"editable" in v.data ? v.data.editable : v.data) : [];
                const locked =
                  small ||
                  changed ||
                  unavailable ||
                  submit.isPending ||
                  workbench.isFetching ||
                  !metadata.reviewRequired;
                // REV-06: a section is accepted only when each document and certificate in it is
                // verified; say what is still missing instead of a silently disabled button.
                const rejectedItems = metadata.items.filter((x) => x.decision?.outcome === "rejected").length;
                const acceptHint =
                  locked || metadata.decision?.outcome === "verified" || !v
                    ? null
                    : blockedKinds[metadata.kind]
                      ? r("acceptHint.unsaved")
                      : metadata.decision?.comment
                        ? r("acceptHint.remark")
                        : reviewSectionFileBlocked(v)
                          ? r("acceptHint.files")
                          : rejectedItems
                              ? r("acceptHint.rejected", { count: rejectedItems, total: format.number(rejectedItems) })
                              : null;
                return (
                  <section
                    key={metadata.revisionId}
                    hidden={active !== metadata.kind || workbench.isError}
                    className="mfr-stack"
                    aria-label={sectionName(metadata.kind)}
                  >
                    <div className="review-section-title">
                      <h2>{sectionName(metadata.kind)}</h2>
                      {!small && metadata.reviewRequired && (
                        <div className="review-section-actions">
                          <PortalButton
                            small
                            icon="check"
                            label={r("accept")}
                            disabled={
                              locked ||
                              !!blockedKinds[metadata.kind] ||
                              !!metadata.decision?.comment ||
                              metadata.decision?.outcome === "verified" ||
                              !v ||
                              reviewSectionFileBlocked(v) ||
                              rejectedItems > 0 || metadata.decision?.outcome === "rejected"
                            }
                            onClick={() => editorCommands.current?.accept()}
                          />
                          <PortalButton
                            small
                            icon="plus"
                            label={r("addRemark")}
                            disabled={locked}
                            onClick={() => editorCommands.current?.remark()}
                          />
                        </div>
                      )}
                    </div>
                    {!small && metadata.reviewRequired && acceptHint && (
                      <p className="text-sm text-muted-foreground" data-review-accept-hint={metadata.kind}>
                        {acceptHint}
                      </p>
                    )}
                    {workbench.isError ? null : query?.isError ? (
                      <ReviewFailure error={query.error} retry={() => void query.refetch()} />
                    ) : !v ? (
                      <p role="status">{t("loading")}</p>
                    ) : diff && metadata.reviewRequired ? (
                      <>
                        <ReviewDiffCards
                          delta={delta}
                          action={(field) =>
                            !small && (
                              <PortalButton
                                small
                                icon="chat-text"
                                label={r("remark")}
                                disabled={locked || !targets.some((target) => target.diffKey === field.key)}
                                onClick={() => editorCommands.current?.remark(field.key)}
                              />
                            )
                          }
                        />
                        <details>
                          <summary>{r("allData")}</summary>
                          <FieldNotes.Provider value={new Map(targets.flatMap(target => { const note=metadata.decision?.fieldRemarks?.find(n=>n.path===target.path); return note ? [[target.formPath, r("savedRemark")+": "+note.text] as const] : []; }))}><ReviewSectionView section={v} graph={graph} /></FieldNotes.Provider>
                        </details>
                      </>
                    ) : (
                      <FieldNotes.Provider value={new Map(targets.flatMap(target => { const note=metadata.decision?.fieldRemarks?.find(n=>n.path===target.path); return note ? [[target.formPath, r("savedRemark")+": "+note.text] as const] : []; }))}><ReviewSectionView section={v} graph={graph} /></FieldNotes.Provider>
                    )}
                    <ReviewDecisionEditor
                      commands={active === metadata.kind ? editorCommands : undefined}
                      readOnly={small}
                      assignmentId={assignmentId}
                      section={metadata}
                      targets={targets}
                      disabled={locked}
                      unverifiable={v ? reviewUnverifiableItems(v) : new Set()}
                      fileBlocked={v ? reviewSectionFileBlocked(v) : true}
                      blocked={blocked}
                      saved={() => {
                        void client.invalidateQueries({ queryKey: reviewKeys.workbench(assignmentId) });
                      }}
                      reload={reload}
                      authorityLost={authorityLost}
                    />
                  </section>
                );
              })}
              <nav className="review-section-actions" aria-label={r("navigation")}>
                <PortalButton
                  small
                  label={r("previous")}
                  icon="caret-left"
                  disabled={pos <= 0}
                  onClick={() => setPicked(ordered[pos - 1]!.kind)}
                />
                <span>{r("page", { current: format.number(pos + 1), total: format.number(ordered.length) })}</span>
                <PortalButton
                  small
                  label={r("next")}
                  icon="caret-right"
                  disabled={pos < 0 || pos + 1 >= ordered.length}
                  onClick={() => setPicked(ordered[pos + 1]!.kind)}
                />
              </nav>
              <aside className="review-footnote">
                <p>{t("frozenHint")}</p>
                <p>{t("contactReminder")}</p>
                <span>{t("receivedDate", { date: format.dateTime(exact.assignment.receivedAt) })}</span> ·{" "}
                <Link
                  className={linkClass}
                  to={`/imbc/profiles/${exact.profileId}/agar-cdp`}
                  state={{ from: location.pathname }}
                >
                  AGAR / CDP
                </Link>
              </aside>
            </article>
          </div>
          {submit.isError && <ReviewFailure error={submit.error} retry={() => void workbench.refetch()} />}
          {dirty && (
            <p role="status" className="text-sm text-muted-foreground">
              {t("saveBeforeResult")}
            </p>
          )}
        </>
      )}
      <Panel
        open={allowed && preview && !changed && !closed}
        profile
        icon="eye"
        kind="sme-review-preview"
        title={r("preview")}
        onClose={() => setPreview(false)}
      >
        {previewQuery.isError ? (
          <ReviewFailure error={previewQuery.error} retry={() => void previewQuery.refetch()} />
        ) : previewQuery.data && !previewQuery.isFetching ? (
          <PreviewContent embedded view={previewQuery.data} />
        ) : (
          <p role="status">{t("loading")}</p>
        )}
      </Panel>
      {/* Первичная анкета: панель прототипа с выбором Tier вместо окна подтверждения (решение владельца 30.11.2026). */}
      <InitialApprovalPanel
        open={initialApprove && !small}
        pending={submit.isPending}
        disabled={dirty || !exact?.canSubmitResult || changed || unavailable}
        error={submit.isError ? <ReviewFailure error={submit.error} /> : undefined}
        onCancel={() => setConfirm(null)}
        onSubmit={(tier) => {
          if (!window.matchMedia(SMALL_SCREEN_QUERY).matches) submit.mutate({ tier, approve: true });
        }}
      />
      {/* js/sme-profile-review.js `decision`: «Замечания для производителя» — замечания по разделам и «Отправить
          замечания»; «Одобрить все правки» — подсказка и то же действие в подвале. */}
      <Panel
        open={confirm !== null && !small && !initialApprove}
        kind="sme-review-decision"
        icon={returning ? "chat-text" : "seal-check"}
        title={returning ? r("returnTitle") : r(diff ? "approve" : "publish")}
        dirty={false}
        onClose={() => {
          if (!submit.isPending) setConfirm(null);
        }}
        footer={
          <>
            <PortalButton label={editor("cancel")} data-fa="close-panel" disabled={submit.isPending} />
            <PortalButton
              primary
              type="submit"
              form="sme-review-decision"
              aria-busy={submit.isPending || undefined}
              disabled={submit.isPending || dirty || !exact?.canSubmitResult || changed || unavailable}
              label={submit.isPending ? t("submitting") : returning ? r("send") : r(diff ? "approve" : "publish")}
            />
          </>
        }
      >
        <form
          id="sme-review-decision"
          className="mfr-stack"
          onSubmit={(event) => {
            event.preventDefault();
            if (confirm && !window.matchMedia(SMALL_SCREEN_QUERY).matches) submit.mutate({ approve: !returning });
          }}
        >
          {!returning ? (
            <p className="section-subtitle">{r("approvePrompt")}</p>
          ) : (
            byPrototype(exact?.sections ?? []).map((s) => {
              const notes = s.decision?.fieldRemarks ?? [],
                v = graph[s.kind],
                comment = s.decision?.comment && s.decision.comment !== notes[0]?.text ? s.decision.comment : null;
              return s.decision?.outcome === "rejected" && (notes.length || comment) ? (
                <section key={s.kind} className="mfr-stack" aria-label={sectionName(s.kind)}>
                  <h3 className="section-title">{sectionName(s.kind)}</h3>
                  {comment && (
                    <div className="review-note">
                      <div>
                        <strong>{r("whole")}</strong>
                        <p>{comment}</p>
                      </div>
                    </div>
                  )}
                  {v && notes.length > 0 && (
                    <FieldRemarkSummary notes={notes} targets={reviewFieldTargets(s.kind, "editable" in v.data ? v.data.editable : v.data)} />
                  )}
                </section>
              ) : null;
            })
          )}
          {submit.isError && <ReviewFailure error={submit.error} />}
        </form>
      </Panel>
      <UnsavedDialog
        open={blocker.state === "blocked"}
        stay={() => {
          if (blocker.state === "blocked") blocker.reset();
        }}
        leave={() => {
          if (blocker.state === "blocked") blocker.proceed();
        }}
      />
    </section>
  );
}

