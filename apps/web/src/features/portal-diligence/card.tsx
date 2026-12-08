import type { PortalDiligenceRequest, PortalDiligenceView, PortalInquiryAttachment } from "@imbc/contracts";
import { useState } from "react";
import { Link } from "react-router";
import { useTranslations } from "use-intl";
import { Uploads } from "@/features/portal-inquiries/files";
import { ApiError } from "@/lib/api";
import { useLiveRefresh, useRefreshOrigin, REQUEST_REFRESH_MS } from "@/lib/live-refresh";
import type { Me } from "@/lib/session";
import { Badge } from "@/portal/ui/badge";
import { Button } from "@/portal/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Field, inputClass, linkClass } from "@/portal/ui/field";
import { fieldInvalidProps, useFocusFirstInvalid } from "@/portal/ui/field-a11y";
import { Icon } from "@/portal/ui/icon";
import { CompanyLogo } from "@/portal/ui/logo";
import { Panel } from "@/portal/ui/panel";
import { usePortalFormat } from "@/portal/ui/use-portal-format";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { fullReader, identity, useActor, useClient, useView, type Client } from "./client";
import { ReportPanel, Risk } from "./report";
import { PublishPanel } from "./publish";
import { useWrite } from "./write";

export function DiligenceCard(props: { profileId: string; companyName: string; bin?: string | null }) {
  const me = useActor();
  return me ? <Card key={identity(me) + props.profileId} me={me} {...props} /> : null;
}
export function Feedback({ retry }: { retry?: () => void }) {
  const t = useTranslations("portalDiligence");
  return (
    <p role={retry ? "alert" : "status"} className="adata-note">
      {t(retry ? "unavailable" : "loading")} {retry ? <Button small label={t("retry")} onClick={retry} /> : null}
    </p>
  );
}
export function ThreadLink({ threadId, operator = false }: { threadId: string; operator?: boolean }) {
  const t = useTranslations("portalDiligence");
  return (
    <Link
      className={`${linkClass} portal-thread-link`}
      to={(operator ? "/operator/requests" : "/imbc/requests") + "?inquiry=" + encodeURIComponent(threadId)}
    >
      {t("thread")}
    </Link>
  );
}
function RequestPanel({
  client,
  profile,
  name,
  bin,
  update,
  close,
  saved,
}: {
  client: Client;
  profile: string;
  name: string;
  bin?: string | null;
  update: boolean;
  close: () => void;
  saved: (r: PortalDiligenceRequest) => void;
}) {
  const t = useTranslations("portalDiligence"),
    inquiries = useTranslations("portalInquiries");
  const originalSubject = t(update ? "review.updateSubject" : "review.checkSubject"),
    originalBody = bin
      ? t(update ? "review.updateMessage" : "review.checkMessage", { company: name, bin })
      : t("defaultBody", { company: name });
  const [subject, setSubject] = useState(originalSubject),
    [body, setBody] = useState(originalBody),
    [files, setFiles] = useState<PortalInquiryAttachment[]>([]),
    [uploading, setUploading] = useState(false),
    [errors, setErrors] = useState({ subject: "", message: "" });
  const write = useWrite((data: unknown, key) => client.create(profile, data, key), saved);
  const locked = write.saving || write.locked;
  // A-15, SYS-06: тема и сообщение обязательны — `*` у подписи, точная причина под полем (при уходе с поля и при
  // отправке), фокус — на первое ошибочное поле; введённое в другом поле остаётся.
  const [formRef, focusInvalid] = useFocusFirstInvalid<HTMLFormElement>();
  const subjectError = (text: string) => (text.trim() ? "" : inquiries("errorSubject"));
  const messageError = (text: string) => (text.trim() ? "" : inquiries("errorBody"));
  return (
    <Panel
      open
      profile
      title={t("toImbc")}
      kind="diligence-request"
      icon="chat-circle-text"
      onClose={close}
      dirty={subject !== originalSubject || body !== originalBody || !!files.length}
      footer={
        <>
          <Button label={t("cancel")} data-fa="close-panel" />
          <button
            id="final-request-submit"
            className="profile-primary"
            type="submit"
            form="final-request-form"
            disabled={write.saving || uploading}
          >
            {t("send")}
          </button>
        </>
      }
    >
      <form
        ref={formRef}
        id="final-request-form"
        data-request-kind="imbc"
        className="space-y-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (uploading) return;
          const next = { subject: subjectError(subject), message: messageError(body) };
          setErrors(next);
          if (next.subject || next.message) {
            focusInvalid();
            return;
          }
          void write.submit({
              subject: subject.trim(),
              body: body.trim(),
              ...(files.length ? { attachmentIds: files.map((f) => f.id) } : {}),
            });
        }}
      >
        <Field label={t("subject")} id="final-request-subject" required error={errors.subject}>
          <input
            className={inputClass}
            id="final-request-subject"
            maxLength={120}
            required
            value={subject}
            disabled={locked}
            {...fieldInvalidProps("final-request-subject", errors.subject)}
            onChange={(e) => {
              setSubject(e.target.value);
              if (errors.subject && e.target.value.trim()) setErrors((old) => ({ ...old, subject: "" }));
            }}
            onBlur={(e) => setErrors((old) => ({ ...old, subject: subjectError(e.target.value) }))}
          />
        </Field>
        <Field label={t("message")} id="final-request-message" required error={errors.message}>
          <textarea
            id="final-request-message"
            className="profile-textarea"
            rows={4}
            maxLength={5000}
            required
            value={body}
            disabled={locked}
            {...fieldInvalidProps("final-request-message", errors.message)}
            onChange={(e) => {
              setBody(e.target.value);
              if (errors.message && e.target.value.trim()) setErrors((old) => ({ ...old, message: "" }));
            }}
            onBlur={(e) => setErrors((old) => ({ ...old, message: messageError(e.target.value) }))}
          />
        </Field>
        {/* `newRequest('diligence')` прототипа: карточка компании (знак, название, БИН) вместо поля только для чтения. */}
        <div className="profile-recipient" id="dd-related">
          <span className="text-xs text-slate-500">{t("review.company")}</span>
          <div className="flex items-center gap-3 mt-2">
            <CompanyLogo name={name} />
            <div className="min-w-0">
              <div className="text-[13px] font-semibold text-slate-900">{name}</div>
              {bin ? <div className="text-xs text-slate-500 mt-1 tabular-nums">{inquiries("binValue", { bin })}</div> : null}
            </div>
          </div>
        </div>
        <Uploads
          id="final-request-files"
          client={client}
          files={files}
          change={setFiles}
          busy={uploading}
          onBusy={setUploading}
          locked={locked}
          maxFiles={10}
          variant="chips"
        />
        <p className="text-xs text-slate-500 leading-relaxed">{inquiries("replyOnce")}</p>
        {write.error ? <p role="alert">{t(write.error)}</p> : null}
      </form>
    </Panel>
  );
}
function Historical({
  client,
  profile,
  version,
  company,
  close,
}: {
  client: Client;
  profile: string;
  version: string;
  company: string;
  close: () => void;
}) {
  const q = useView(client, profile, version),
    t = useTranslations("portalDiligence");
  return q.data?.access === "report" && q.data.report && !q.isError ? (
    <ReportPanel report={q.data.report} company={company} close={close} />
  ) : (
    <Panel open title={t("report.title")} kind="diligence-report" onClose={close}>
      <Feedback retry={q.isError ? () => void q.refetch() : undefined} />
    </Panel>
  );
}
export function VersionSelect({
  versions,
  value,
  onChange,
}: {
  versions: PortalDiligenceView["reports"];
  value: string;
  onChange: (id: string) => void;
}) {
  const t = useTranslations("portalDiligence"),
    f = usePortalFormat();
  const items: { value: string | null; label: string }[] = [
    { value: null, label: t("choose") },
    ...versions.map((r, i) => ({ value: r.id, label: `${f.date(r.checkedAt)} · № ${f.number(versions.length - i)}` })),
  ];
  return (
    <Field id="dd-report-version" label={t("reportVersion")}>
      {/* Select shadcn/ui вместо нативного `<select>`: список по ширине поля (`alignItemWithTrigger={false}`). */}
      <Select items={items} value={value || null} onValueChange={(next) => onChange(typeof next === "string" ? next : "")}>
        <SelectTrigger id="dd-report-version" className={`${inputClass} justify-between`}>
          <SelectValue>{items.find((item) => item.value === (value || null))?.label ?? t("choose")}</SelectValue>
        </SelectTrigger>
        <SelectContent alignItemWithTrigger={false}>
          {items.map((item) => (
            <SelectItem key={item.value ?? "empty"} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}
const REGISTRY_GROUPS = ["enterprise", "finance", "procurement", "director", "founder", "beneficiary"] as const;
const MARK_LABELS = { clear: "report.clear", finding: "report.critical", attention: "report.attention", shown_only: "shownOnly", no_answer: "report.noAnswer" } as const;
const MARK_TONES = { clear: "success", finding: "danger", attention: "warning", shown_only: "info", no_answer: "neutral" } as const;
/**
 * `diligenceIndicators` прототипа по тому, что есть в опубликованной версии отчёта: по группе реестров Adata —
 * худшая отметка группы («Выявлено», «Нет ответа», «Справочная запись», «Без замечаний»). Читателям полного отчёта: эксперт, директор,
 * администратор, оператор и наблюдатель (решения владельца 30.11.2026, вместо IMBC-09/DATA-13). Строк «Суды», «Бенефициары» в данных нет.
 */
function ReportIndicators({ report }: { report: NonNullable<PortalDiligenceView["report"]> }) {
  const t = useTranslations("portalDiligence");
  const groups = REGISTRY_GROUPS.map((group) => {
    const rows = [...report.registries, ...(report.staffChecks ?? [])].filter(row => row.code.split(".")[0]?.replace("company_", "") === group);
    if (!rows.length) return null;
    // Метки и тона — как во вкладке «Обзор» отчёта (`report.tsx`): худшая отметка группы.
    const status: keyof typeof MARK_LABELS = rows.some((row) => row.mark === "finding")
      ? "finding"
      : rows.some(row => row.mark === "shown_only" && row.attention !== false) ? "attention"
      : rows.some((row) => row.mark === "no_answer")
        ? "no_answer"
        : rows.some((row) => row.mark === "shown_only")
          ? "shown_only"
          : "clear";
    return { group, status };
  }).filter((row) => row !== null);
  if (!groups.length) return null;
  return (
    <ul className="profile-review-indicators">
      {groups.map(({ group, status }) => (
        <li key={group}>
          <div className="profile-review-check">
            <span>{t(`report.${group}`)}</span>
            <Badge label={t(MARK_LABELS[status])} tone={MARK_TONES[status]} />
          </div>
        </li>
      ))}
    </ul>
  );
}

function Card({
  me,
  profileId,
  companyName,
  bin,
}: {
  me: Me;
  profileId: string;
  companyName: string;
  bin?: string | null;
}) {
  const t = useTranslations("portalDiligence"),
    f = usePortalFormat(),
    client = useClient(me),
    origin = useRefreshOrigin(),
    q = useView(client, profileId, "", origin.passive),
    small = useSmallScreen();
  const [panel, setPanel] = useState<"request" | "report" | "publish" | null>(null),
    [version, setVersion] = useState("");
  const v = q.isError ? undefined : q.data,
    role = me.user.role,
    full = !!v && fullReader(role) && v.access === "report",
    req = v?.request;
  useLiveRefresh(req?.status === "pending" && !panel, REQUEST_REFRESH_MS, () =>
    origin.run(() => q.refetch({ throwOnError: true, cancelRefetch: false })),
  );
  // Прототип (`reviewText(report ? 'requestUpdate' : 'requestCheck')`): «Запросить обновление» — когда есть опубликованный
  // отчёт; без него — «Запросить проверку Due Diligence», даже если проверка уже была (OP-03, IMBC-07).
  const update = full && !!v.report,
    canRequest = role === "operator" && !small && v?.canRequest === true && req?.status !== "pending",
    canPublish = full && role === "expert" && v.publication.canPublish && !!v.publication.sourceVersion && !small;
  if (q.error instanceof ApiError && [401, 403, 404].includes(q.error.status)) return null;
  return (
    <section className="profile-card" data-profile-diligence="">
      <header className="profile-card-header">
        <h2>{t("review.title")}</h2>
        {full && v.report?.risk ? <Risk risk={v.report.risk} /> : null}
      </header>
      <div className="profile-card-body profile-review-body">
        {!v ? (
          <Feedback retry={q.isError ? () => void q.refetch() : undefined} />
        ) : (
          <>
            <dl className="profile-review-meta">
              <div>
                <dt>{t("checked")}</dt>
                <dd className="tabular-nums">
                  {v.checkedAt ? <time dateTime={v.checkedAt}>{f.date(v.checkedAt)}</time> : t("unknown")}
                </dd>
              </div>
              {full && v.report ? (
                <div>
                  <dt>{t("review.source")}</dt>
                  <dd>Adata</dd>
                </div>
              ) : null}
              <div>
                <dt>{t("enhanced")}</dt>
                <dd>{t(v.enhanced === null ? "unknown" : v.enhanced ? "report.yes" : "report.no")}</dd>
              </div>
            </dl>
            {full && v.report ? <ReportIndicators report={v.report} /> : null}
            {full && !v.report ? <p className="text-sm text-slate-500">{t("noReport")}</p> : null}
            {full && v.reports.length > 1 ? (
              <VersionSelect versions={v.reports} value={version || v.report?.id || ""} onChange={setVersion} />
            ) : null}
            <div className="profile-review-actions">
              {full && v.report ? (
                <Button
                  primary
                  label={t("review.open")}
                  icon="file-text"
                  data-fa="profile-diligence-report"
                  onClick={() => setPanel("report")}
                />
              ) : null}
              {canRequest ? (
                // Как в макете: при открытом отчёте основная кнопка одна, запрос обновления — вторичная.
                <Button
                  primary={!(full && v.report)}
                  label={t(update ? "review.requestUpdate" : "review.requestCheck")}
                  icon="paper-plane-tilt"
                  data-fa="profile-diligence-request"
                  onClick={() => setPanel("request")}
                />
              ) : null}
              {canPublish ? <Button label={t("publish")} icon="file-text" onClick={() => setPanel("publish")} /> : null}
            </div>
            {req && role === "operator" ? (
              <div className="profile-review-notice" role="status">
                <Icon name="check-circle" />
                <span>
                  {t(req.status === "completed" ? "completedOn" : "review.sentOn", {
                    date: f.date(req.completedAt ?? req.createdAt),
                  })}
                </span>
                <ThreadLink operator threadId={req.threadId} />
              </div>
            ) : null}
            {panel === "request" && canRequest ? (
              <RequestPanel
                client={client}
                profile={profileId}
                name={companyName}
                bin={bin}
                update={update}
                close={() => setPanel(null)}
                saved={() => {
                  setPanel(null);
                  void q.refetch();
                }}
              />
            ) : null}
            {panel === "report" && full && v.report ? (
              version && version !== v.report.id ? (
                <Historical
                  client={client}
                  profile={profileId}
                  version={version}
                  company={companyName}
                  close={() => setPanel(null)}
                />
              ) : (
                <ReportPanel report={v.report} company={companyName} close={() => setPanel(null)} />
              )
            ) : null}
            {panel === "publish" && canPublish && v.publication.sourceVersion ? (
              <PublishPanel
                client={client}
                profile={profileId}
                company={companyName}
                close={() => setPanel(null)}
                saved={() => {
                  setPanel(null);
                  setVersion("");
                  void q.refetch();
                }}
              />
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}
