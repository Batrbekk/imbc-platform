import { smeSurveyFieldInputSchema, smePlannedSurveyInputSchema, type SurveySiteOption } from "@imbc/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Link, Navigate, useLocation, useNavigate, useParams } from "react-router";
import { useTranslations } from "use-intl";
import type { Me } from "@/lib/session";
import { almatyIsoDate, useFormat } from "@/i18n/format";
import { PageTitle } from "@/components/app/page-title";
import { PortalPageTitle } from "@/portal/ui/page-title";
import { Button, buttonClass } from "@/portal/ui/button";
import { Icon } from "@/portal/ui/icon";
import { Badge } from "@/portal/ui/badge";
import { Property } from "@/portal/ui/property";
import { Field, inputClass } from "@/portal/ui/field";
import { NumberInput } from "@/portal/ui/form-grid";
import { Choice } from "@/portal/ui/choice";
import { useSmallScreen, SMALL_SCREEN_QUERY } from "@/portal/ui/use-small-screen";
import { toast } from "@/portal/ui/toast-store";
import { useSmeActor, useSmeClient } from "./client";
import { isReviewQueueOrigin } from "@/features/reviews/params";
import { SurveyReportUpload } from "@/features/site-survey/report-upload";
import { SurveyRecord } from "@/features/site-survey/record";
import { WORKFLOW_REFRESH_MS } from "@/lib/live-refresh";
const siteName = (s: SurveySiteOption) => [s.address, s.city].filter(Boolean).join(", ");
/** js/sme-field-review.js `error(key, text)`: одна ошибка за раз — под своим полем, фокус на нём. */
type FieldKey = "inspection-site" | "fr-visit" | "fr-assessment" | "fr-result" | "fr-expires" | "fr-report";
type FieldError = { field: FieldKey; text: "select" | "required" | "visitFuture" | "expiryError" | "signedRequired" | "pdfInvalid" | "assessmentInvalid" };
export function SurveyFieldPage() {
  const me = useSmeActor(),
    { profileId, requestId } = useParams(),
    t = useTranslations("common");
  if (me === undefined) return <p role="status">{t("loading")}</p>;
  if (!me || !profileId) return <Navigate to="/" replace />;
  return (
    <Case
      key={[me.user.id, me.user.organizationId, profileId, requestId].join("/")}
      me={me}
      profileId={profileId}
      requestId={requestId}
    />
  );
}
function Case({ me, profileId, requestId }: { me: Me; profileId: string; requestId?: string }) {
  const c = useSmeClient(me),
    cache = useQueryClient(),
    t = useTranslations("smeField"),
    q = useTranslations("smeTasks"),
    common = useTranslations("common"),
    f = useFormat(),
    small = useSmallScreen();
  const navigate = useNavigate(),
    planned = !requestId,
    returnToHistory = "/companies/" + profileId + "?tab=history";
  const loc = useLocation(),
    origin = (loc.state as { from?: unknown } | null)?.from,
    // js/sme-field-review.js `fr-back`: «К задачам» и «Отмена» ведут к задачам и для планового обследования.
    back = isReviewQueueOrigin(origin) ? origin : "/reviews?tab=mine";
  const [chosen, setChosen] = useState(""),
    [date, setDate] = useState(""),
    [result, setResult] = useState<"yes" | "no" | null>(null),
    [limited, limit] = useState(false),
    [expires, setExpiry] = useState(""),
    [note, setNote] = useState(""),
    [score, setScore] = useState(""),
    [file, setFile] = useState<string | null>(null),
    [uploading, upload] = useState(false),
    [bad, block] = useState(false),
    [saving, save] = useState(false),
    [invalid, setInvalid] = useState<FieldError | null>(null),
    [failed, fail] = useState(false),
    [denied, deny] = useState(false);
  const intent = useRef<{ key: string; payload: string } | null>(null),
    inFlight = useRef(false);
  const detail = useQuery({
    queryKey: [...c.key, "field", profileId, requestId],
    queryFn: async ({ signal }) => {
      const today = almatyIsoDate(Date.now());
      if (!requestId) {
        const profile = await c.planned(profileId, signal);
        if (profile.profileId !== profileId) throw Error("Profile changed");
        return {
          task: null,
          company: profile.companyName,
          bin: profile.bin,
          view: { sites: profile.sites, requestedSite: null, resultSite: null, result: null },
          today,
        };
      }
      const [task, view] = await Promise.all([
        c.detail("site_inspection", requestId, signal),
        c.field(profileId, requestId, signal),
      ]);
      if (
        task.task.profileId !== profileId ||
        view.profileId !== profileId ||
        view.requestId !== requestId ||
        task.task.owner?.id !== me.user.id
      )
        throw Error("Task changed");
      return { task: task.task, company: task.task.company, bin: task.task.bin, view, today };
    },
    retry: false,
    gcTime: 0,
    refetchInterval: WORKFLOW_REFRESH_MS,
    enabled: !denied,
  });
  const value = detail.isError || denied ? null : detail.data,
    task = value?.task,
    v = value?.view,
    // Прототип: выбор площадки — только когда их несколько; единственная выбирается сама.
    site =
      v?.requestedSite ??
      v?.sites.find((s) => s.siteId + "/" + s.revisionId === chosen) ??
      (v?.sites.length === 1 ? v.sites[0] : undefined),
    completed = !!task?.closedAt;
  const title = t("title"),
    subtitle = value ? [value.company, value.bin ? q("bin") + " " + value.bin : null].filter(Boolean).join(", ") : "";
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (
      inFlight.current ||
      (!planned && !task) ||
      !v ||
      small ||
      window.matchMedia(SMALL_SCREEN_QUERY).matches ||
      completed ||
      uploading
    )
      return;
    const scoreText = score.trim().replace(",", ".");
    // js/sme-field-review.js `submit`: порядок проверок прототипа, первая ошибка — под своим полем.
    const first: FieldError | null = !site
      ? { field: "inspection-site", text: "select" }
      : !date
        ? { field: "fr-visit", text: "required" }
        : value && date > value.today
          ? { field: "fr-visit", text: "visitFuture" }
          : !result
            ? { field: "fr-result", text: "select" }
            : limited && !expires
              ? { field: "fr-expires", text: "required" }
              : limited && expires < date
                ? { field: "fr-expires", text: "expiryError" }
                : result === "yes" && !file
                  ? { field: "fr-report", text: "signedRequired" }
                  : bad
                    ? { field: "fr-report", text: "pdfInvalid" }
                    : // «Оценка IMBC, %» (B12 от 03.12.2026): необязательна; целое или с одной десятой, запятая или точка.
                      scoreText && (!/^\d{1,3}(\.\d)?$/.test(scoreText) || Number(scoreText) > 100)
                      ? { field: "fr-assessment", text: "assessmentInvalid" }
                      : null;
    fail(false);
    setInvalid(first);
    if (first || !site) {
      if (first) document.getElementById(first.field)?.focus();
      return;
    }
    const fields = {
      site: { siteId: site.siteId, revisionId: site.revisionId },
      visitStartedOn: date,
      visitEndedOn: null,
      result,
      expiresOn: limited ? expires || null : null,
      comment: note.trim() || null,
      reportFileId: file,
      ...(scoreText ? { assessmentPercent: Number(scoreText) } : {}),
    };
    const parsed = smePlannedSurveyInputSchema.safeParse(fields);
    if (!parsed.success) {
      fail(true);
      return;
    }
    const body = parsed.data,
      payload = JSON.stringify([task?.revision ?? null, body]);
    if (intent.current?.payload !== payload) intent.current = { key: crypto.randomUUID(), payload };
    inFlight.current = true;
    save(true);
    try {
      if (requestId && task)
        await c.saveField(
          profileId,
          requestId,
          smeSurveyFieldInputSchema.parse({ ...body, expectedRevision: task.revision }),
          intent.current.key,
        );
      else await c.recordPlanned(profileId, body, intent.current.key);
      await cache.invalidateQueries({ queryKey: c.key });
      // Прототип: по задаче — к задачам, плановое — в историю компании; тост «Обследование сохранено».
      if (c.current()) {
        navigate(planned ? returnToHistory : back);
        toast(t("saved"));
      }
    } catch {
      fail(true);
      await detail.refetch();
    } finally {
      inFlight.current = false;
      save(false);
    }
  }
  const err = (field: FieldKey) =>
    invalid?.field === field ? (
      <p className="field-review-error" role="alert">
        {t(invalid.text)}
      </p>
    ) : null;
  const invalidOn = (field: FieldKey) => (invalid?.field === field ? true : undefined);
  const edited = (field: FieldKey) => {
    if (invalid?.field === field) setInvalid(null);
  };
  const backLink = (
    <Link className={buttonClass({ small: true })} to={back}>
      <Icon name="arrow-left" />
      {t("back")}
    </Link>
  );
  return (
    <section className="field-review" data-screen="SME-SITE-INSPECTION">
      <PageTitle title={title} />
      <div className="field-review-nav">
        {backLink}
        <nav aria-label={q("queue")}>
          <span>{q("queue")}</span>
          <Icon name="caret-right" />
          <span aria-current="page">{title}</span>
        </nav>
      </div>
      <PortalPageTitle title={title} subtitle={subtitle} />
      {!v || (!planned && !task) ? (
        <p role={detail.isError || denied ? "alert" : "status"}>
          {detail.isError || denied ? t("error") : common("loading")}
        </p>
      ) : (
        <>
          {small || completed ? (
            <section className="imbc-card field-review-card">
              <header className="field-review-card-head">
                <Icon name="clipboard-text" />
                <h2 className="section-title">{t("heading")}</h2>
              </header>
              {!v.result && (
                <div className="field-review-properties">
                  <Property label={t("site")}>
                    {v.requestedSite
                      ? siteName(v.requestedSite) || t("unknown")
                      : planned
                        ? v.sites.map(siteName).filter(Boolean).join("; ") || t("noSites")
                        : t("unknown")}
                  </Property>
                  <Badge label={t("readonly")} />
                </div>
              )}
              {v.result && (
                <div className="field-review-card-body">
                  {v.resultSite ? <p>{siteName(v.resultSite) || t("unknown")}</p> : null}
                  <SurveyRecord record={v.result} />
                  {v.assessmentPercent != null && (
                    <Property label={t("assessment")}>
                      <span className="tabular-nums" data-survey-assessment="">
                        {t("assessmentValue", { value: f.decimal(String(v.assessmentPercent)) })}
                      </span>
                    </Property>
                  )}
                </div>
              )}
            </section>
          ) : (
            <form noValidate className="field-review-form" id="field-review-form" onSubmit={(e) => void submit(e)}>
              {task && (
                <aside className="field-review-request">
                  <Icon name="calendar-blank" />
                  <span>
                    {t("requested")} <strong className="tabular-nums">{f.dateNumeric(task.createdAt)}</strong>
                  </span>
                  <span>
                    {t("site")}{" "}
                    <strong>{v.requestedSite ? siteName(v.requestedSite) || t("unknown") : t("unknown")}</strong>
                  </span>
                </aside>
              )}
              <section className="imbc-card field-review-card">
                <header className="field-review-card-head">
                  <Icon name="clipboard-text" />
                  <h2 className="section-title">{t("heading")}</h2>
                </header>
                <fieldset disabled={saving} className="field-review-card-body">
                  {!v.requestedSite &&
                    (v.sites.length > 1 ? (
                      <Field id="inspection-site" label={t("site") + " *"}>
                        <Choice
                          id="inspection-site"
                          ariaLabel={t("site")}
                          placeholder={t("choose")}
                          value={chosen}
                          options={v.sites.map((s) => ({
                            value: s.siteId + "/" + s.revisionId,
                            label: siteName(s) || t("unknown"),
                          }))}
                          onChange={(next) => {
                            setChosen(next);
                            edited("inspection-site");
                          }}
                          fieldPopover
                        />
                        {err("inspection-site")}
                      </Field>
                    ) : v.sites.length ? null : (
                      <p>{t("noSites")}</p>
                    ))}
                  <div className="field-review-pair">
                    <Field label={t("visit") + " *"} id="fr-visit">
                      <input
                        className={inputClass}
                        id="fr-visit"
                        aria-label={t("visit")}
                        type="date"
                        max={value?.today}
                        required
                        aria-invalid={invalidOn("fr-visit")}
                        value={date}
                        onChange={(e) => {
                          setDate(e.currentTarget.value);
                          edited("fr-visit");
                        }}
                      />
                      {err("fr-visit")}
                    </Field>
                    <Field label={t("assessment")} id="fr-assessment" hint={t("assessmentHint")}>
                      <NumberInput
                        id="fr-assessment"
                        type="text"
                        inputMode="decimal"
                        suffix="%"
                        aria-label={t("assessment")}
                        aria-invalid={invalidOn("fr-assessment")}
                        maxLength={5}
                        placeholder="0–100"
                        value={score}
                        onChange={(e) => {
                          setScore(e.currentTarget.value);
                          edited("fr-assessment");
                        }}
                      />
                      {err("fr-assessment")}
                    </Field>
                  </div>
                  <div className="field-review-pair">
                    <Field id="fr-result" label={t("outcome") + " *"}>
                      <Choice
                        id="fr-result"
                        fieldPopover
                        ariaLabel={t("outcome")}
                        placeholder={t("chooseOutcome")}
                        value={result ?? ""}
                        options={[
                          { value: "yes", label: t("positive") },
                          { value: "no", label: t("negative") },
                        ]}
                        onChange={(v) => {
                          if (v === "yes" || v === "no") setResult(v);
                          edited("fr-result");
                        }}
                      />
                      {err("fr-result")}
                    </Field>
                    <fieldset className="field-review-validity">
                      <legend>{t("validity")} *</legend>
                      <div className="sme-radios">
                        {[false, true].map((x) => (
                          <label key={String(x)}>
                            <input type="radio" name="validity" checked={limited === x} onChange={() => limit(x)} />
                            {t(x ? "until" : "indefinite")}
                          </label>
                        ))}
                      </div>
                      <p className="field-review-hint">{t("validityHint")}</p>
                      {limited && (
                        <div data-fr-expiry="">
                          <Field id="fr-expires" label={t("expires") + " *"}>
                            <input
                              className={inputClass}
                              id="fr-expires"
                              type="date"
                              min={date}
                              required
                              aria-invalid={invalidOn("fr-expires")}
                              value={expires}
                              onChange={(e) => {
                                setExpiry(e.currentTarget.value);
                                edited("fr-expires");
                              }}
                            />
                            {err("fr-expires")}
                          </Field>
                        </div>
                      )}
                    </fieldset>
                  </div>
                  <div className="field-review-pair">
                    <Field id="fr-report" label={t("report") + (result !== "no" ? " *" : "")} hint={t("reportHint")}>
                      <SurveyReportUpload
                        context={c.authority.identity}
                        pdfOnly
                        profileId={profileId}
                        actorId={me.user.id}
                        value={file}
                        retained={null}
                        required={result === "yes"}
                        allowRemove
                        disabled={saving}
                        onChange={(next) => {
                          setFile(next);
                          edited("fr-report");
                        }}
                        onBlocked={block}
                        onWorking={upload}
                        authorityLost={() => deny(true)}
                      />
                      {err("fr-report")}
                    </Field>
                    <Field label={t("comment")} id="fr-comment">
                      <textarea
                        id="fr-comment"
                        className={inputClass + " sme-textarea"}
                        placeholder={t("commentHint")}
                        value={note}
                        maxLength={10000}
                        onChange={(e) => setNote(e.currentTarget.value)}
                      />
                    </Field>
                  </div>
                </fieldset>
              </section>
              <aside className="field-review-callout">
                <Icon name="info" />
                <div>
                  <strong>{t("basis")}</strong>
                  <p>{t("basisHint")}</p>
                </div>
              </aside>
              <footer>
                <Link to={back} className={buttonClass({})}>
                  {q("cancel")}
                </Link>
                <Button
                  type="submit"
                  icon="check"
                  primary
                  disabled={saving || uploading || (!v.requestedSite && !v.sites.length)}
                  label={saving ? t("saving") : t("save")}
                />
              </footer>
              {failed && (
                <p className="field-review-error" role="alert">
                  {t("failed")}
                </p>
              )}
            </form>
          )}
        </>
      )}
    </section>
  );
}
