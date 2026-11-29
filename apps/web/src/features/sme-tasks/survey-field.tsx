import { smeSurveyFieldInputSchema, type SmeSurveyFieldInput, type SurveySiteOption } from "@imbc/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Link, Navigate, useLocation, useParams } from "react-router";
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
import { Choice } from "@/portal/ui/choice";
import { useSmallScreen, SMALL_SCREEN_QUERY } from "@/portal/ui/use-small-screen";
import { useSmeActor, useSmeClient } from "./client";
import { isReviewQueueOrigin } from "@/features/reviews/params";
import { SurveyReportUpload } from "@/features/site-survey/report-upload";
import { SurveyRecord } from "@/features/site-survey/record";
import { WORKFLOW_REFRESH_MS } from "@/lib/live-refresh";
const siteName = (s: SurveySiteOption) => [s.address, s.city].filter(Boolean).join(", ");
export function SurveyFieldPage() {
  const me = useSmeActor(),
    { profileId, requestId } = useParams(),
    t = useTranslations("common");
  if (me === undefined) return <p role="status">{t("loading")}</p>;
  if (!me || !profileId || !requestId) return <Navigate to="/" replace />;
  return (
    <Case
      key={[me.user.id, me.user.organizationId, profileId, requestId].join("/")}
      me={me}
      profileId={profileId}
      requestId={requestId}
    />
  );
}
function Case({ me, profileId, requestId }: { me: Me; profileId: string; requestId: string }) {
  const c = useSmeClient(me),
    cache = useQueryClient(),
    t = useTranslations("smeField"),
    q = useTranslations("smeTasks"),
    common = useTranslations("common"),
    f = useFormat(),
    small = useSmallScreen();
  const loc = useLocation(),
    origin = (loc.state as { from?: unknown } | null)?.from,
    back = isReviewQueueOrigin(origin) ? origin : "/reviews?tab=mine";
  const [chosen, setChosen] = useState(""),
    [date, setDate] = useState(""),
    [result, setResult] = useState<"yes" | "no" | null>(null),
    [limited, limit] = useState(false),
    [expires, setExpiry] = useState(""),
    [note, setNote] = useState(""),
    [file, setFile] = useState<string | null>(null),
    [uploading, upload] = useState(false),
    [bad, block] = useState(false),
    [saving, save] = useState(false),
    [failure, fail] = useState<"invalid" | "error" | "signedRequired" | "visitFuture" | null>(null),
    [denied, deny] = useState(false);
  const intent = useRef<{ key: string; payload: string } | null>(null),
    inFlight = useRef(false);
  const detail = useQuery({
    queryKey: [...c.key, "field", profileId, requestId],
    queryFn: async ({ signal }) => {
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
      return { task: task.task, view, today: almatyIsoDate(Date.now()) };
    },
    retry: false,
    gcTime: 0,
    refetchInterval: WORKFLOW_REFRESH_MS,
    enabled: !denied,
  });
  const value = detail.isError || denied ? null : detail.data,
    task = value?.task,
    v = value?.view,
    site = v?.requestedSite ?? v?.sites.find((s) => s.siteId === chosen),
    completed = !!task?.closedAt;
  const title = t("title"),
    subtitle = task ? [task.company, task.bin ? q("bin") + " " + task.bin : null].filter(Boolean).join(", ") : "";
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (
      inFlight.current ||
      !task ||
      !v ||
      small ||
      window.matchMedia(SMALL_SCREEN_QUERY).matches ||
      completed ||
      uploading
    )
      return;
    if (result === "yes" && !file) {
      fail("signedRequired");
      return;
    }
    if (value && date > value.today) {
      fail("visitFuture");
      return;
    }
    if (!site || bad) {
      fail("invalid");
      return;
    }
    const parsed = smeSurveyFieldInputSchema.safeParse({
      site: { siteId: site.siteId, revisionId: site.revisionId },
      expectedRevision: task.revision,
      visitStartedOn: date,
      visitEndedOn: null,
      result,
      expiresOn: limited ? expires || null : null,
      comment: note.trim() || null,
      reportFileId: file,
    });
    if (!parsed.success || (limited && !expires)) {
      fail("invalid");
      return;
    }
    const body: SmeSurveyFieldInput = parsed.data,
      payload = JSON.stringify(body);
    if (intent.current?.payload !== payload) intent.current = { key: crypto.randomUUID(), payload };
    inFlight.current = true;
    save(true);
    fail(null);
    try {
      await c.saveField(profileId, requestId, body, intent.current.key);
      await cache.invalidateQueries({ queryKey: c.key });
    } catch {
      fail("error");
      await detail.refetch();
    } finally {
      inFlight.current = false;
      save(false);
    }
  }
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
      {!v || !task ? (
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
                    {v.requestedSite ? siteName(v.requestedSite) || t("unknown") : t("unknown")}
                  </Property>
                  <Badge label={t("readonly")} />
                </div>
              )}
              {v.result && (
                <div className="field-review-card-body">
                  {v.resultSite ? <p>{siteName(v.resultSite) || t("unknown")}</p> : null}
                  <SurveyRecord record={v.result} />
                </div>
              )}
            </section>
          ) : (
            <form noValidate className="field-review-form" id="field-review-form" onSubmit={(e) => void submit(e)}>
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
              <section className="imbc-card field-review-card">
                <header className="field-review-card-head">
                  <Icon name="clipboard-text" />
                  <h2 className="section-title">{t("heading")}</h2>
                </header>
                <fieldset disabled={saving} className="field-review-card-body">
                  {!v.requestedSite &&
                    (v.sites.length ? (
                      <Choice
                        id="inspection-site"
                        ariaLabel={t("site")}
                        placeholder={t("choose")}
                        value={chosen}
                        options={v.sites.map((s) => ({ value: s.siteId, label: siteName(s) || t("unknown") }))}
                        onChange={setChosen}
                      />
                    ) : (
                      <p>{t("noSites")}</p>
                    ))}
                  <Field label={t("visit") + " *"} id="fr-visit">
                    <input
                      className={inputClass}
                      id="fr-visit"
                      aria-label={t("visit")}
                      type="date"
                      max={value?.today}
                      required
                      value={date}
                      onChange={(e) => setDate(e.currentTarget.value)}
                    />
                  </Field>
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
                        }}
                      />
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
                        <input
                          className="form-input"
                          aria-label={t("until")}
                          type="date"
                          min={date}
                          required
                          value={expires}
                          onChange={(e) => setExpiry(e.currentTarget.value)}
                        />
                      )}
                    </fieldset>
                  </div>
                  <div className="field-review-pair">
                    <Field id="fr-report" label={t("report") + (result === "yes" ? " *" : "")} hint={t("reportHint")}>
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
                        onChange={setFile}
                        onBlocked={block}
                        onWorking={upload}
                        authorityLost={() => deny(true)}
                      />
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
                <Button type="submit" icon="check" primary disabled={saving || uploading} label={t("save")} />
              </footer>
            </form>
          )}
          {failure && <p role="alert">{t(failure)}</p>}
          <Link className="sme-link" to={"/imbc/profiles/" + profileId + "/site-surveys"} state={{ from: back }}>
            {t("surveys")}
          </Link>
        </>
      )}
    </section>
  );
}
