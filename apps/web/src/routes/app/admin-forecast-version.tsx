import {ForecastEditionDesk} from '@/features/forecast/edition-admin';
import {SMALL_SCREEN_QUERY,useSmallScreen} from '@/portal/ui/use-small-screen';
import {MobileCardList,MobileRowCard} from '@/portal/ui/mobile-cards';
import {
  forecastAdminPreviewSchema, forecastAdminReviewRowsSchema, forecastEditionPublicationReceiptSchema,
  forecastPublicationStatement, forecastResolutionStatement, forecastRowDecisionReceiptSchema, forecastVersionIdSchema,
  type ForecastAdminDecisionInput, type ForecastAdminPreview, type ForecastAdminPublishInput, type ForecastAdminReviewRows,
} from "@imbc/contracts";
import { useMutation, useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { useCallback, useEffect, useId, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router";
import { useLocale, useTranslations } from "use-intl";

import { PageTitle } from "@/components/app/page-title";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useFormat } from "@/i18n/format";
import { api, ApiError } from "@/lib/api";
import { useMe } from "@/lib/session";
import { ForecastCorrection, type ForecastCorrectionDraft } from "@/routes/app/admin-forecast-correction";
import type { ForecastAdminScope } from "@/routes/app/admin-forecast-import";
import { useForecastRoutes } from "@/features/forecast/publication-session";

const pageSize = 25;
const privateRead = { retry: false, gcTime: 0, refetchOnMount: "always", refetchOnWindowFocus: "always", refetchOnReconnect: "always" } as const;
type IssueRow = Extract<ForecastAdminReviewRows, { kind: "issues" }>["rows"][number];
type Choice = { row: IssueRow; kind: "withhold" | "accept_negative" | "correct"; operationKey: string; draft?: ForecastCorrectionDraft };
const sectionCounts = ["sourceRows", "eligibleRows", "correctedRows", "withheldRows", "unresolvedRows", "excludedRows"] as const;

function bindResponse(expected: ForecastAdminScope, versionId: string, result: { reviewer: ForecastAdminScope; versionId: string }) {
  if (result.versionId !== versionId || result.reviewer.expectedAccountId !== expected.expectedAccountId
      || result.reviewer.expectedOrganizationId !== expected.expectedOrganizationId) throw new Error("scope");
}
const forbidden = (error: unknown) => (error instanceof Error && error.message === "scope") || (
  error instanceof ApiError && (error.status === 401 || error.status === 403 || error.code === "forecast_reviewer_changed")
);

export function AdminForecastVersionPage() {
  const t = useTranslations("forecastAdmin");
  const versionId = forecastVersionIdSchema.safeParse(useParams().versionId);
  const me = useMe({ revalidateSensitiveView: true });
  const routes = useForecastRoutes();
  const user = !me.isError ? me.data?.user : undefined;
  return (
    <section className="min-w-0 space-y-4 print:hidden">
      <PageTitle title={t("versionTitle")} />
      <header className="flex flex-wrap items-start justify-between gap-2">
        <h1 className="font-heading text-2xl font-semibold">{t("versionTitle")}</h1>
        <Link to={routes.pages} className={cn(buttonVariants({ variant: "outline" }))}>{t("backToImport")}</Link>
      </header>
      {user?.role === routes.role && user.organizationType === "imbc" && versionId.success ? (
        <VersionReview key={JSON.stringify([user.id, user.organizationId, versionId.data])}
          docs={!!me.data?.portalForecastDocuments} scope={{ expectedAccountId: user.id, expectedOrganizationId: user.organizationId }}
          versionId={versionId.data} refreshIdentity={me.refetch} checkingIdentity={me.fetchStatus !== "idle"} />
      ) : me.isPending ? <p role="status">{t("loading")}</p>
        : <Status>{t(versionId.success ? "forbidden" : "invalidVersion")}</Status>}
    </section>
  );
}

function VersionReview({ versionId, scope, refreshIdentity, checkingIdentity,docs }: {
  docs:boolean;
  versionId: string; scope: ForecastAdminScope; refreshIdentity: () => Promise<unknown>; checkingIdentity: boolean;
}) {
  const t = useTranslations("forecastAdmin");
  const format = useFormat();
  const small=useSmallScreen();
  const ids = useId();
  const endpoint = `${useForecastRoutes().api}/versions/${versionId}`;
  const queryKey = ["forecast-admin-version", scope.expectedAccountId, scope.expectedOrganizationId, versionId];
  const [kind, setKind] = useState<"eligible" | "issues">("issues");
  const [cursors, setCursors] = useState<number[]>([1]);
  const [choice, setChoice] = useState<Choice>();
  const updateDraft = useCallback((operationKey: string, draft: ForecastCorrectionDraft | undefined) => {
    setChoice(current => current?.operationKey === operationKey && current.draft !== draft ? { ...current, draft } : current);
  }, []);
  const [reason, setReason] = useState("");
  const [attest, setAttest] = useState<{
    digest: string; currentVersionId: ForecastAdminPreview["expectedCurrentVersionId"]; operationKey: string;
  } | null>(null);
  const preview = useQuery({
    ...privateRead,
    enabled: !checkingIdentity,
    queryKey: [...queryKey, "preview"],
    queryFn: async ({ signal }) => {
      const data = forecastAdminPreviewSchema.parse(await api<unknown>(`${endpoint}/preview?${new URLSearchParams(scope)}`, { signal }));
      bindResponse(scope, versionId, data);
      return data;
    },
  });
  const args = new URLSearchParams({ ...scope, kind, afterRow: String(cursors.at(-1) ?? 1), size: String(pageSize) });
  const rows = useQuery({
    ...privateRead,
    enabled: !checkingIdentity && preview.isSuccess && preview.fetchStatus === "idle",
    queryKey: [...queryKey, "rows", args.toString()],
    queryFn: async ({ signal }) => {
      const data = forecastAdminReviewRowsSchema.parse(await api<unknown>(`${endpoint}/rows?${args}`, { signal }));
      bindResponse(scope, versionId, data);
      if (data.kind !== kind) throw new Error("scope");
      return data;
    },
  });
  const decide = useMutation({
    gcTime: 0,
    mutationFn: async (input: ForecastAdminDecisionInput) => {
      if(window.matchMedia(SMALL_SCREEN_QUERY).matches)throw new Error("Desktop action unavailable");
      const result = forecastRowDecisionReceiptSchema.parse(await api<unknown>(endpoint + "/decisions", { method: "POST", json: input }));
      if (result.versionId !== versionId || result.rowNumber !== input.rowNumber
          || result.decidedBy !== scope.expectedAccountId || result.kind !== input.kind) throw new Error("scope");
      return result;
    },
    onSuccess: async () => {
      setChoice(undefined);
      setReason("");
      setAttest(null);
      await Promise.all([preview.refetch(), rows.refetch()]);
    },
    onError: async error => {
      if (error instanceof ApiError && ["forecast_draft_unavailable", "forecast_issue_row_unavailable"].includes(error.code)) {
        setChoice(undefined);
        setReason("");
        setAttest(null);
        await Promise.all([preview.refetch(), rows.refetch()]);
      }
      if (error instanceof ApiError && ["forecast_resolution_invalid", "forecast_correction_kpved_confirmation_required"].includes(error.code))
        await preview.refetch();
    },
  });
  const publish = useMutation({
    gcTime: 0,
    mutationFn: async (input: ForecastAdminPublishInput) => {
      if(window.matchMedia(SMALL_SCREEN_QUERY).matches)throw new Error("Desktop action unavailable");
      const result = forecastEditionPublicationReceiptSchema.parse(await api<unknown>(endpoint + "/publish", { method: "POST", json: input }));
      if (result.versionId !== versionId || result.publishedBy !== scope.expectedAccountId ||
          result.scopeSha256 !== input.reviewedScopeSha256 ||
          result.previousVersionId !== input.expectedCurrentVersionId) throw new Error("scope");
      return result;
    },
    onSuccess: async () => { setAttest(null); await preview.refetch(); },
    onError: async error => {
      if (error instanceof ApiError && ["forecast_edition_changed", "forecast_draft_unavailable"].includes(error.code)) {
        setAttest(null);
        await Promise.all([preview.refetch(), rows.refetch()]);
      }
    },
  });
  const blocked = [preview.error, rows.error, decide.error, publish.error].some(forbidden);
  useEffect(() => { if (blocked) void refreshIdentity(); }, [blocked, refreshIdentity]);

  const decisionVisible = choice && rows.isSuccess && rows.data.kind === "issues" && rows.fetchStatus === "idle" &&
    rows.data.rows.some(row => row.rowNumber === choice.row.rowNumber && row.decision === null);
  // Keep typed values in memory during revalidation, but never carry them to a different or resolved row.
  if (choice && (blocked || (!checkingIdentity && preview.fetchStatus === "idle" && preview.isSuccess && (
    preview.data.state !== "draft" || (rows.isSuccess && rows.fetchStatus === "idle" && !decisionVisible))))) setChoice(undefined);

  if (blocked) return <Status>{t("forbidden")}</Status>;
  if (checkingIdentity || preview.fetchStatus !== "idle" || preview.isPending) return <p role="status">{t("loading")}</p>;
  if (preview.error instanceof ApiError && preview.error.code === "forecast_version_not_found")
    return <Status>{t("invalidVersion")}</Status>;
  if (!preview.data || preview.isError) return <Status>{t("failed")} <Button variant="outline" onClick={() => void preview.refetch()}>{t("retry")}</Button></Status>;
  const edition = preview.data;
  const isPublished = edition.state !== "draft" || publish.isSuccess;
  const acknowledged = attest?.digest === edition.scopeSha256 && attest.currentVersionId === edition.expectedCurrentVersionId;
  const busy = decide.isPending || publish.isPending;

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!choice || choice.kind === "correct" || !decisionVisible || isPublished || busy || !reason.trim()) return;
    const base: Omit<Extract<ForecastAdminDecisionInput, { kind: "withhold" }>, "kind"> = {
      ...scope, rowNumber: choice.row.rowNumber, operationKey: choice.operationKey,
      reason: reason.trim(), statement: forecastResolutionStatement,
    };
    if (choice.kind === "withhold") decide.mutate({ ...base, kind: "withhold" });
    else if (choice.row.negativeAcceptanceLine) decide.mutate({ ...base, kind: "accept_negative", line: choice.row.negativeAcceptanceLine });
  }

  return (
    <>
      <Card>
        <CardHeader><CardTitle>{t(edition.state === "superseded" ? "supersededEdition" : isPublished ? "published" : "editionSummary", { year: String(edition.horizonEndYear) })}</CardTitle>
          {edition.publishedAt && <p className="text-sm text-muted-foreground">{t("publishedOn", { date: format.dateTime(edition.publishedAt) })}</p>}
        </CardHeader>
        <CardContent>
          <dl className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
            {sectionCounts.map(key => <div key={key}><dt className="text-muted-foreground">{t(key)}</dt><dd className="font-medium">{format.number(edition[key])}</dd></div>)}
          </dl>
        </CardContent>
      </Card>
      <div className="flex flex-wrap gap-2">
        {(["issues", "eligible"] as const).map(tab => (
          <Button key={tab} variant={kind === tab ? "secondary" : "outline"} aria-pressed={kind === tab} disabled={busy}
            onClick={() => { setKind(tab); setCursors([1]); setChoice(undefined); decide.reset(); }}>{t(tab)}</Button>
        ))}
      </div>
      {rows.fetchStatus !== "idle" ? <p role="status">{t("loading")}</p>
        : rows.isError ? <Status>{t("failed")} <Button variant="outline" onClick={() => void rows.refetch()}>{t("retry")}</Button></Status>
        : rows.data?.kind === "eligible" ? <EligiblePage data={rows.data} edition={edition} />
        : rows.data?.kind === "issues" ? <IssuePage data={rows.data} disabled={isPublished || busy}
          choose={(row, action) => { setChoice({ row, kind: action, operationKey: crypto.randomUUID() }); setReason(""); decide.reset(); }} /> : null}
      {rows.data && rows.fetchStatus === "idle" && (cursors.length > 1 || rows.data.nextAfterRow !== null) && (
        <nav className="flex flex-wrap gap-2" aria-label={t("rowPages")}>
          <Button variant="outline" disabled={busy || cursors.length === 1} onClick={() => {
            setCursors(values => values.slice(0, -1)); setChoice(undefined);
          }}>{t("previous")}</Button>
          <Button variant="outline" disabled={busy || rows.data.nextAfterRow === null} onClick={() => {
            const next = rows.data?.nextAfterRow;
            if (next !== null && next !== undefined) { setCursors(values => [...values, next]); setChoice(undefined); }
          }}>{t("next")}</Button>
        </nav>
      )}
      {!small&&decisionVisible && !isPublished && (
        <Card>
          <CardHeader><CardTitle>{t("rowDecision", { row: format.number(choice.row.rowNumber) })}</CardTitle></CardHeader>
          <CardContent>
            {choice.kind === "correct" ? <ForecastCorrection key={choice.operationKey} endpoint={endpoint} scope={scope}
              row={choice.row.rowNumber} versionId={versionId} busy={busy} refreshIdentity={refreshIdentity}
              operationKey={choice.operationKey} draft={choice.draft} updateDraft={updateDraft}
              cancel={() => setChoice(undefined)} save={(line, explanation, confirmedClearKpved) => {
                if (!decisionVisible || isPublished || busy) return;
                decide.mutate({ ...scope, rowNumber: choice.row.rowNumber, operationKey: choice.operationKey,
                  kind: "correct", statement: forecastResolutionStatement, reason: explanation, line,
                  ...(confirmedClearKpved ? { confirmedClearKpved } : {}) });
              }} /> : <form className="space-y-3" onSubmit={save}>
              <p className="text-sm">{t(choice.kind === "withhold" ? "withholdHelp" : "acceptNegativeHelp")}</p>
              <Label htmlFor={`${ids}-reason`}>{t("decisionReason")}</Label>
              <Input id={`${ids}-reason`} maxLength={1000} required disabled={busy} value={reason} onChange={event => setReason(event.target.value)} />
              <div className="flex gap-2">
                <Button type="submit" disabled={busy || !reason.trim()}>{t("saveDecision")}</Button>
                <Button variant="outline" type="button" disabled={busy} onClick={() => setChoice(undefined)}>{t("cancel")}</Button>
              </div>
            </form>}
          </CardContent>
        </Card>
      )}
      {decide.isError && <Status>{t(decide.error instanceof ApiError && decide.error.code === "forecast_correction_kpved_confirmation_required"
        ? "confirmOriginalKpved" : "failed")}</Status>}
      {docs&&<ForecastEditionDesk scope={scope} version={versionId} readOnly={isPublished} afterPublish={()=>void preview.refetch()}/>}
      {!docs&&!small&&!isPublished && (
        <Card>
          <CardHeader><CardTitle>{t("publishTitle")}</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div className="flex items-start gap-2">
              <Checkbox id={`${ids}-publish`} checked={acknowledged} disabled={busy || edition.eligibleRows === 0}
                onCheckedChange={checked => setAttest(checked ? { digest: edition.scopeSha256,
                  currentVersionId: edition.expectedCurrentVersionId, operationKey: crypto.randomUUID() } : null)} />
              <Label htmlFor={`${ids}-publish`} className="leading-normal">{t("publishAttestation")}</Label>
            </div>
            <Button disabled={!acknowledged || busy || edition.eligibleRows === 0} onClick={() => {
              if (attest && acknowledged) publish.mutate({ ...scope, operationKey: attest.operationKey,
                expectedCurrentVersionId: attest.currentVersionId, reviewedScopeSha256: attest.digest,
                statement: forecastPublicationStatement });
            }}>{t("publishVersion")}</Button>
            {publish.isError && <Status>{t(publish.error instanceof ApiError && publish.error.code === "forecast_edition_changed" ? "staleReview" : "failed")}</Status>}
          </CardContent>
        </Card>
      )}
    </>
  );
}

function EligiblePage({ data, edition }: { data: Extract<ForecastAdminReviewRows, { kind: "eligible" }>; edition: ForecastAdminPreview }) {
  const t = useTranslations("forecastAdmin");
  const format = useFormat();
  const locale = useLocale(),small=useSmallScreen();
  function label(id: string | null) {
    const item = id ? edition.classificationLabels[id] : undefined;
    const translation = locale === "en" || locale === "ru" || locale === "kk" ? item?.names[locale] : undefined;
    return item ? translation || item.names.kk || item.names.ru || item.names.en || item.code : "—";
  }
  if (!data.rows.length) return <p role="status">{t("noRows")}</p>;
  if(small)return <MobileCardList label={t('eligible')}>{data.rows.map(r=><MobileRowCard key={r.rowNumber} title={r.description} fields={[{label:t('row'),value:format.number(r.rowNumber)},{label:t('tnVed'),value:r.tnVedCode},{label:t('forecast_commodity'),value:label(r.commodityId)},{label:t('forecast_subcommodity'),value:r.subcommodityName??label(r.subcommodityId)},{label:t('unit'),value:label(r.unitId)},{label:t('quantity'),value:format.decimal(r.totalQuantity)}]}/>)}</MobileCardList>;
  const cols = ["row", "itemDescription", "tnVed", "forecast_commodity", "forecast_subcommodity", "unit", "quantity"] as const;
  return (
    <Table aria-label={t("eligible")}>
      <TableHeader><TableRow>{cols.map(key => <TableHead key={key} scope="col">{t(key)}</TableHead>)}</TableRow></TableHeader>
      <TableBody>{data.rows.map(row => (
        <TableRow key={row.rowNumber}>
          <TableCell>{format.number(row.rowNumber)}</TableCell>
          <TableCell className="max-w-72 whitespace-normal break-words">{row.description}</TableCell>
          <TableCell>{row.tnVedCode}</TableCell><TableCell>{label(row.commodityId)}</TableCell>
          {/* Решение IMBC 01.12.2026: подкатегория книги — текст строки. */}
          <TableCell>{row.subcommodityName ?? label(row.subcommodityId)}</TableCell><TableCell>{label(row.unitId)}</TableCell>
          <TableCell>{format.decimal(row.totalQuantity)}</TableCell>
        </TableRow>
      ))}</TableBody>
    </Table>
  );
}

function IssuePage({ data, disabled, choose }: { data: Extract<ForecastAdminReviewRows, { kind: "issues" }>;
  disabled: boolean; choose: (row: IssueRow, action: Choice["kind"]) => void;
}) {
  const t = useTranslations("forecastAdmin");
  const format = useFormat(),small=useSmallScreen();
  if (!data.rows.length) return <p role="status">{t("noRows")}</p>;
  if (small) return (
    <MobileCardList label={t("issues")}>{data.rows.map(row => (
      <MobileRowCard key={row.rowNumber} title={t("row") + " " + format.number(row.rowNumber)} fields={[
        ...row.issues.map(issue => ({
          label: t(`fields.${issue.field}`),
          value: <>{t(`problems.${issue.problem}`)}{issue.sourceCell?.value && <> · <span>{issue.sourceCell.value}</span></>}</>,
        })),
        { label: t("decision"), value: row.decision && t(`decisions.${row.decision}`) },
      ]}/>
    ))}</MobileCardList>
  );
  return (
    <Table aria-label={t("issues")}>
      <TableHeader><TableRow>{(["row", "reportedProblems", "decision"] as const).map(key => <TableHead key={key} scope="col">{t(key)}</TableHead>)}</TableRow></TableHeader>
      <TableBody>{data.rows.map(row => (
        <TableRow key={row.rowNumber}>
          <TableCell>{format.number(row.rowNumber)}</TableCell>
          <TableCell className="max-w-md whitespace-normal break-words">
            <ul className="space-y-1">{row.issues.map((issue, index) => (
              <li key={`${issue.field}:${issue.problem}:${index}`}>
                {t(`fields.${issue.field}`)}: {t(`problems.${issue.problem}`)}
                {issue.sourceCell?.value && <span className="ml-2 text-muted-foreground">{issue.sourceCell.value}</span>}
              </li>
            ))}</ul>
          </TableCell>
          <TableCell>
            {row.decision ? t(`decisions.${row.decision}`) : (
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" disabled={disabled} onClick={() => choose(row, "correct")}>{t("correct")}</Button>
                <Button size="sm" variant="outline" disabled={disabled} onClick={() => choose(row, "withhold")}>{t("withhold")}</Button>
                {row.negativeAcceptanceLine && <Button size="sm" variant="outline" disabled={disabled}
                  onClick={() => choose(row, "accept_negative")}>{t("acceptNegative")}</Button>}
              </div>
            )}
          </TableCell>
        </TableRow>
      ))}</TableBody>
    </Table>
  );
}

function Status({ children }: { children: React.ReactNode }) {
  return <Alert><AlertDescription className="space-y-2">{children}</AlertDescription></Alert>;
}
