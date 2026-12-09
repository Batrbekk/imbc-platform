import {
  manufacturerPortalSchema,
  profileFreshnessHistorySchema,
  SECTION_KINDS,
  type AgarVerifiedProductChoice,
  type ManufacturerPortal,
  type OwnAgarAssessmentStatus as OwnAgarCdpStatus,
} from "@imbc/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { useLocale, useTranslations } from "use-intl";
import { productName } from "@/features/agar-cdp/data";
import { currentAgarScope } from "@/features/agar-requests/access";
import { readEligibility, requestAgar, verifiedProducts, type RequestAttempt } from "@/features/agar-requests/api";
import { FRESHNESS, useFreshnessConfirmation } from "@/features/profile/freshness-data";
import { sectionPath } from "@/features/profile/profile-data";
import { InspectionSitePicker } from "@/features/site-survey/site-picker";
import { useInspectionSites } from "@/features/site-survey/site-choice";
import { readOwnSurveyRequests, requestSurvey } from "@/features/site-survey/api";
import { useFormat } from "@/i18n/format";
import { api, ApiError } from "@/lib/api";
import { useLiveRefresh, WORKFLOW_REFRESH_MS } from "@/lib/live-refresh";
import { Badge } from "@/portal/ui/badge";
import { Button, buttonClass } from "@/portal/ui/button";
import { DataTable } from "@/portal/ui/data-table";
import { EmptyState } from "@/portal/ui/empty-state";
import { ErrorState } from "@/portal/ui/error-state";
import { Icon } from "@/portal/ui/icon";
import { toast } from "@/portal/ui/toast-store";
import { PortalPageTitle } from "@/portal/ui/page-title";
import { Pagination } from "@/portal/ui/pagination";
import { Panel } from "@/portal/ui/panel";
import { Property } from "@/portal/ui/property";
import { RowMenu } from "@/portal/ui/row-menu";
import { usePortalFormat } from "@/portal/ui/use-portal-format";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { agarRecordsKey, developmentKey, readAgarRecords } from "./agar-records";
import "./manufacturer-portal.css";

const scope = (v: ManufacturerPortal) => ({ expectedAccountId: v.accountId, expectedOrganizationId: v.organizationId });
const key = developmentKey;
async function fresh(v: ManufacturerPortal, signal: AbortSignal) {
  const current = manufacturerPortalSchema.parse(await api("/v1/profiles/own/portal", { signal, passive: true }));
  if (
    current.accountId !== v.accountId ||
    current.organizationId !== v.organizationId ||
    current.profileId !== v.profileId ||
    !current.expanded
  )
    throw new ApiError(403, "forbidden", "");
}
/** PD:85 `statusBadge`: AGAR status badge coloured by programme status; other states use the neutral tone. */
const AGAR_TONES: Record<string, string> = {
  under_assessment: "assessment",
  recommendations_issued: "recommended",
  in_implementation: "implementation",
  ceased: "ceased",
};
function AgarBadge({ status, label }: { status: string | null | undefined; label: string }) {
  return <span className={"agar-badge agar-tone-" + ((status && AGAR_TONES[status]) ?? "pending")}>{label}</span>;
}
export function FreshnessBanner({ profile, link = false }: { profile: ManufacturerPortal; link?: boolean }) {
  const t = useTranslations("manufacturerPortal"),
    f = usePortalFormat(),
    { view } = useFreshnessConfirmation(profile.profileId);
  // The quarterly lifecycle opens the response window; no guessed client-side warning interval.
  if (!view || (view.state === "active" && !view.responseDueOn)) return null;
  return (
    <aside className="mfr-dev-warning" role="status">
      <Icon name="clock-countdown" />
      {view.state === "active" ? (
        <p>{t("warning", { date: f.date(view.responseDueOn!) })}</p>
      ) : (
        <>
          <div>
            <strong>{t("development.stale")}</strong>
            <p>{t("development.staleBody")}</p>
          </div>
          {link && (
            <Link className={buttonClass({ small: true })} to="/manufacturer/development#mfr-freshness">
              {t("development.checkFresh")}
              <Icon name="arrow-right" />
            </Link>
          )}
        </>
      )}
    </aside>
  );
}
export function Development({ view: v }: { view: ManufacturerPortal }) {
  const t = useTranslations("manufacturerPortal"),
    roster = useTranslations("portal.overview.agar.status"),
    tierLabel = useTranslations("portal.catalogue.tier"),
    f = usePortalFormat(),
    common = useTranslations("common"),
    ui = useTranslations("portal.ui"),
    states = useTranslations("agarCdp.statuses"),
    field = useTranslations("smeField"),
    locale = useLocale(),
    small = useSmallScreen();
  const [offset, setOffset] = useState(0),
    [record, setRecord] = useState<OwnAgarCdpStatus | null>(null),
    [surveyKey, setSurveyKey] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(false);
  const site = useInspectionSites(v.accountId, v.organizationId, v.profileId, surveyKey);
  const operation = useRef<AbortController | null>(null);
  useEffect(() => () => operation.current?.abort(), []);
  const client = useQueryClient(),
    owner = scope(v);
  const surveys = useQuery({
    queryKey: [...key(v), "survey"],
    queryFn: async ({ signal }) => {
      // P1-11: the latest request and how the SME closed it (outcome) decide the card after a reload.
      const result = await readOwnSurveyRequests("offset=0&limit=1&order=desc", v.profileId, signal, true);
      if (result.items.some((r) => r.organizationId !== v.organizationId)) throw new ApiError(403, "forbidden", "");
      return result;
    },
  });
  const products = useQuery({
    queryKey: [...key(v), "products"],
    // IMBC-25: 409 section_unavailable — у профиля ещё нет проверенной продукции. Это не сбой загрузки, а пустое
    // состояние с подсказкой (null), иначе карточка AGAR показывала «Не удалось загрузить данные».
    queryFn: ({ signal }) =>
      verifiedProducts(owner, v.profileId, signal).catch((error: unknown) => {
        if (error instanceof ApiError && error.status === 409 && error.code === "section_unavailable") return null;
        throw error;
      }),
  });
  const records = useQuery({
    queryKey: agarRecordsKey(v, offset),
    queryFn: ({ signal }) => readAgarRecords(v, offset, signal),
  });
  useLiveRefresh(true, WORKFLOW_REFRESH_MS, async () => {
    await Promise.all([
      surveys.refetch({ cancelRefetch: false, throwOnError: true }),
      products.refetch({ cancelRefetch: false, throwOnError: true }),
      records.refetch({ cancelRefetch: false, throwOnError: true }),
    ]);
  });
  const data = records.isSuccess ? records.data : undefined,
    lines = products.isSuccess ? products.data : undefined,
    requestLines = lines?.items.filter(line => !data?.items.some(record => record.kind === "agar" && record.productLineIdentityId === line.productLineIdentityId)) ?? [],
    noVerifiedProducts = lines === null,
    survey = surveys.isSuccess ? surveys.data : undefined,
    latest = survey?.items[0],
    outcome = latest?.outcome ?? null,
    // Prototype `surveyLabel`: an open request — «Запрос отправлен»; a closed one — its result («Обследован IMBC»,
    // «Срок действия истёк» when the positive record no longer counts, «Площадка не подтверждена»).
    surveyState: { label: string; tone: "success" | "info" | "neutral" | "warning" } = latest && !outcome
      ? { label: "development.sent", tone: "info" }
      : outcome
        ? outcome.result === "yes"
          ? v.surveyed
            ? { label: "development.surveyConfirmed", tone: "success" }
            : { label: "development.surveyExpired", tone: "warning" }
          : { label: "development.surveyUnconfirmed", tone: "neutral" }
        : v.surveyed
          ? { label: "development.surveyDone", tone: "success" }
          : { label: "development.surveyAvailable", tone: "neutral" };
  const name = (r: OwnAgarCdpStatus) => {
    const p = lines?.items.find((p) => p.productLineIdentityId === r.productLineIdentityId);
    return p ? (productName(p, locale) ?? "—") : "—";
  };
  const actions = (r: OwnAgarCdpStatus) => (
    <RowMenu
      name={name(r)}
      fa="mfr-assessment-menu"
      fv={r.id}
      items={[{ id: "details", label: t("details"), icon: "eye", onSelect: () => setRecord(r) }]}
    />
  );
  async function sendSurvey() {
    if (!surveyKey || !site.selected || operation.current || !currentAgarScope(client, owner, "manufacturer")) return;
    const ctl = new AbortController();
    operation.current = ctl;
    setBusy(true);
    setError(false);
    try {
      await fresh(v, ctl.signal);
      if (!currentAgarScope(client, owner, "manufacturer") || ctl.signal.aborted) return;
      const result = await requestSurvey(v.profileId, surveyKey, site.selected, site.context);
      if (result.organizationId !== v.organizationId || result.requestedBy !== v.accountId) throw Error();
      if (!ctl.signal.aborted) {
        setSurveyKey(null);
        toast(t("development.surveyNotice"));
        await surveys.refetch({ throwOnError: true });
      }
    } catch {
      if (!ctl.signal.aborted) setError(true);
    } finally {
      operation.current = null;
      if (!ctl.signal.aborted) setBusy(false);
    }
  }
  const showRecord = record && data?.items.some((r) => r.id === record.id) ? record : null;
  return (
    <section className="mfr-dev-page space-y-4" data-screen="MFR-DEVELOPMENT">
      <PortalPageTitle title={t("development.title")} />
      <section className="mfr-dev-tier imbc-card">
        <span className="mfr-dev-icon">
          <Icon name="seal-check" />
        </span>
        <div>
          <h2 className="section-title">
            {v.tier ? t("development.tier", { tier: tierLabel(v.tier) }) : t("state.verified")}
          </h2>
          <p className="section-subtitle">{t("development.tierHint")}</p>
        </div>
      </section>
      <div className="mfr-dev-grid">
        <section className="imbc-card">
          <header className="mfr-dev-table-head">
            <h2 className="section-title">{t("development.survey")}</h2>
          </header>
          <div className="mfr-dev-survey">
            {!survey ? (
              surveys.isError ? (
                <ErrorState onRetry={() => void surveys.refetch()} />
              ) : (
                <p role="status">{t("load")}</p>
              )
            ) : (
              <>
                <div>
                  <Badge label={t(surveyState.label)} tone={surveyState.tone} />
                </div>
                <p className="section-subtitle">{t("development.surveyHint")}</p>
                {/* P1-11 (wave 2): an open request shows only when it was sent; a closed one — the visit date of its
                    result and, for a positive result, its validity («Срок действия», prototype SmeFieldReview), with no
                    «Запрос отправлен» left over. */}
                {latest && !outcome && (
                  <div className="mfr-dev-survey-date">
                    <Property label={t("development.sent")}>
                      <time className="tabular-nums" dateTime={latest.requestedAt}>
                        {f.date(latest.requestedAt)}
                      </time>
                    </Property>
                  </div>
                )}
                {outcome && (
                  <div className={"mfr-dev-survey-date" + (outcome.result === "yes" ? " grid gap-3 sm:grid-cols-2" : "")}>
                    <Property label={t("development.surveyPrevious")}>
                      <time className="tabular-nums" dateTime={outcome.visitStartedOn}>
                        {f.date(outcome.visitStartedOn)}
                      </time>
                    </Property>
                    {outcome.result === "yes" && outcome.expiresOn !== undefined && (
                      <Property label={field("validity")}>
                        {outcome.expiresOn === null ? (
                          field("indefinite")
                        ) : (
                          <time className="tabular-nums" dateTime={outcome.expiresOn}>
                            {f.date(outcome.expiresOn)}
                          </time>
                        )}
                      </Property>
                    )}
                  </div>
                )}
                {(!latest || outcome) && (
                  <div>
                    <Button
                      primary
                      icon="calendar-blank"
                      label={t("development.surveyRequest")}
                      onClick={() => {
                        setSurveyKey(crypto.randomUUID());
                        setError(false);
                      }}
                    />
                  </div>
                )}
              </>
            )}
          </div>
        </section>
        {(!lines || (data && requestLines.length > 0)) && (
          <section className="imbc-card" data-agar-request-options>
            <header className="mfr-dev-table-head">
              <h2 className="section-title">{t("development.agar")}</h2>
            </header>
            <div className="mfr-dev-products">
              {noVerifiedProducts ? (
                <EmptyState
                  variant="inline"
                  title={t("development.noVerifiedProducts")}
                  subtitle={t("development.noVerifiedProductsHint")}
                  action={
                    <Link className={buttonClass({ small: true })} to={sectionPath("products")}>
                      {t("development.openProducts")}
                      <Icon name="arrow-right" />
                    </Link>
                  }
                />
              ) : !lines ? (
                products.isError ? (
                  <ErrorState onRetry={() => void products.refetch()} />
                ) : (
                  <p role="status">{t("load")}</p>
                )
              ) : !lines.items.length ? (
                <EmptyState variant="inline" title={t("development.noProducts")} />
              ) : (
                requestLines.map((line) => (
                  <Product
                    key={line.productLineIdentityId + lines.revisionId + lines.mainRevisionId}
                    view={v}
                    line={line}
                    revision={lines.revisionId}
                    main={lines.mainRevisionId}
                    record={data?.items.find(
                      (r) => r.kind === "agar" && r.productLineIdentityId === line.productLineIdentityId,
                    )}
                    changed={() => records.refetch()}
                  />
                ))
              )}
            </div>
          </section>
        )}
      </div>
      <section className="imbc-card mfr-dev-table-card">
        <header className="mfr-dev-table-head">
          <h2 className="section-title">{t("development.records")}</h2>
        </header>
        {!data ? (
          records.isError ? (
            <ErrorState onRetry={() => void records.refetch()} />
          ) : (
            <p role="status">{t("load")}</p>
          )
        ) : !data.items.length ? (
          <EmptyState variant="inline" title={t("development.noRecords")} />
        ) : small ? (
          <ul className="mobile-card-list mfr-dev-cards">
            {data.items.map((r) => (
              <li key={r.id} className="mobile-row-card card">
                <header className="mobile-card-header">
                  <h3 className="mobile-card-heading">{name(r)}</h3>
                  {actions(r)}
                </header>
                <dl className="mobile-card-fields">
                  {(
                    [
                      ["programme", r.kind.toUpperCase()],
                      [
                        "state",
                        <AgarBadge
                          key="state"
                          status={r.assessmentStatus}
                          label={r.assessmentStatus ? roster(r.assessmentStatus) : states(r.status)}
                        />,
                      ],
                      ["date", "—"],
                    ] as [string, ReactNode][]
                  ).map(([label, value]) => (
                    <div key={label} className="mobile-card-field">
                      <dt className="mobile-card-label">{t("development." + label)}</dt>
                      <dd className="mobile-card-value">{value}</dd>
                    </div>
                  ))}
                </dl>
              </li>
            ))}
          </ul>
        ) : (
          <DataTable
            rows={data.items}
            rowKey={(r) => r.id}
            columns={[
              { id: "product", header: t("development.product"), cell: name },
              { id: "programme", header: t("development.programme"), cell: (r) => r.kind.toUpperCase() },
              {
                id: "state",
                header: t("development.state"),
                cell: (r) => (
                  <AgarBadge
                    status={r.assessmentStatus}
                    label={r.assessmentStatus ? roster(r.assessmentStatus) : states(r.status)}
                  />
                ),
              },
              {
                id: "date",
                header: t("development.date"),
                cell: () => (
                  <span title={t("dateRestricted")} aria-label={t("dateRestricted")}>
                    —
                  </span>
                ),
              },
            ]}
            rowActions={actions}
            columnWidths={[37, 15, 22, 15, 11]}
            empty={<EmptyState variant="inline" title={t("development.noRecords")} />}
          />
        )}
        {/* SYS-05: the shared pagination (hidden while everything fits on one page or there is nothing). */}
        {data && data.total > 25 && (
          <Pagination page={offset / 25 + 1} pageSize={25} total={data.total} onPage={(p) => setOffset((p - 1) * 25)} />
        )}
      </section>
      <Freshness view={v} />
      {/* Prototype `mfr-survey-request`: the question as the title, the hint as the body, «Отмена / Отправить запрос».
          The site choice is ours (IMBC-20) and stays under the hint; the width is the simple window of B-32. */}
      <Panel
        open={!!surveyKey}
        simple
        title={t("development.surveyConfirm")}
        icon="calendar-blank"
        kind="mfr-survey-confirm"
        dirty={false}
        onClose={() => {
          if (!busy) setSurveyKey(null);
        }}
        footer={
          <>
            {/* P2-07: явная «Отмена» рядом с отправкой; × и Escape закрывают окно так же. */}
            <Button data-fa="panel-close" disabled={busy} label={ui("cancel")} />
            <Button
              primary
              disabled={busy || !site.selected}
              label={t("development.send")}
              onClick={() => void sendSurvey()}
            />
          </>
        }
      >
        <div className="grid gap-4">
          <p className="section-subtitle">{t("development.surveyHint")}</p>
          <InspectionSitePicker state={site} locked={busy || error} />
          {error && <p role="alert">{common("error")}</p>}
        </div>
      </Panel>
      <Panel open={!!showRecord} title={t("details")} onClose={() => setRecord(null)}>
        {showRecord && (
          <div className="mfr-field-grid">
            <Property label={t("development.product")}>{name(showRecord)}</Property>
            <Property label={t("development.programme")}>{showRecord.kind.toUpperCase()}</Property>
            <Property label={t("development.state")}>
              <AgarBadge
                status={showRecord.assessmentStatus}
                label={showRecord.assessmentStatus ? roster(showRecord.assessmentStatus) : states(showRecord.status)}
              />
            </Property>
            <Property label={t("development.date")}>—</Property>
          </div>
        )}
      </Panel>
    </section>
  );
}
function Product({
  view: v,
  line,
  revision,
  main,
  record,
  changed,
}: {
  view: ManufacturerPortal;
  line: AgarVerifiedProductChoice;
  revision: string;
  main: string;
  record?: OwnAgarCdpStatus;
  changed: () => Promise<unknown>;
}) {
  const t = useTranslations("manufacturerPortal"),
    agar = useTranslations("agarRequests"),
    roster = useTranslations("portal.overview.agar.status"),
    states = useTranslations("agarCdp.statuses"),
    locale = useLocale(),
    client = useQueryClient(),
    owner = scope(v),
    [attempt, setAttempt] = useState<RequestAttempt | null>(null),
    [busy, setBusy] = useState(false);
  const ctl = useRef<AbortController | null>(null);
  useEffect(() => () => ctl.current?.abort(), []);
  const eligibility = useQuery({
    queryKey: [...key(v), "eligibility", line.productLineIdentityId, revision, main],
    enabled: !record,
    queryFn: ({ signal }) => readEligibility(owner, v.profileId, line.productLineIdentityId, revision, main, signal),
  });
  const d = eligibility.isSuccess ? eligibility.data : undefined,
    cap = d?.status === "eligible" ? d.eligibilityToken : null;
  // Prototype `mfr-agar-request`: the request goes at once, with the toast «Запрос AGAR отправлен» (no confirmation
  // window). A failed attempt keeps its idempotency key, so pressing again retries the same request.
  async function send() {
    if (!cap || ctl.current || !currentAgarScope(client, owner, "manufacturer")) return;
    const request: RequestAttempt =
      attempt && attempt.eligibilityToken === cap
        ? attempt
        : {
            scope: owner,
            profileId: v.profileId,
            productLineIdentityId: line.productLineIdentityId,
            eligibilityToken: cap,
            key: crypto.randomUUID(),
          };
    setAttempt(request);
    const c = new AbortController();
    ctl.current = c;
    setBusy(true);
    try {
      await fresh(v, c.signal);
      if (!currentAgarScope(client, owner, "manufacturer") || c.signal.aborted) return;
      await requestAgar(request, c.signal);
      if (!c.signal.aborted) {
        setAttempt(null);
        toast(t("development.agarNotice"));
        await Promise.all([changed(), eligibility.refetch()]);
      }
    } catch {
      if (!c.signal.aborted) toast(agar("cannotSend"), { type: "error" });
    } finally {
      ctl.current = null;
      if (!c.signal.aborted) setBusy(false);
    }
  }
  if (d?.status === "already_recorded") return null;
  return (
    <div className="mfr-dev-product">
      {/* P2-21 (QA 02.12): пояснение, почему «Запросить AGAR» недоступна, — под позицией, слева, а не в правой части
          строки под кнопкой; кнопка ссылается на него через aria-describedby. */}
      <div className="mfr-dev-product-main">
        <span className="mfr-dev-item-name">{productName(line, locale) ?? agar("unnamedProduct")}</span>
        <span className="mfr-dev-item-code tabular-nums">
          {t("development.code")} {line.tnVedCode ?? "—"}
        </span>
        {!record && !cap && (
          <p id={"agar-" + line.productLineIdentityId} className="mfr-dev-agar-reason">
            {d
              ? d.status === "no_current_str"
                ? t("development.agarNoStr")
                : agar("eligibility." + d.status)
              : eligibility.isError
                ? agar("eligibilityUnavailable")
                : agar("checking")}
          </p>
        )}
      </div>
      {record ? (
        <AgarBadge
          status={record.assessmentStatus}
          label={record.assessmentStatus ? roster(record.assessmentStatus) : states(record.status)}
        />
      ) : (
        <Button
          small
          disabled={!cap || eligibility.isFetching || busy}
          aria-busy={busy || undefined}
          label={t("development.agarRequest")}
          aria-describedby={!cap ? "agar-" + line.productLineIdentityId : undefined}
          onClick={() => void send()}
        />
      )}
    </div>
  );
}
function Freshness({ view: v }: { view: ManufacturerPortal }) {
  const t = useTranslations("manufacturerPortal"),
    labels = useTranslations("profileEditor.sections"),
    s = useFreshnessConfirmation(v.profileId),
    f = usePortalFormat(),
    format = useFormat(),
    [page, setPage] = useState(0),
    general = useTranslations("profileFreshness");
  const hist = useQuery({
    queryKey: [...key(v), "fresh-history", page],
    queryFn: async ({ signal }) => {
      const data = profileFreshnessHistorySchema.parse(
        await api(FRESHNESS + "/history?offset=" + page + "&limit=25", { signal, passive: true }),
      );
      if (
        data.items.some((r) =>
          [r.before, r.after].some(
            (state) => state.profileId !== v.profileId || state.organizationId !== v.organizationId,
          ),
        )
      )
        throw Error("scope");
      return data;
    },
  });
  useLiveRefresh(true, WORKFLOW_REFRESH_MS, async () => {
    await Promise.all([
      hist.refetch({ cancelRefetch: false, throwOnError: true }),
      s.query.refetch({ cancelRefetch: false, throwOnError: true }),
    ]);
  });
  // P2-14: one confirmation (POST 201) writes two audit rows in one transaction — `profile.update.confirmation`
  // (the manufacturer's act) and `profile.freshness.confirmed` (the quarter restarting as its consequence,
  // quarterly_confirm → quarterly_reset). The list shows the act only: one action, one line.
  const histNames = (hist.isSuccess ? hist.data.items : []).filter((h) => h.action === "profile.update.confirmation");
  // SYS-07: принятое подтверждение — тост общего ToastStack (не абзац под карточкой); дата в карточке берётся из ответа
  // сразу, статус и «История подтверждений» перечитываются тем же нажатием.
  const confirm = () =>
    void s.confirm(null).then(async (done) => {
      if (done) toast(t("development.confirmed"));
      await hist.refetch();
    });
  const last = s.confirmedAt ?? v.lastConfirmedAt,
    view = s.view,
    stale = view && view.state !== "active";
  return (
    <>
      <section id="mfr-freshness" className="imbc-card p-5 mfr-dev-status">
        <div className="space-y-2">
          <h2 className="section-title">{t("development.freshness")}</h2>
          <p className="section-subtitle">
            {t("development.lastConfirmed")} <time className="tabular-nums">{last ? f.date(last) : "—"}</time>
          </p>
        </div>
        <div className="mfr-dev-status-actions">
          {view ? (
            <>
              <Badge
                tone={stale ? "warning" : "success"}
                label={t(stale ? "development.stale" : "development.fresh")}
              />
              {!stale && view.canConfirm && (
                <Button
                  icon="check"
                  label={t("development.freshConfirm")}
                  disabled={!s.canConfirm}
                  onClick={confirm}
                />
              )}
            </>
          ) : s.query.isError ? (
            <ErrorState onRetry={() => void s.refresh()} />
          ) : (
            <p role="status">{t("load")}</p>
          )}
        </div>
        {/* Причина отказа остаётся в карточке, пока её не снимет новое чтение: кнопка при ней может быть выключена. */}
        {s.failure && <p role="alert" className="mfr-dev-status-error">{general(s.failure)}</p>}
      </section>
      <FreshnessBanner profile={v} />
      {stale && (
        <section className="imbc-card">
          <header className="mfr-dev-table-head">
            <h2 className="section-title">{t("development.beforeConfirm")}</h2>
          </header>
          <div className="mfr-dev-checks">
            {(view.state === "unresponsive" ? SECTION_KINDS : (["main_information", "products"] as const)).map(
              (kind) => (
                <Link key={kind} to={sectionPath(kind)}>
                  <Icon name={kind === "products" ? "package" : "buildings"} />
                  {/* Prototype `freshnessPage`: «Сведения о компании и контакты», «Продукция, сертификаты и документы». */}
                  <span>
                    {view.state === "unresponsive"
                      ? labels(kind)
                      : t(kind === "products" ? "development.checkProducts" : "development.checkGeneral")}
                  </span>
                  <Icon name="caret-right" />
                </Link>
              ),
            )}
          </div>
          <footer className="mfr-dev-footer">
            {/* Prototype `muted(t("freshAudit"))`: small grey text, not the body size. */}
            <span className="text-sm text-slate-500">{t("development.freshAudit")}</span>
            {view.state !== "unresponsive" && view.canConfirm && (
              <Button
                primary
                icon="check"
                disabled={!s.canConfirm}
                label={t("development.freshConfirm")}
                onClick={confirm}
              />
            )}
          </footer>
        </section>
      )}
      <section className="imbc-card">
        <header className="mfr-dev-table-head">
          <h2 className="section-title">{t("development.freshHistory")}</h2>
        </header>
        {hist.isError ? (
          <ErrorState onRetry={() => void hist.refetch()} />
        ) : hist.isPending ? (
          <p role="status">{t("load")}</p>
        ) : (
          <>
            <ul className="mfr-dev-history">
              {/* PD:122: without recorded confirmations the list still shows the current confirmation date. */}
              {(histNames.length ? histNames : last && page === 0 ? [{ id: "last", at: last }] : []).map((h) => (
                <li className="mfr-dev-record" key={h.id}>
                  <Icon name="check-circle" />
                  <span>{t("development.confirmed")}</span>
                  {/* Подтверждений за день может быть несколько (каждое — новая версия профиля): время различает строки. */}
                  <time className="tabular-nums" dateTime={h.at}>
                    {h.id === "last" ? f.date(h.at) : `${f.date(h.at)}, ${format.time(h.at)}`}
                  </time>
                </li>
              ))}
            </ul>
            {!histNames.length && !last && <EmptyState variant="inline" title={t("noHistory")} />}
            {hist.data.total > 25 && (
              <footer className="mfr-dev-footer">
                <Button
                  disabled={page === 0}
                  label={general("historyPrevious")}
                  onClick={() => setPage((n) => n - 25)}
                />
                <Button
                  disabled={page + 25 >= hist.data.total}
                  label={general("historyNext")}
                  onClick={() => setPage((n) => n + 25)}
                />
              </footer>
            )}
          </>
        )}
      </section>
    </>
  );
}
