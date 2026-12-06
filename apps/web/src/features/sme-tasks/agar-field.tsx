import { AGAR_PROGRAM_STATUSES, smeAgarDecisionInputSchema, type SmeAgarDecisionInput } from "@imbc/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef, useState } from "react";
import { Link, Navigate, useLocation, useNavigate, useParams } from "react-router";
import { useLocale, useTranslations } from "use-intl";
import { PageTitle } from "@/components/app/page-title";
import { useFormat } from "@/i18n/format";
import { type Me } from "@/lib/session";
import { Button, buttonClass } from "@/portal/ui/button";
import { Badge } from "@/portal/ui/badge";
import { Field, inputClass } from "@/portal/ui/field";
import { Choice } from "@/portal/ui/choice";
import { Property } from "@/portal/ui/property";
import { Icon } from "@/portal/ui/icon";
import { PortalPageTitle } from "@/portal/ui/page-title";
import { SMALL_SCREEN_QUERY, useSmallScreen } from "@/portal/ui/use-small-screen";
import { DocumentViewer } from "@/routes/app/technical-requirements";
import { SurveyReportUpload } from "@/features/site-survey/report-upload";
import { Report } from "@/features/agar-cdp/report";
import { isReviewQueueOrigin } from "@/features/reviews/params";
import { ApiError } from "@/lib/api";
import { WORKFLOW_REFRESH_MS } from "@/lib/live-refresh";
import { toast } from "@/portal/ui/toast-store";
import { useSmeActor, useSmeClient } from "./client";
export function AgarFieldPage() {
  const me = useSmeActor(),
    { profileId, recordId } = useParams(),
    common = useTranslations("common");
  if (me === undefined) return <p role="status">{common("loading")}</p>;
  if (!me || !profileId || !recordId) return <Navigate to="/" replace />;
  return (
    <Case
      key={[me.user.id, me.user.organizationId, profileId, recordId].join("/")}
      me={me}
      profile={profileId}
      id={recordId}
    />
  );
}
/** js/sme-field-review.js `error(key, text)`: одна ошибка за раз — под своим полем, фокус на нём. */
type FieldError = { field: "fr-status" | "fr-report" | "fr-plan"; text: "strRequired" | "agarReportHint" | "pdfInvalid" | "required" };
const tone = {
  under_assessment: "assessment",
  recommendations_issued: "recommended",
  in_implementation: "implementation",
  ceased: "ceased",
};
function Case({ me, profile, id }: { me: Me; profile: string; id: string }) {
  const c = useSmeClient(me),
    cache = useQueryClient(),
    small = useSmallScreen(),
    t = useTranslations("smeAgarField"),
    q = useTranslations("smeTasks"),
    labels = useTranslations("portal.overview.agar"),
    common = useTranslations("common"),
    lang = useLocale(),
    f = useFormat();
  const navigate = useNavigate(),
    origin = (useLocation().state as { from?: unknown } | null)?.from,
    back = isReviewQueueOrigin(origin) ? origin : "/reviews?tab=mine";
  const [status, setStatus] = useState<SmeAgarDecisionInput["status"]>("under_assessment"),
    [plan, setPlan] = useState(""),
    [file, setFile] = useState<string | null>(null),
    [uploading, upload] = useState(false),
    [fileInvalid, fileBlock] = useState(false),
    [draftProof, setDraftProof] = useState<string | null>(null),
    [clearId, clear] = useState(0),
    [pending, setPending] = useState(false),
    [invalid, setInvalid] = useState<FieldError | null>(null),
    [failed, fail] = useState(false),
    [deny, setDeny] = useState(false),
    [openStr, showStr] = useState<string | null>(null);
  const inFlight = useRef(false),
    intent = useRef<{ payload: string; key: string } | null>(null);
  const data = useQuery({
    queryKey: [...c.key, "agar-assessment", profile, id],
    queryFn: async ({ signal }) => {
      const [d, v] = await Promise.all([c.detail("agar_assessment", id, signal), c.agarField(profile, id, signal)]);
      const task = d.task;
      if (
        task.profileId !== profile ||
        v.profileId !== profile ||
        v.recordId !== id ||
        task.owner?.id !== me.user.id ||
        task.productId !== v.product.id
      )
        throw Error("Assessment changed");
      return { task, view: v };
    },
    enabled: !deny,
    refetchInterval: WORKFLOW_REFRESH_MS,
    retry: false,
    gcTime: 0,
  });
  const v = !data.isError && !deny ? data.data?.view : null,
    task = v ? data.data?.task : null,
    title = t("title"),
    closed = !!task?.closedAt,
    edit = !small && !closed;
  const stamp =
    task && v ? JSON.stringify([task.revision, v.expectedUpdatedAt, v.product.productLineId, v.str?.documentId]) : null;
  const stale = draftProof !== null && draftProof !== stamp;
  function markDraft() {
    if (!draftProof) setDraftProof(stamp);
  }
  function startNew() {
    setPlan("");
    setFile(null);
    setStatus("under_assessment");
    setDraftProof(null);
    clear((x) => x + 1);
    intent.current = null;
    setInvalid(null);
    fail(false);
  }

  const lost = useCallback((e: unknown) => {
    if (e instanceof ApiError && ([401, 403, 404].includes(e.status) || e.code === "catalog_context_changed")) {
      showStr(null);
      setDeny(true);
    }
  }, []);
  const refresh = data.refetch;
  const onViewerLoss = useCallback(() => {
    showStr(null);
    void refresh();
  }, [refresh]);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (
      inFlight.current ||
      !task ||
      !v ||
      !edit ||
      stale ||
      window.matchMedia(SMALL_SCREEN_QUERY).matches ||
      uploading
    )
      return;
    // js/sme-field-review.js `submit`: STR, файл при «Выставлены рекомендации», затем план.
    const first: FieldError | null = !v.str
      ? { field: "fr-status", text: "strRequired" }
      : status === "recommendations_issued" && !file
        ? { field: "fr-report", text: "agarReportHint" }
        : fileInvalid
          ? { field: "fr-report", text: "pdfInvalid" }
          : !plan.trim()
            ? { field: "fr-plan", text: "required" }
            : null;
    fail(false);
    setInvalid(first);
    if (first || !v.str) {
      if (first) document.getElementById(first.field)?.focus();
      return;
    }
    const body = smeAgarDecisionInputSchema.safeParse({
      expectedRevision: task.revision,
      expectedUpdatedAt: v.expectedUpdatedAt,
      productLineId: v.product.productLineId,
      documentId: v.str.documentId,
      status,
      plan,
      reportFileId: file,
    });
    if (!body.success) {
      fail(true);
      return;
    }
    const payload = JSON.stringify(body.data);
    if (intent.current?.payload !== payload) intent.current = { payload, key: crypto.randomUUID() };
    inFlight.current = true;
    setPending(true);
    try {
      await c.assess(profile, id, body.data, intent.current.key);
      await cache.invalidateQueries({ queryKey: c.key });
      // Прототип: после сохранения — к задачам с тостом «Оценка AGAR сохранена».
      if (c.current()) {
        navigate(back);
        toast(t("savedAgar"));
      }
    } catch (e) {
      lost(e);
      fail(true);
      await data.refetch();
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }
  const name = v && (lang === "en" ? (v.product.nameEn ?? v.product.nameRu) : (v.product.nameRu ?? v.product.nameEn));
  const subject = v && task && (
    <section className="imbc-card field-review-card">
      <header className="field-review-card-head">
        <Icon name="package" />
        <h2 className="section-title">{t("assessmentObject")}</h2>
      </header>
      <div className="field-review-properties">
        <Property label={t("product")}>{name ?? "—"}</Property>
        <Property label={t("site")}>{v.product.site ?? "—"}</Property>
        <Property label={t("tnved")}>{v.product.tnVed ?? "—"}</Property>
        <Property label={t("kpved")}>{v.product.kpved.join(", ") || "—"}</Property>
        <Property label={t("requestDate")}>{f.dateNumeric(task.createdAt)}</Property>
      </div>
      <div className="field-review-str">
        <Badge label={t(v.str ? "strYes" : "strNo")} tone={v.str ? "success" : "warning"} />
        {v.str ? (
          <Button small icon="eye" label={t("strView")} onClick={() => showStr(v.str!.documentId)} />
        ) : (
          <p>{t("strRequired")}</p>
        )}
      </div>
    </section>
  );
  const err = (field: FieldError["field"]) =>
    invalid?.field === field ? (
      <p className="field-review-error" role="alert">
        {t(invalid.text)}
      </p>
    ) : null;
  const edited = (field: FieldError["field"]) => {
    if (invalid?.field === field) setInvalid(null);
  };
  const decisionHeader = (
    <header className="field-review-card-head">
      <Icon name="clipboard-text" />
      <h2 className="section-title">{t("decision")}</h2>
    </header>
  );
  return (
    <section className="field-review" data-screen="SME-AGAR-ASSESSMENT">
      <PageTitle title={title} />
      <div className="field-review-nav">
        <Link className={buttonClass({ small: true })} to={back}>
          <Icon name="arrow-left" />
          {t("back")}
        </Link>
        <nav aria-label={t("tasks")}>
          <span>{t("tasks")}</span>
          <Icon name="caret-right" />
          <span aria-current="page">{title}</span>
        </nav>
      </div>
      <PortalPageTitle
        title={title}
        subtitle={task ? [task.company, task.bin ? q("bin") + " " + task.bin : null].filter(Boolean).join(", ") : ""}
      />
      {!v || !task ? (
        <p role={deny || data.isError ? "alert" : "status"}>{deny || data.isError ? t("error") : common("loading")}</p>
      ) : edit ? (
        <form noValidate className="field-review-form" id="field-review-form" onSubmit={(e) => void submit(e)}>
          {subject}
          <section className="imbc-card field-review-card">
            {decisionHeader}
            <fieldset className="field-review-card-body" disabled={pending || stale}>
              <div className="field-review-pair">
                <Field label={t("status") + " *"} id="fr-status">
                  <Choice
                    id="fr-status"
                    fieldPopover
                    value={status}
                    ariaLabel={t("status")}
                    options={AGAR_PROGRAM_STATUSES.map((k) => ({ value: k, label: labels(`status.${k}`) }))}
                    markers={Object.fromEntries(Object.entries(tone).map(([k, v]) => [k, "agar-dot agar-tone-" + v]))}
                    onChange={(k) => {
                      markDraft();
                      if (AGAR_PROGRAM_STATUSES.some((s) => s === k)) setStatus(k as typeof status);
                      edited("fr-status");
                    }}
                  />
                  {err("fr-status")}
                </Field>
                <Field
                  id="fr-report"
                  label={t("agarReport") + (status === "recommendations_issued" ? " *" : "")}
                  hint={t("agarReportHint")}
                >
                  <SurveyReportUpload
                    pdfOnly
                    key={clearId}
                    domain="agar"
                    profileId={profile}
                    actorId={me.user.id}
                    context={c.authority.identity}
                    value={file}
                    retained={null}
                    required={status === "recommendations_issued"}
                    allowRemove
                    disabled={pending}
                    onChange={(next) => {
                      setFile(next);
                      edited("fr-report");
                    }}
                    onWorking={(active) => {
                      if (active) markDraft();
                      upload(active);
                    }}
                    onBlocked={fileBlock}
                    authorityLost={lost}
                  />
                  {err("fr-report")}
                </Field>
              </div>
              <Field id="fr-plan" label={t("plan") + " *"}>
                <textarea
                  id="fr-plan"
                  className={inputClass + " sme-textarea"}
                  maxLength={10000}
                  placeholder={t("planHint")}
                  value={plan}
                  aria-invalid={invalid?.field === "fr-plan" || undefined}
                  onChange={(e) => {
                    markDraft();
                    setPlan(e.currentTarget.value);
                    edited("fr-plan");
                  }}
                />
                {err("fr-plan")}
              </Field>
            </fieldset>
          </section>
          {stale && (
            <div role="alert">
              <p>{t("changed")}</p>
              <Button type="button" label={t("startNew")} onClick={startNew} />
            </div>
          )}
          <footer>
            <Link className={buttonClass({})} to={back}>
              {t("cancel")}
            </Link>
            <Button
              primary
              type="submit"
              icon="check"
              label={pending ? t("saving") : t("saveAgar")}
              disabled={pending || uploading || stale || !v.str || !v.product.current}
            />
          </footer>
          {failed && (
            <p className="field-review-error" role="alert">
              {t("failed")}
            </p>
          )}
        </form>
      ) : (
        <>
          {subject}
          <section className="imbc-card field-review-card">
            {decisionHeader}
            <div className="field-review-properties">
              {v.decision ? (
                <>
                  <Property label={t("status")}>{labels(`status.${v.decision.status}`)}</Property>
                  <Property label={t("plan")}>{v.decision.plan}</Property>
                  {v.decision.report && (
                    <Report
                      file={v.decision.report}
                      authority={{
                        checkpoint: () => c.checkpoint(),
                        epoch: () => c.authority.proof,
                        current: () => c.current(),
                        lost,
                      }}
                    />
                  )}
                </>
              ) : (
                <Property label={t("status")}>{closed ? t("historical") : t("readonly")}</Property>
              )}
              <Badge label={t("readonly")} />
            </div>
          </section>
        </>
      )}
      {v?.str && openStr === v.str.documentId && (
        <DocumentViewer
          key={openStr}
          product={{ id: v.str.productId, label: v.str.label }}
          document={{ id: openStr, kind: "str" }}
          reader="staff"
          scope={{ expectedAccountId: me.user.id, expectedOrganizationId: me.user.organizationId }}
          close={() => showStr(null)}
          onAuthorityLoss={onViewerLoss}
        />
      )}
    </section>
  );
}
