import {
  can, migrationInvitationReasons, MIGRATION_INVITATION_ACCOUNT_HEADER, migrationInvitationBatchSchema, migrationInvitationReportSchema,
  type MigrationInvitationReport,
} from "@imbc/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";

import { AdminUserTabs } from "@/features/admin-users/tabs";
import { ListToolbar } from "@/portal/ui/list-toolbar";
import { SearchInput } from "@/portal/ui/search-input";
import { FilterChoice } from "@/portal/ui/filter-choice";
import { EmptyFiltered } from "@/portal/ui/empty-state";
import { Badge } from "@/portal/ui/badge";
import { Button } from "@/portal/ui/button";
import { DataTable } from "@/portal/ui/data-table";
import { Icon } from "@/portal/ui/icon";
import { MobileCardList, MobileRowCard } from "@/portal/ui/mobile-cards";
import { PortalPageTitle } from "@/portal/ui/page-title";
import { Pagination } from "@/portal/ui/pagination";
import { Panel } from "@/portal/ui/panel";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { PageTitle } from "@/components/app/page-title";
import { useFormat } from "@/i18n/format";
import { api, ApiError } from "@/lib/api";
import { type Me, meKey, useMe } from "@/lib/session";

const endpoint = "/v1/admin/migration-invitations";
const allowed = (account: Me["user"] | undefined) =>
  account?.role === "administrator" && account.organizationType === "imbc" && !!can(account.role, "migration.invite");
const reviewChanged = (error: unknown) => error instanceof ApiError && (
  error.code === "migration_invitation_accepted_batch_required" ||
  error.code === "migration_invitation_session_changed" ||
  error.code === "migration_invitation_plan_changed"
);
const denied = (error: unknown): error is ApiError => error instanceof ApiError && (error.status === 401 || error.status === 403);

export function Component() {
  const t = useTranslations("migrationInvitations");
  const users = useTranslations("adminUsers");
  const me = useMe({ revalidateSensitiveView: true });
  const checking = me.fetchStatus !== "idle" || me.isPending;
  const account = me.isSuccess && !checking ? me.data.user : undefined;
  return (
    <section className="admin-page space-y-5" data-screen="ADM-02">
      <PageTitle title={t("title")} />
      {/* 01.12.2026: вкладка «Пользователи → Приглашения» в каркасе соседних вкладок (заголовок раздела, вкладки,
          подзаголовок блока, KPI, таблица портала), а не отдельной страницей на карточках shadcn. */}
      <PortalPageTitle title={users("title")} />
      {account && allowed(account) && <AdminUserTabs current="invitations"/>}
      <header className="access-subhead">
        <div>
          <h2 className="section-title">{t("title")}</h2>
          <p className="section-subtitle">{t("intro")}</p>
        </div>
      </header>
      {checking ? <p role="status">{t("loading")}</p> :
        account && allowed(account) ? (
          <InvitationReport key={account.id + ":" + account.organizationId} account={account} />
        ) : <p className="admin-error" role="alert">{t("notAllowed")}</p>}
    </section>
  );
}

type Screen =
  | { kind: "loading" | "empty" | "stale" | "denied" | "failed" }
  | { kind: "report"; report: MigrationInvitationReport; message?: "saved" | "unknownOutcome" };

function InvitationReport({ account }: { account: Me["user"] }) {
  const t = useTranslations("migrationInvitations");
  const format = useFormat();
  const client = useQueryClient();
  const [screen, setScreen] = useState<Screen>({ kind: "loading" });
  const [proposal, setProposal] = useState<MigrationInvitationReport>();
  const [submitting, setSubmitting] = useState(false);
  const write = useRef<AbortController | undefined>(undefined);
  const mobile = useSmallScreen();
  if (mobile && proposal) setProposal(undefined);
  const { id, organizationId } = account;
  const stillAllowed = () => {
    const state = client.getQueryState<Me>(meKey);
    const current = state?.data?.user;
    return state?.status === "success" && state.fetchStatus === "idle" && current && allowed(current) &&
      current.id === id && current.organizationId === organizationId;
  };

  const loading = screen.kind === "loading";
  useEffect(() => {
    if (!loading) return;
    const operation = new AbortController();
    const currentAccount = () => {
      const state = client.getQueryState<Me>(meKey);
      return !operation.signal.aborted && state?.status === "success" && state.fetchStatus === "idle" && allowed(state.data?.user) &&
        state.data?.user.id === id && state.data.user.organizationId === organizationId;
    };
    const headers = { [MIGRATION_INVITATION_ACCOUNT_HEADER]: id };
    async function load() {
      try {
        const { batchId } = migrationInvitationBatchSchema.parse(await api<unknown>(endpoint, { headers, signal: operation.signal }));
        if (!currentAccount()) return;
        if (batchId === null) { setScreen({ kind: "empty" }); return; }
        const report = migrationInvitationReportSchema.parse(await api<unknown>(endpoint + "/" + batchId, { headers, signal: operation.signal }));
        if (report.batchId !== batchId) throw new Error("Unexpected migration batch");
        if (currentAccount()) setScreen({ kind: "report", report });
      } catch (error) {
        if (currentAccount()) {
          setScreen({ kind: denied(error) ? "denied" : reviewChanged(error) ? "stale" : "failed" });
          if (error instanceof ApiError && error.status === 401) void client.invalidateQueries({ queryKey: meKey });
        }
      }
    }
    void load();
    return () => operation.abort();
  }, [client, id, loading, organizationId]);
  useEffect(() => () => write.current?.abort(), []);

  async function start() {
    if (!proposal || !stillAllowed() || write.current || window.matchMedia("(max-width: 768px)").matches) return;
    const operation = new AbortController();
    write.current = operation;
    setSubmitting(true);
    const reviewed = proposal;
    setProposal(undefined);
    try {
      const report = migrationInvitationReportSchema.parse(await api<unknown>(endpoint + "/" + reviewed.batchId, {
        method: "POST",
        headers: { [MIGRATION_INVITATION_ACCOUNT_HEADER]: id },
        json: { reviewToken: reviewed.reviewToken },
        signal: operation.signal,
      }));
      if (report.batchId !== reviewed.batchId || report.reviewToken !== reviewed.reviewToken) throw new Error("Unexpected migration receipt");
      if (!operation.signal.aborted && stillAllowed()) setScreen({ kind: "report", report, message: "saved" });
    } catch (error) {
      if (!operation.signal.aborted && stillAllowed()) {
        if (denied(error)) {
          setScreen({ kind: "denied" });
          if (error.status === 401) void client.invalidateQueries({ queryKey: meKey });
        }
        else if (reviewChanged(error)) setScreen({ kind: "stale" });
        else setScreen({ kind: "report", report: reviewed, message: "unknownOutcome" });
      }
    } finally {
      write.current = undefined;
      if (!operation.signal.aborted) setSubmitting(false);
    }
  }

  function refresh() {
    if (!write.current && stillAllowed()) {
      setProposal(undefined);
      setScreen({ kind: "loading" });
    }
  }

  if (screen.kind === "loading") return <p role="status">{t("loading")}</p>;
  if (screen.kind !== "report") return (
    <div className="imbc-card admin-section space-y-3" data-cabinet-result={screen.kind === "empty" ? "admin-migration-invitations" : undefined}>
      <p className={screen.kind === "failed" || screen.kind === "denied" ? "admin-error" : undefined} role={screen.kind === "failed" || screen.kind === "denied" ? "alert" : undefined}>
        {t(screen.kind === "denied" ? "notAllowed" : screen.kind)}
      </p>
      {screen.kind !== "denied" && <Button small icon="arrows-clockwise" label={t("refresh")} onClick={refresh} />}
    </div>
  );

  const { report, message } = screen;
  const ready = report.companies.filter(c => c.status === "ready").length;
  const requested = report.companies.filter(c => c.status === "requested").length;
  const kpis = [
    ["total", report.companies.length, "buildings"], ["ready", ready, "envelope-simple"],
    ["requested", requested, "paper-plane-tilt"], ["excluded", report.companies.length - ready - requested, "prohibit"],
  ] as const;
  const tone = (status: MigrationInvitationReport["companies"][number]["status"]) =>
    status === "ready" ? "info" : status === "requested" ? "success" : "neutral";
  const issue = (company: MigrationInvitationReport["companies"][number]) =>
    company.status === "excluded" ? t(`reasons.${company.reason}`) : "—";
  return (
    <div className="space-y-5" data-cabinet-result="admin-migration-invitations">
      <div className="imbc-card admin-section flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h3 className="section-title">{t("summary")}</h3>
          <p className="admin-secondary wrap-anywhere">{t("batch", { count: report.companies.length })}</p>
        </div>
        <div className="min-w-0 max-w-[54ch] space-y-2">
          <div className="admin-toolbar">
            {!mobile && <Button primary icon="envelope-simple" disabled={submitting} aria-disabled={submitting || ready === 0}
              aria-describedby={ready === 0 ? "invitation-review-reason" : undefined}
              title={ready === 0 ? t("noReadyHint") : undefined}
              onClick={() => { if (ready > 0) setProposal(report); }}
              label={t(message === "unknownOutcome" ? "retryPlan" : "reviewAction")} />}
            <Button icon="arrows-clockwise" disabled={submitting} onClick={refresh} label={t("refresh")} />
          </div>
          {!mobile && ready === 0 && <p id="invitation-review-reason" className="admin-secondary">{t("noReadyHint")}</p>}
        </div>
      </div>
      {message && <p className={message === "unknownOutcome" ? "admin-error" : "admin-secondary"} role="status">{t(message)}</p>}
      {submitting && <p role="status">{t("submitting")}</p>}
      <div className="admin-kpis">
        {kpis.map(([label, count, icon]) => (
          <article key={label} className="admin-kpi kpi-card" data-invitations-kpi={label}>
            <div className="admin-kpi-label">
              <h2>{t(label)}</h2>
              <span><Icon name={icon} /></span>
            </div>
            <strong className="kpi-value tabular-nums">{format.number(count)}</strong>
          </article>
        ))}
      </div>
      <ProfileTable report={report} mobile={mobile} tone={tone} issue={issue} />
      {!mobile && proposal !== undefined && (
        <Panel
          open
          alert
          icon="envelope-simple"
          title={t("confirmTitle")}
          dirty={false}
          onClose={() => setProposal(undefined)}
          footer={<>
            <Button label={t("cancel")} onClick={() => setProposal(undefined)} />
            <Button primary disabled={submitting} label={t("confirm")} onClick={() => void start()} />
          </>}
        >
          <div className="space-y-2">
            <p>{t("confirmText", { count: format.number(ready) })}</p>
            <p className="admin-secondary wrap-anywhere">{t("batch", { count: report.companies.length })}</p>
          </div>
        </Panel>
      )}
    </div>
  );
}

type Company = MigrationInvitationReport["companies"][number];
const PAGE_SIZE = 20;

/** Готовность профилей: таблица портала с постраничным выводом, на телефоне — карточки (принятая партия — сотни строк). */
function ProfileTable({ report, mobile, tone, issue }: {
  report: MigrationInvitationReport;
  mobile: boolean;
  tone: (status: Company["status"]) => "info" | "success" | "neutral";
  issue: (company: Company) => string;
}) {
  const t = useTranslations("migrationInvitations");
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(PAGE_SIZE);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [reason, setReason] = useState("");
  const needle = search.trim().toLowerCase();
  const filtered = report.companies.filter(c => (!status || c.status === status) &&
    (!reason || (c.status === "excluded" && c.reason === reason)) &&
    (!needle || c.bin.includes(needle) || c.companyName?.toLowerCase().includes(needle)));
  const total = filtered.length;
  const active = !!(search || status || reason);
  const reset = () => { setSearch(""); setStatus(""); setReason(""); setPage(1); };
  const current = Math.min(page, Math.max(1, Math.ceil(total / size)));
  const rows = filtered.slice((current - 1) * size, current * size);
  const pager = <Pagination scope="migrationInvitations" page={current} pageSize={size} total={total} onPage={setPage}
    onPageSize={(n) => { setSize(n); setPage(1); }} />;
  return (
    <section className="space-y-3">
      <h3 className="section-title">{t("profiles")}</h3>
      {report.companies.length > 0 && <ListToolbar search={<SearchInput value={search} placeholder={t("search")}
        onChange={v => { setSearch(v); setPage(1); }} />} reset={{ scope: "migrationInvitations", filtersActive: active, onReset: reset }}>
        <FilterChoice id="invitation-status" label={t("status")} value={status} onChange={v => { setStatus(v); setPage(1); }}
          options={(["ready", "requested", "excluded"] as const).map(value => ({ value, label: t(value) }))} />
        <FilterChoice id="invitation-issue" label={t("issue")} value={reason} onChange={v => { setReason(v); setPage(1); }}
          options={migrationInvitationReasons.map(value => ({ value, label: t(`reasons.${value}`) }))} />
      </ListToolbar>}
      {total === 0 && active ? <EmptyFiltered /> : total === 0 ? <div className="imbc-card admin-section"><p className="admin-secondary">{t("noProfiles")}</p></div> : mobile ? (
        <>
          <MobileCardList label={t("profiles")}>{rows.map(company => (
            <MobileRowCard key={company.profileId} title={company.companyName ?? t("unnamed")}
              badges={[<Badge key="status" tone={tone(company.status)} label={t(company.status)} />]}
              fields={[{ label: t("bin"), value: company.bin },
                ...(company.status === "excluded" ? [{ label: t("issue"), value: issue(company) }] : [])]} />
          ))}</MobileCardList>
          {pager}
        </>
      ) : (
        <DataTable
          rows={rows}
          rowKey={(company) => company.profileId}
          empty={null}
          columnWidths={[38, 18, 16, 28]}
          footer={pager}
          columns={[
            { id: "company", header: t("company"), cell: (c) => <span className="font-medium wrap-anywhere" translate="no">{c.companyName ?? t("unnamed")}</span> },
            { id: "bin", header: t("bin"), cell: (c) => <span className="tabular-nums">{c.bin}</span> },
            { id: "status", header: t("status"), cell: (c) => <Badge tone={tone(c.status)} label={t(c.status)} /> },
            { id: "issue", header: t("issue"), cell: issue },
          ]}
        />
      )}
    </section>
  );
}
