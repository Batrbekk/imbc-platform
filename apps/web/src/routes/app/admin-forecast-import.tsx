import {MobileCardList,MobileRowCard} from '@/portal/ui/mobile-cards';
import {AdminContentFrame} from '@/features/admin-portal/content-frame';
import {PortalPageTitle} from '@/portal/ui/page-title';
import {Panel} from '@/portal/ui/panel';
import {Button as PortalButton} from '@/portal/ui/button';
import {SMALL_SCREEN_QUERY,useSmallScreen} from '@/portal/ui/use-small-screen';
import {
  forecastIntakeAliasBytes, forecastIntakeAliasesSchema, forecastIntakeApprovalReceiptSchema,
  forecastAdminVersionsSchema, forecastIntakeReviewSchema, forecastIntakeStageReceiptSchema, forecastPreparationStatement,
  MAX_FILE_BYTES, type ForecastIntakeAliases, type ForecastIntakeReview, type ForecastIntakeStageReceipt,
} from "@imbc/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { cn } from "cn";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { useLocale, useTranslations } from "use-intl";

import { PageTitle } from "@/components/app/page-title";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useFormat } from "@/i18n/format";
import { api, ApiError } from "@/lib/api";
import { useMe } from "@/lib/session";

const endpoint = "/v1/admin/forecast/intake";
export type ForecastAdminScope = { expectedAccountId: string; expectedOrganizationId: string };
type Source = { workbook: File; aliases: ForecastIntakeAliases; horizonEndYear: number };
type Review = { source: Source; data: ForecastIntakeReview };
const matchingScope = (expected: ForecastAdminScope, actual: ForecastAdminScope) =>
  expected.expectedAccountId === actual.expectedAccountId && expected.expectedOrganizationId === actual.expectedOrganizationId;
const versionsKey = (scope: ForecastAdminScope) => ["forecast-admin-versions", scope.expectedAccountId, scope.expectedOrganizationId] as const;

export function AdminForecastImportPage() {
  const t=useTranslations("forecastAdmin"), c=useTranslations("adminContent"), small=useSmallScreen();
  const [opening,setOpening]=useState(false);
  const me = useMe({ revalidateSensitiveView: true });
  const user = me.isError ? null : me.data?.user;
  const scope = user?.role === "administrator" && user.organizationType === "imbc"
    ? { expectedAccountId: user.id, expectedOrganizationId: user.organizationId } : null;
  return (
    <AdminContentFrame current="forecast">
      <div className="space-y-4" data-publication="forecast">
        <PageTitle title={c('title')}/>
        <PortalPageTitle title={c('forecast')} subtitle={t('description')} actions={scope&&!small?<PortalButton primary icon="plus" label={c('importVersion')} onClick={()=>setOpening(true)}/>:undefined}/>
        {scope?<div key={JSON.stringify(scope)} className="space-y-4">
          <VersionsList scope={scope} refresh={me.refetch} checkingIdentity={me.fetchStatus!=="idle"}/>
          {opening&&!small&&<Panel open title={c('importVersion')} icon="file-xls" onClose={()=>setOpening(false)}>
            <ImportForm scope={scope} refresh={me.refetch} checkingIdentity={me.fetchStatus!=="idle"}/>
          </Panel>}
        </div>:me.isPending?<p role="status">{t('loading')}</p>:<Status>{t('forbidden')}</Status>}
      </div>
    </AdminContentFrame>
  );
}

function multipart(source: Source, scope: ForecastAdminScope, extra: Record<string, unknown> = {}) {
  const form = new FormData();
  form.set("file", source.workbook);
  form.set("input", JSON.stringify({ ...scope, ...extra, approvedAliases: source.aliases, horizonEndYear: source.horizonEndYear }));
  return form;
}

function ImportForm({ scope, refresh, checkingIdentity }: { scope: ForecastAdminScope; refresh: () => Promise<unknown>; checkingIdentity: boolean }) {
  const t = useTranslations("forecastAdmin");
  const queryClient = useQueryClient();
  const ids = useId();
  const [workbook, setWorkbook] = useState<File>();
  const [mapping, setMapping] = useState<File>();
  const [horizon, setHorizon] = useState("2031");
  const [review, setReview] = useState<Review>();
  const [acknowledged, setAcknowledged] = useState(false);
  const [staged, setStaged] = useState<ForecastIntakeStageReceipt>();
  const [problem, setProblem] = useState("");
  const [forbidden, setForbidden] = useState(false);
  const mounted = useRef(true);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      pending.current?.abort();
    };
  }, []);
  const reviewMutation = useMutation({
    gcTime: 0,
    mutationFn: async ({ source, signal }: { source: Source; signal: AbortSignal }) => {
      if (signal.aborted || window.matchMedia(SMALL_SCREEN_QUERY).matches) throw new Error("review unavailable");
      const data = forecastIntakeReviewSchema.parse(await api<unknown>(`${endpoint}/review`, {
        method: "POST", body: multipart(source, scope), signal,
      }));
      if (!matchingScope(scope, data.reviewer)) throw new Error("scope");
      return data;
    },
  });
  const stageMutation = useMutation({
    gcTime: 0,
    mutationFn: async ({ choice, signal }: { choice: Review; signal: AbortSignal }) => {
      const { source, data } = choice;
      if (signal.aborted || window.matchMedia(SMALL_SCREEN_QUERY).matches) throw new Error("review unavailable");
      const approval = forecastIntakeApprovalReceiptSchema.parse(await api<unknown>(`${endpoint}/approve`, {
        method: "POST",
        body: multipart(source, scope, {
          statement: forecastPreparationStatement,
          reviewedSourceSha256: data.sourceSha256,
          reviewedReferenceSha256: data.referenceSha256,
        }),
        signal,
      }));
      if (!matchingScope(scope, approval.reviewer)) throw new Error("scope");
      if (approval.approvedBy !== scope.expectedAccountId || approval.sourceSha256 !== data.sourceSha256
          || approval.referenceSha256 !== data.referenceSha256 || approval.horizonEndYear !== source.horizonEndYear)
        throw new Error("receipt");
      if (signal.aborted || window.matchMedia(SMALL_SCREEN_QUERY).matches) throw new Error("review unavailable");
      const receipt = forecastIntakeStageReceiptSchema.parse(await api<unknown>(`${endpoint}/stage`, {
        method: "POST", body: multipart(source, scope, { preparationApprovalId: approval.approvalId }), signal,
      }));
      if (!matchingScope(scope, receipt.reviewer)) throw new Error("scope");
      if (receipt.importedBy !== scope.expectedAccountId || receipt.preparationApprovalId !== approval.approvalId
          || receipt.sourceSha256 !== data.sourceSha256 || receipt.horizonEndYear !== source.horizonEndYear)
        throw new Error("receipt");
      return receipt;
    },
  });
  const [readingMapping, setReadingMapping] = useState(false);
  const busy = readingMapping || reviewMutation.isPending || stageMutation.isPending;

  function clearReview() {
    setReview(undefined);
    setAcknowledged(false);
    setProblem("");
  }

  function explain(error: unknown) {
    if (!mounted.current) return;
    if ((error instanceof Error && error.message === "scope") || (error instanceof ApiError &&
        (error.status === 401 || error.status === 403 || error.code === "forecast_reviewer_changed"))) {
      clearReview();
      setForbidden(true);
      void refresh();
      return;
    }
    if (error instanceof ApiError &&
        ["forecast_reference_changed", "forecast_preparation_mismatch", "forecast_preparation_required"].includes(error.code)) {
      clearReview();
      setProblem(t("staleReview"));
      return;
    }
    if (error instanceof ApiError && (error.status === 400 || error.status === 413 || error.status === 415)) {
      setProblem(t(error.code === "forecast_reference_invalid" ? "invalidMapping" : "invalidWorkbook"));
      return;
    }
    setProblem(t("failed"));
  }

  async function requestReview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (checkingIdentity || pending.current) return;
    clearReview();
    const horizonEndYear = Number(horizon);
    if (!workbook || workbook.size === 0 || workbook.size > MAX_FILE_BYTES || !/^[0-9]{4}$/.test(horizon) ||
        horizonEndYear < 1000) {
      setProblem(t("invalidWorkbook"));
      return;
    }
    if (!mapping || mapping.size === 0 || mapping.size > forecastIntakeAliasBytes) {
      setProblem(t("invalidMapping"));
      return;
    }
    const operation = new AbortController();
    pending.current = operation;
    setReadingMapping(true);
    try {
      let raw: unknown;
      try {
        raw = JSON.parse(await mapping.text());
      } catch {
        if (mounted.current && !operation.signal.aborted) setProblem(t("invalidMapping"));
        return;
      }
      if (operation.signal.aborted) return;
      const aliases = forecastIntakeAliasesSchema.safeParse(raw);
      if (!aliases.success) {
        setProblem(t("invalidMapping"));
        return;
      }
      const source = { workbook, aliases: aliases.data, horizonEndYear };
      const data = await reviewMutation.mutateAsync({ source, signal: operation.signal });
      if (mounted.current && !operation.signal.aborted) setReview({ source, data });
    } catch (error) {
      if (!operation.signal.aborted) explain(error);
    } finally {
      pending.current = null;
      if (mounted.current && !operation.signal.aborted) {
        setReadingMapping(false);
        reviewMutation.reset();
      }
    }
  }

  async function submitDraft() {
    if (checkingIdentity || !review || !acknowledged || pending.current) return;
    const operation = new AbortController();
    pending.current = operation;
    setProblem("");
    try {
      const result = await stageMutation.mutateAsync({ choice: review, signal: operation.signal });
      if (mounted.current && !operation.signal.aborted) {
        setStaged(result);
        void queryClient.invalidateQueries({ queryKey: versionsKey(scope) });
        clearReview();
        setWorkbook(undefined);
        setMapping(undefined);
      }
    } catch (error) {
      if (!operation.signal.aborted) explain(error);
    } finally {
      pending.current = null;
      if (mounted.current && !operation.signal.aborted) stageMutation.reset();
    }
  }

  if (forbidden) return <Status>{t("forbidden")}</Status>;
  if (checkingIdentity) return null;
  return staged ? (
    <Card>
      <CardHeader><CardTitle>{t("draftSaved")}</CardTitle><CardDescription>{t("draftNotPublished")}</CardDescription></CardHeader>
      <CardContent className="flex flex-wrap gap-2">
        <Link className={cn(buttonVariants())} to={`/admin/forecast/${staged.versionId}`}>{t("openDraft")}</Link>
        <Button variant="outline" onClick={() => setStaged(undefined)}>{t("another")}</Button>
      </CardContent>
    </Card>
  ) : (
    <>
      <Card>
        <CardHeader><CardTitle>{t("sourceTitle")}</CardTitle><CardDescription>{t("sourceHelp")}</CardDescription></CardHeader>
        <CardContent>
          <form className="space-y-4" onSubmit={requestReview}>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="min-w-0 space-y-2">
                <Label htmlFor={`${ids}-book`}>{t("book")}</Label>
                <Input id={`${ids}-book`} type="file" accept=".xlsx" required={!workbook} disabled={busy}
                  className={workbook ? "text-transparent" : undefined} onChange={event => {
                  clearReview(); setWorkbook(event.target.files?.[0]);
                }} />
                {workbook && <p className="text-sm text-muted-foreground wrap-anywhere">{workbook.name}</p>}
              </div>
              <div className="min-w-0 space-y-2">
                <Label htmlFor={`${ids}-mappings`}>{t("mapping")}</Label>
                <Input id={`${ids}-mappings`} type="file" accept="application/json,.json" required={!mapping} disabled={busy}
                  className={mapping ? "text-transparent" : undefined} onChange={event => {
                  clearReview(); setMapping(event.target.files?.[0]);
                }} />
                {mapping && <p className="text-sm text-muted-foreground wrap-anywhere">{mapping.name}</p>}
              </div>
              <div className="space-y-2">
                <Label htmlFor={`${ids}-horizon`}>{t("horizon")}</Label>
                <Input id={`${ids}-horizon`} value={horizon} inputMode="numeric" pattern="[0-9]{4}" maxLength={4}
                  required disabled={busy} onChange={event => { clearReview(); setHorizon(event.target.value); }} />
              </div>
            </div>
            <Button type="submit" disabled={busy}>{t("reviewBook")}</Button>
          </form>
        </CardContent>
      </Card>
      {busy && <p role="status">{t("loading")}</p>}
      {problem && <Status>{problem}</Status>}
      {review && (
        <Card>
          <CardHeader><CardTitle>{t("summary")}</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            <IntakeSummary data={review.data} />
            <div className="flex items-start gap-2">
              <Checkbox id={`${ids}-attest`} checked={acknowledged} disabled={busy} onCheckedChange={setAcknowledged} />
              <Label htmlFor={`${ids}-attest`} className="leading-normal">{t("attestation")}</Label>
            </div>
            <Button disabled={!acknowledged || busy} onClick={() => void submitDraft()}>{t("saveDraft")}</Button>
          </CardContent>
        </Card>
      )}
    </>
  );
}

function VersionsList({ scope, refresh, checkingIdentity }: { scope: ForecastAdminScope; refresh: () => Promise<unknown>; checkingIdentity: boolean }) {
  const t = useTranslations("forecastAdmin");
  const format = useFormat();
  const small=useSmallScreen();
  const [pages, setPages] = useState<string[]>([]);
  const before = pages.at(-1);
  const versions = useQuery({
    queryKey: [...versionsKey(scope), before], retry: false, gcTime: 0,
    enabled: !checkingIdentity,
    refetchOnMount: "always", refetchOnWindowFocus: "always", refetchOnReconnect: "always",
    queryFn: async ({ signal }) => {
      const search = new URLSearchParams({ ...scope, ...(before ? { before } : {}) });
      const page = forecastAdminVersionsSchema.parse(await api<unknown>(`/v1/admin/forecast/versions?${search}`, { signal }));
      if (!matchingScope(scope, page.reviewer)) throw new Error("scope");
      return page;
    },
  });
  const error = versions.error;
  const unauthorized = (error instanceof Error && error.message === "scope") || (error instanceof ApiError &&
    (error.status === 401 || error.status === 403 || error.code === "forecast_reviewer_changed"));
  useEffect(() => { if (unauthorized) void refresh(); }, [unauthorized, refresh]);
  return (
    <Card>
      <CardHeader><CardTitle>{t("savedEditions")}</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        {checkingIdentity || versions.fetchStatus !== "idle" || versions.isPending ? <p role="status">{t("loading")}</p>
          : unauthorized ? <Status>{t("forbidden")}</Status>
          : versions.isError || !versions.data ? <Status>{t("failed")} <Button variant="outline" onClick={() => void versions.refetch()}>{t("retry")}</Button></Status>
          : <>
            {versions.data.rows.length && small ? <div className="imbc-card" data-cabinet-result="admin-forecast-versions"><MobileCardList label={t('savedEditions')}>{versions.data.rows.map(r=><MobileRowCard key={r.id} title={t('viewEdition',{year:String(r.horizonEndYear),date:format.dateTime(r.importedAt)})} open={{to:'/admin/forecast/'+r.id,fa:'pub-history-view',fv:r.id}} fields={[{label:t('editionState'),value:t('versionStates.'+r.state)},{label:t('sourceRows'),value:format.number(r.sourceRows)}]}/>)}</MobileCardList></div> : versions.data.rows.length ? <Table data-cabinet-result="admin-forecast-versions" aria-label={t("savedEditions")}>
              <TableHeader><TableRow>
                {(["horizon", "editionState", "importedAt", "sourceRows", "editionActions"] as const)
                  .map(key => <TableHead scope="col" key={key}>{t(key)}</TableHead>)}
              </TableRow></TableHeader>
              <TableBody>{versions.data.rows.map(entry => (
                <TableRow key={entry.id}>
                  <TableCell>{entry.horizonEndYear}</TableCell><TableCell>{t(`versionStates.${entry.state}`)}</TableCell>
                  <TableCell>{format.dateTime(entry.importedAt)}</TableCell><TableCell>{format.number(entry.sourceRows)}</TableCell>
                  <TableCell><Link to={`/admin/forecast/${entry.id}`} className={cn(buttonVariants({ size: "sm", variant: "outline" }))}
                    aria-label={t("viewEdition", { year: String(entry.horizonEndYear), date: format.dateTime(entry.importedAt) })}>{t("openEdition")}</Link></TableCell>
                </TableRow>
              ))}</TableBody>
            </Table> : <p data-cabinet-result="admin-forecast-versions" role="status">{t("noEditions")}</p>}
            {(before || versions.data.nextBefore) && <nav aria-label={t("savedEditionPages")} className="flex flex-wrap gap-2">
              <Button variant="outline" disabled={!before} onClick={() => setPages(previous => previous.slice(0, -1))}>{t("previous")}</Button>
              <Button variant="outline" disabled={!versions.data.nextBefore} onClick={() => {
                const next = versions.data?.nextBefore;
                if (next) setPages(previous => [...previous, next]);
              }}>{t("next")}</Button>
            </nav>}
          </>}
      </CardContent>
    </Card>
  );
}

function IntakeSummary({ data }: { data: ForecastIntakeReview }) {
  const t = useTranslations("forecastAdmin");
  const format = useFormat();
  const locale = useLocale();
  const [page, setPage] = useState(0);
  const next = (page + 1) * 25;
  const counts = ["sourceRows", "draftRows", "withheldRows", "issueCount"] as const;
  return (
    <>
      <dl className="grid gap-3 sm:grid-cols-4">
        {counts.map(key => <div key={key}><dt className="text-muted-foreground">{t(key)}</dt><dd className="font-medium">{format.number(data[key])}</dd></div>)}
      </dl>
      {data.classificationLabels.length > 0 && (
        <Table aria-label={t("approvedLabels")}>
          <TableHeader><TableRow><TableHead scope="col">{t("dictionary")}</TableHead><TableHead scope="col">{t("label")}</TableHead></TableRow></TableHeader>
          <TableBody>
            {data.classificationLabels.slice(page * 25, next).map(item => (
              <TableRow key={item.id}>
                <TableCell>{t(item.dictionary)}</TableCell>
                <TableCell className="max-w-80 whitespace-normal break-words">
                  {item.names[locale as keyof typeof item.names] || item.names.kk || item.names.ru || item.names.en || item.code}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {data.classificationLabels.length > 25 && (
        <nav aria-label={t("approvedLabels")} className="flex flex-wrap items-center gap-2">
          <Button variant="outline" disabled={page === 0} onClick={() => setPage(value => value - 1)}>{t("previous")}</Button>
          <span aria-live="polite">{t("page", { page: format.number(page + 1) })}</span>
          <Button variant="outline" disabled={next >= data.classificationLabels.length} onClick={() => setPage(value => value + 1)}>{t("next")}</Button>
        </nav>
      )}
    </>
  );
}

function Status({ children }: { children: React.ReactNode }) {
  return <Alert><AlertDescription>{children}</AlertDescription></Alert>;
}
