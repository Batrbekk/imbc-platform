import {
  can, MIGRATION_INVITATION_ACCOUNT_HEADER, migrationInvitationBatchSchema, migrationInvitationReportSchema,
  type MigrationInvitationReport,
} from "@imbc/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";

import { AdminUserTabs } from "@/features/admin-users/tabs";
import { MobileCardList, MobileRowCard } from "@/portal/ui/mobile-cards";
import { PortalPageTitle } from "@/portal/ui/page-title";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { PageTitle } from "@/components/app/page-title";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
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
  const me = useMe({ revalidateSensitiveView: true });
  const checking = me.fetchStatus !== "idle" || me.isPending;
  const account = me.isSuccess && !checking ? me.data.user : undefined;
  return (
    <section className="admin-page space-y-5" data-screen="ADM-02">
      <PageTitle title={t("title")} />
      <PortalPageTitle title={t("title")} subtitle={t("intro")} />
      {account && allowed(account) && <AdminUserTabs current="invitations"/>}
      {checking ? <p role="status">{t("loading")}</p> :
        account && allowed(account) ? (
          <InvitationReport key={account.id + ":" + account.organizationId} account={account} />
        ) : <Alert variant="destructive"><AlertDescription>{t("notAllowed")}</AlertDescription></Alert>}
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
  useEffect(() => { if (mobile) setProposal(undefined); }, [mobile]);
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
    <Alert data-cabinet-result={screen.kind === "empty" ? "admin-migration-invitations" : undefined} variant={screen.kind === "failed" || screen.kind === "denied" ? "destructive" : "default"}>
      <AlertDescription>
        <p>{t(screen.kind === "denied" ? "notAllowed" : screen.kind)}</p>
        {screen.kind !== "denied" && <Button variant="outline" onClick={refresh}>{t("refresh")}</Button>}
      </AlertDescription>
    </Alert>
  );

  const { report, message } = screen;
  const ready = report.companies.filter(c => c.status === "ready").length;
  const requested = report.companies.filter(c => c.status === "requested").length;
  return (
    <>
      <Card data-cabinet-result="admin-migration-invitations">
        <CardHeader>
          <CardTitle>{t("summary")}</CardTitle>
          <p className="break-all text-sm text-muted-foreground">{t("batch", { batch: report.batchId })}</p>
        </CardHeader>
        <CardContent className="space-y-4">
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            {([
              ["total", report.companies.length], ["ready", ready],
              ["requested", requested], ["excluded", report.companies.length - ready - requested],
            ] as const).map(([label, count]) => (
              <div key={label}>
                <dt className="text-sm text-muted-foreground">{t(label)}</dt>
                <dd className="text-xl font-semibold tabular-nums">{format.number(count)}</dd>
              </div>
            ))}
          </dl>
          {message && <Alert variant={message === "unknownOutcome" ? "destructive" : "default"}>
            <AlertDescription role="status">{t(message)}</AlertDescription>
          </Alert>}
          {submitting && <p role="status">{t("submitting")}</p>}
          <div className="flex flex-wrap gap-2">
            {!mobile && <Button disabled={submitting || ready === 0} onClick={() => setProposal(report)}>
              {t(message === "unknownOutcome" ? "retryPlan" : "reviewAction")}
            </Button>}
            <Button variant="outline" disabled={submitting} onClick={refresh}>{t("refresh")}</Button>
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle>{t("profiles")}</CardTitle></CardHeader>
        <CardContent>
          {report.companies.length === 0 ? <p className="text-sm text-muted-foreground">{t("noProfiles")}</p> : mobile ? (
            <MobileCardList label={t("profiles")}>{report.companies.map(company => (
              <MobileRowCard key={company.profileId} title={company.companyName ?? t("unnamed")}
                fields={[{ label: t("bin"), value: company.bin }, { label: t("status"), value: t(company.status) },
                  ...(company.status === "excluded" ? [{ label: t("issue"), value: t(`reasons.${company.reason}`) }] : [])]} />
            ))}</MobileCardList>
          ) :
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">{t("company")}</TableHead>
                  <TableHead scope="col">{t("bin")}</TableHead>
                  <TableHead scope="col">{t("status")}</TableHead>
                  <TableHead scope="col">{t("issue")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {report.companies.map(company => (
                  <TableRow key={company.profileId}>
                    <TableCell className="whitespace-normal">{company.companyName ?? t("unnamed")}</TableCell>
                    <TableCell className="tabular-nums">{company.bin}</TableCell>
                    <TableCell><Badge variant={company.status === "excluded" ? "secondary" : "outline"}>
                      {t(company.status)}
                    </Badge></TableCell>
                    <TableCell className="whitespace-normal">
                      {company.status === "excluded" ? t(`reasons.${company.reason}`) : "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>}
        </CardContent>
      </Card>
      <AlertDialog open={!mobile && proposal !== undefined} onOpenChange={open => { if (!open) setProposal(undefined); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("confirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("confirmText", { count: format.number(ready) })}
            </AlertDialogDescription>
            <p className="max-w-full break-all text-sm text-muted-foreground">{t("batch", { batch: report.batchId })}</p>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
            <Button disabled={submitting} onClick={() => void start()}>{t("confirm")}</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
