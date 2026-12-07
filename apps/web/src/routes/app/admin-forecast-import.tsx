import {FilePicker, PickedFile} from '@/portal/ui/file-picker';
import {Field,inputClass} from '@/portal/ui/field';
import {Disclosure} from '@/portal/ui/disclosure';
import {Icon} from '@/portal/ui/icon';
import {ForecastAdminHome,ForecastEditionDesk} from '@/features/forecast/edition-admin';
import {fh,useForecastRoutes} from '@/features/forecast/publication-session';
import {StaffForecastPage} from './manufacturer-forecast';
import {MobileCardList,MobileRowCard} from '@/portal/ui/mobile-cards';
import {DataTable} from '@/portal/ui/data-table';
import {RowMenu} from '@/portal/ui/row-menu';

import {PortalPageTitle} from '@/portal/ui/page-title';
import {Panel} from '@/portal/ui/panel';
import {Button as PortalButton} from '@/portal/ui/button';
import {SMALL_SCREEN_QUERY,useSmallScreen} from '@/portal/ui/use-small-screen';
import {
  can, forecastBookReferencesSchema, type ForecastBookReferences,
  forecastIntakeAliasBytes, forecastIntakeAliasesSchema, forecastIntakeApprovalReceiptSchema,
  forecastAdminVersionsSchema, forecastIntakeReviewSchema, forecastIntakeStageReceiptSchema, forecastPreparationStatement,
  MAX_FILE_BYTES, type ForecastIntakeAliases, type ForecastIntakeReview, type ForecastIntakeStageReceipt,
} from "@imbc/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { cn } from "cn";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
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

export type ForecastAdminScope = { expectedAccountId: string; expectedOrganizationId: string };
type Source = { workbook: File; aliases: ForecastIntakeAliases; horizonEndYear: number };
type Review = { source: Source; data: ForecastIntakeReview; references?: ForecastBookReferences };
const matchingScope = (expected: ForecastAdminScope, actual: ForecastAdminScope) =>
  expected.expectedAccountId === actual.expectedAccountId && expected.expectedOrganizationId === actual.expectedOrganizationId;
const versionsKey = (scope: ForecastAdminScope) => ["forecast-admin-versions", scope.expectedAccountId, scope.expectedOrganizationId] as const;

export function AdminForecastImportPage() {
  const t=useTranslations("forecastAdmin"), c=useTranslations("adminContent"), specialist=useTranslations("expertPublication"), small=useSmallScreen();
  const [openedFor,openFor]=useState<string|null>(null);
  const me = useMe({ revalidateSensitiveView: true });
  const routes = useForecastRoutes();
  const user = me.isError ? null : me.data?.user;
  // P1-10: the SME on `/imbc/forecast/publication`, the IMBC administrator in «Контент» → «Прогноз спроса».
  const scope = user?.role === routes.role && user.organizationType === "imbc" && can(user.role, routes.role === "expert" ? "forecast.publish" : "forecast.manage", "f_forecast")
    ? { expectedAccountId: user.id, expectedOrganizationId: user.organizationId } : null;
  const currentScope = scope && !small ? scope.expectedAccountId + ":" + scope.expectedOrganizationId : null;
  const opening = openedFor !== null && openedFor === currentScope;
  if (openedFor !== null && openedFor !== currentScope) openFor(null);
  const setOpening = (next:boolean) => openFor(next ? currentScope : null);
  if(scope&&me.data?.portalForecastDocuments)return <><div key={JSON.stringify(scope)}><PageTitle title={c('forecast')}/><ForecastAdminHome scope={scope} openImport={()=>setOpening(true)} registry={<VersionsList prepared scope={scope} refresh={me.refetch} checkingIdentity={me.fetchStatus!=="idle"}/>}><StaffForecastPage embedded/></ForecastAdminHome>{opening&&!small&&<ImportForm scope={scope} portalClose={()=>setOpening(false)} refresh={me.refetch} checkingIdentity={me.fetchStatus!=="idle"}/>}</div></>;
  return (
    <>
      <div className="space-y-4" data-publication="forecast">
        <PageTitle title={c('forecast')}/>
        <PortalPageTitle title={c('forecast')} subtitle={t('description')} actions={scope&&!small?<PortalButton primary icon="plus" label={routes.role==="expert" ? specialist("workbook") : c('importVersion')} onClick={()=>setOpening(true)}/>:undefined}/>
        {scope?<div key={JSON.stringify(scope)} className="space-y-4">
          <VersionsList scope={scope} refresh={me.refetch} checkingIdentity={me.fetchStatus!=="idle"}/>
          {opening&&!small&&(routes.role==="expert" ?
            <ImportForm scope={scope} portalClose={()=>setOpening(false)} refresh={me.refetch} checkingIdentity={me.fetchStatus!=="idle"}/> :
            <Panel open title={c('importVersion')} icon="file-xls" onClose={()=>setOpening(false)}>
            <ImportForm scope={scope} refresh={me.refetch} checkingIdentity={me.fetchStatus!=="idle"}/>
          </Panel>)}
        </div>:me.isPending?<p role="status">{t('loading')}</p>:<Status>{t('forbidden')}</Status>}
      </div>
    </>
  );
}

function multipart(source: Source, scope: ForecastAdminScope, extra: Record<string, unknown> = {}) {
  const form = new FormData();
  form.set("file", source.workbook);
  form.set("input", JSON.stringify({ ...scope, ...extra, approvedAliases: source.aliases, horizonEndYear: source.horizonEndYear }));
  return form;
}

export function ImportForm({ scope, refresh, checkingIdentity, portalClose }: { portalClose?:()=>void; scope: ForecastAdminScope; refresh: () => Promise<unknown>; checkingIdentity: boolean }) {
  const t = useTranslations("forecastAdmin");
  const p = useTranslations("portalForecastEditions");
  const routes = useForecastRoutes(), endpoint = routes.api + "/intake";
  const expertUpload = !!portalClose && routes.role === "expert";
  const specialist = useTranslations("expertPublication");
  const fmt=useFormat();
  const u=useTranslations("portal.ui");
  const [title,setTitle]=useState(""),[notes,setNotes]=useState("");
  const [publishSlot,setPublishSlot]=useState<HTMLDivElement|null>(null);
  const queryClient = useQueryClient();
  const ids = useId();
  const [workbook, setWorkbook] = useState<File>();
  const [mapping, setMapping] = useState<File>();
  const [horizon, setHorizon] = useState(portalClose?"":"2031");
  const [review, setReview] = useState<Review>();
  const [acknowledged, setAcknowledged] = useState(false);
  const [staged, setStaged] = useState<ForecastIntakeStageReceipt>();
  // A-22: «Отменить импорт» on step 3 — asked once, then the server discards exactly this prepared book.
  const [cancelling, setCancelling] = useState<"ask" | "busy" | null>(null);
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
  // FC-10, решение IMBC 01.12.2026: справочники утверждённой книги заводятся из неё самой.
  const referencesMutation = useMutation({
    gcTime: 0,
    mutationFn: async ({ workbook, horizonEndYear, signal }: { workbook: File; horizonEndYear?: number; signal: AbortSignal }) => {
      if (signal.aborted || window.matchMedia(SMALL_SCREEN_QUERY).matches) throw new Error("review unavailable");
      const form = new FormData();
      form.set("file", workbook);
      form.set("input", JSON.stringify({ ...scope, horizonEndYear }));
      const data = forecastBookReferencesSchema.parse(await api<unknown>(`${endpoint}/references`, { method: "POST", body: form, signal }));
      if (!matchingScope(scope, data.reviewer) || (horizonEndYear !== undefined && data.horizonEndYear !== horizonEndYear)) throw new Error("scope");
      return data;
    },
  });
  const reviewMutation = useMutation({
    gcTime: 0,
    mutationFn: async ({ source, signal }: { source: Source; signal: AbortSignal }) => {
      if (signal.aborted || window.matchMedia(SMALL_SCREEN_QUERY).matches) throw new Error("review unavailable");
      const data = forecastIntakeReviewSchema.parse(await api<unknown>(`${endpoint}/review`, {
        method: "POST", ...(portalClose?{headers:{"x-imbc-forecast-preview":"1"}}:{}), body: multipart(source, scope), signal,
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
  const busy = readingMapping || referencesMutation.isPending || reviewMutation.isPending || stageMutation.isPending;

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
    if ((error instanceof Error && error.message === "receipt") || (error instanceof ApiError &&
        ["forecast_reference_changed", "forecast_preparation_mismatch", "forecast_preparation_required"].includes(error.code))) {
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
    if(portalClose&&!expertUpload&&!title.trim()){setProblem(p("needTitle"));return;}
    const horizonEndYear = expertUpload ? undefined : Number(horizon);
    if (!workbook || workbook.size === 0 || workbook.size > MAX_FILE_BYTES || (expertUpload && !/\.xlsx$/i.test(workbook.name)) ||
        (horizonEndYear !== undefined && !/^[1-9][0-9]{3}$/.test(horizon))) {
      setProblem(t("invalidWorkbook"));
      return;
    }
    // A mapping file is needed only for a book of the earlier consolidated format.
    if (mapping && (mapping.size === 0 || mapping.size > forecastIntakeAliasBytes)) {
      setProblem(t("invalidMapping"));
      return;
    }
    const operation = new AbortController();
    pending.current = operation;
    setReadingMapping(true);
    try {
      let aliases: ForecastIntakeAliases;
      let references: ForecastBookReferences | undefined;
      if (mapping) {
        let raw: unknown;
        try {
          raw = JSON.parse(await mapping.text());
        } catch {
          if (mounted.current && !operation.signal.aborted) setProblem(t("invalidMapping"));
          return;
        }
        if (operation.signal.aborted) return;
        const parsed = forecastIntakeAliasesSchema.safeParse(raw);
        if (!parsed.success) {
          setProblem(t("invalidMapping"));
          return;
        }
        aliases = parsed.data;
      } else {
        references = await referencesMutation.mutateAsync({ workbook, horizonEndYear, signal: operation.signal });
        aliases = references.approvedAliases;
      }
      if (operation.signal.aborted) return;
      const year = references?.horizonEndYear ?? horizonEndYear;
      if (year === undefined) throw new Error("Invalid workbook horizon");
      const source = { workbook, aliases, horizonEndYear: year };
      const data = await reviewMutation.mutateAsync({ source, signal: operation.signal });
      if (data.horizonEndYear !== year || (references && data.sourceSha256 !== references.sourceSha256)) throw new Error("receipt");
      if (mounted.current && !operation.signal.aborted) setReview({ source, data, references });
    } catch (error) {
      if (!operation.signal.aborted) explain(error);
    } finally {
      pending.current = null;
      if (mounted.current && !operation.signal.aborted) {
        setReadingMapping(false);
        referencesMutation.reset();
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

  async function discardDraft() {
    if (!staged || cancelling === "busy") return;
    setCancelling("busy");
    setProblem("");
    try {
      await api(routes.api + "/editions/" + staged.versionId, { method: "DELETE", headers: fh(scope) });
      await queryClient.invalidateQueries({ queryKey: versionsKey(scope) });
      if (mounted.current) portalClose?.();
    } catch {
      if (mounted.current) { setCancelling("ask"); setProblem(p("discardError")); }
    }
  }

  if (forbidden) return <Status>{t("forbidden")}</Status>;
  if (checkingIdentity) return null;
  // SME-06: one attachment on entry; review, saving a draft and publishing it are separate decisions.
  if (expertUpload && portalClose) {
    return <Panel open simple={!review && !staged} icon="file-xls" title={specialist("workbook")} onClose={()=>{if(!busy)portalClose();}}
      dirty={!staged && !!workbook && !busy} footer={<>
        <PortalButton label={staged ? p("later") : u("cancel")} data-fa="close-panel" disabled={busy}/>
        {!staged && !review && <PortalButton primary label={specialist("upload")} type="submit" form={ids+"-expert-source"} disabled={busy || !workbook}/>}
        {review && <PortalButton primary label={t("saveDraft")} disabled={busy || !acknowledged || !review.data.sourceRows} onClick={()=>void submitDraft()}/>}
      </>}>
      {!review && !staged && <form id={ids+"-expert-source"} onSubmit={requestReview}>
        <Field id={ids+"-expert-book"} label={specialist("file")} required>
          <FilePicker id={ids+"-expert-book"} accept=".xlsx" inputLabel={specialist("file")} disabled={busy} onFiles={files=>{clearReview();setWorkbook(files[0]);}}/>
          {workbook && <PickedFile name={workbook.name}/>}
        </Field>
      </form>}
      {review && <div className="pub-form">
        <h3 className="section-title">{t("summary")}</h3>
        {review.references && <BookReferences value={review.references}/>}
        {review.data.sensitiveTerms && <SensitiveTerms value={review.data.sensitiveTerms}/>}
        <IntakeSummary data={review.data}/>
        <label className="flex items-start gap-2"><Checkbox checked={acknowledged} disabled={busy} onCheckedChange={setAcknowledged}/>{t("attestation")}</label>
      </div>}
      {staged && <div className="pub-form" role="status"><strong>{t("draftSaved")}</strong><p>{t("draftNotPublished")}</p>
        <Link className={cn(buttonVariants())} to={routes.pages+"/"+staged.versionId}>{t("openDraft")}</Link>
      </div>}
      {busy && <p role="status">{t("loading")}</p>}{problem && <p className="pub-error" role="alert">{problem}</p>}
    </Panel>;
  }
  if(portalClose){
    const step=staged?3:review?2:1; const headerKeys=(['code','className','tariff','commodity','subcategory','description','unit','total'] as const);
    const column=(k:'group'|typeof headerKeys[number])=>k==='total'?p('through',{year:horizon}):p(k);
    const rowKeys=['group','code','commodity','subcategory','unit','total'] as const;
    const ready=!!workbook&&title.trim().length>0&&/^[1-9][0-9]{3}$/.test(horizon);
    const preview=review?.data.preview;
    const previewKeys=preview?.hasGroup?rowKeys:rowKeys.filter(k=>k!=='group');
    return <Panel open title={p('import')} icon="file-xls" kind="forecast-import" onClose={()=>{if(!busy)portalClose();}} footer={<>
      {/* A-22: at step 3 the draft is already stored — closing keeps it, so the button says so; «Отменить импорт»
          asks first and then discards exactly this prepared book. */}
      {step===3&&cancelling?<>
        <PortalButton label={p('discardKeep')} disabled={cancelling==='busy'} onClick={()=>{setCancelling(null);setProblem("");}}/>
        <PortalButton danger icon="trash" label={cancelling==='busy'?p('discarding'):p('discardConfirm')} disabled={cancelling==='busy'} aria-busy={cancelling==='busy'||undefined} data-fa="forecast-import-discard-confirm" onClick={()=>void discardDraft()}/>
      </>:<>
      <PortalButton label={step===3?p('later'):u('cancel')} data-fa="close-panel" disabled={busy}/>
      {step===3&&<PortalButton danger label={p('discard')} data-fa="forecast-import-discard" disabled={busy} onClick={()=>setCancelling('ask')}/>}
      {step===2&&<PortalButton label={p('back')} disabled={busy} onClick={()=>clearReview()}/>}
      {step===1&&<PortalButton form={ids+'-source'} type="submit" primary label={p('next')} disabled={busy||!ready}/>}
      {step===2&&<PortalButton primary label={p('next')} disabled={!acknowledged||busy||!review?.data.sourceRows} onClick={()=>void submitDraft()}/>}
      {/* Шаг 3: подтверждение и «Опубликовать версию» — в нижней панели, а не под списком направлений. */}
      {step===3&&<div ref={setPublishSlot} className="pub-footer-publish"/>}
      </>}
    </>}>
     <div className="pub-form" data-wizard-step={step}><ol className="pub-steps">{([1,2,3] as const).map(n=><li key={n} className={n===step?'current':n<step?'complete':''} aria-current={n===step?'step':undefined}><span>{n<step?<Icon name="check"/>:n}</span>{p('step'+n)}</li>)}</ol>
     {step===1&&<form className="pub-form" id={ids+'-source'} onSubmit={requestReview}>
       <Field id="pub-file" label={p('file')}><label className="pub-upload" htmlFor="pub-file"><Icon name="file-xls"/><span>{workbook?.name??p('chooseExcel')}</span><small>XLSX</small><input id="pub-file" type="file" accept=".xlsx" disabled={busy} aria-label={p('file')} onChange={e=>{clearReview();setWorkbook(e.target.files?.[0]);}}/></label></Field>
       <Field id="pub-title" label={p('versionTitle')}><input className={inputClass} id="pub-title" required maxLength={120} value={title} disabled={busy} onChange={e=>setTitle(e.target.value)}/></Field>
       <Field id="pub-notes" label={p('notes')}><textarea id="pub-notes" className={inputClass} rows={2} maxLength={2000} disabled={busy} value={notes} onChange={e=>setNotes(e.target.value)}/></Field>
       {/* Общий Collapsible портала вместо нативного <details> (вёрстка мастера, 01.12.2026). */}
       <Disclosure title={p('settings')} className="pub-settings"><div className="pub-form">
         <Field id={ids+'-horizon'} label={t('horizon')}><input id={ids+'-horizon'} className={inputClass} inputMode="numeric" maxLength={4} pattern="[1-9][0-9]{3}" value={horizon} disabled={busy} onChange={e=>{clearReview();setHorizon(e.target.value);}}/></Field>
         <Field id={ids+'-aliases'} label={t('mapping')} hint={p('aliasHelp')}><input id={ids+'-aliases'} type="file" accept="application/json,.json" disabled={busy} onChange={e=>{clearReview();setMapping(e.target.files?.[0]);}}/>{mapping&&<span>{mapping.name}</span>}</Field></div></Disclosure>
     </form>}
     {step===2&&review&&<><div className={'pub-callout '+(review.data.issueCount?'danger':'success')}><Icon name={review.data.issueCount?'warning-circle':'check-circle'}/><strong>{p('reviewCount',{rows:fmt.number(review.data.sourceRows),issues:fmt.number(review.data.issueCount)})}</strong></div>
       {review.references&&<BookReferences value={review.references}/>}
       {review.data.sensitiveTerms&&<SensitiveTerms value={review.data.sensitiveTerms}/>}
       {preview&&<><details className="pub-columns"><summary>{p('recognized')} ({fmt.number((preview.hasGroup?9:8)+(preview.book?1:0))})</summary><ul>{(preview.hasGroup?['group' as const,...headerKeys]:headerKeys).map(k=><li key={k}>{column(k)}</li>)}{preview.book&&<li>{p('fpal')}</li>}</ul></details><h3 className="section-title">{p('preview')}</h3><div className="pub-preview"><table className="data-table"><thead><tr>{previewKeys.map(k=><th scope="col" key={k}>{column(k)}</th>)}</tr></thead><tbody>{preview.rows.map((r,i)=><tr key={i}>{previewKeys.map(k=><td key={k}>{r[k]??'—'}</td>)}</tr>)}</tbody></table></div></>}
       <details className="pub-columns"><summary>{t('approvedLabels')}</summary><IntakeSummary data={review.data}/></details>
       <label className="flex items-start gap-2"><Checkbox checked={acknowledged} disabled={busy} onCheckedChange={setAcknowledged}/>{t('attestation')}</label>
       {/* A-22: before the server stores the preparation, say what «Далее» does. */}
       <p className="pub-callout" data-forecast-stage-hint=""><Icon name="info"/>{p('stageHint')}</p></>}
     {staged&&cancelling&&<p className="pub-callout danger" role="alert" data-forecast-discard-ask=""><Icon name="warning-circle"/>{p('discardAsk')}</p>}
     {staged&&<><p className="pub-callout" role="status" data-forecast-staged=""><Icon name="check-circle"/>{p('laterHint')}</p><ForecastEditionDesk scope={scope} version={staged.versionId} initial={{title:title.trim(),notes}} afterPublish={portalClose} actionsTarget={publishSlot}/><Link to={routes.pages+'/'+staged.versionId}>{p('review')}</Link></>}
     {busy&&<p role="status">{t('loading')}</p>}{problem&&<p className="pub-error" role="alert">{problem}</p>}
     </div></Panel>;
  }
  return staged ? (
    <Card>
      <CardHeader><CardTitle>{t("draftSaved")}</CardTitle><CardDescription>{t("draftNotPublished")}</CardDescription></CardHeader>
      <CardContent className="flex flex-wrap gap-2">
        <Link className={cn(buttonVariants())} to={`${routes.pages}/${staged.versionId}`}>{t("openDraft")}</Link>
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
                <Input id={`${ids}-mappings`} type="file" accept="application/json,.json" disabled={busy}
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
            {review.references && <BookReferences value={review.references} />}
            {review.data.sensitiveTerms && <SensitiveTerms value={review.data.sensitiveTerms} />}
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

function VersionsList({ scope, refresh, checkingIdentity, prepared = false }: { scope: ForecastAdminScope; refresh: () => Promise<unknown>; checkingIdentity: boolean; prepared?: boolean }) {
  const t = useTranslations("forecastAdmin"), p = useTranslations("portalForecastEditions");
  const format = useFormat();
  const small=useSmallScreen();
  const routes = useForecastRoutes();
  const navigate = useNavigate();
  const [pages, setPages] = useState<string[]>([]);
  const before = pages.at(-1);
  const versions = useQuery({
    queryKey: [...versionsKey(scope), before], retry: false, gcTime: 0,
    enabled: !checkingIdentity,
    refetchOnMount: "always", refetchOnWindowFocus: "always", refetchOnReconnect: "always",
    queryFn: async ({ signal }) => {
      const search = new URLSearchParams({ ...scope, ...(before ? { before } : {}) });
      const page = forecastAdminVersionsSchema.parse(await api<unknown>(`${routes.api}/versions?${search}`, { signal }));
      if (!matchingScope(scope, page.reviewer)) throw new Error("scope");
      return page;
    },
  });
  const error = versions.error;
  const unauthorized = (error instanceof Error && error.message === "scope") || (error instanceof ApiError &&
    (error.status === 401 || error.status === 403 || error.code === "forecast_reviewer_changed"));
  useEffect(() => { if (unauthorized) void refresh(); }, [unauthorized, refresh]);
  // ADM-14, прототип «Контент → Прогноз спроса»: под «Историей версий» нет своего блока. Сервер хранит книгу, прошедшую
  // проверку, черновиком; только когда такие черновики есть, они показываются тем же блоком, что «История версий».
  if (prepared) {
    const drafts = versions.data?.rows.filter(r => r.state === "draft") ?? [];
    if (!drafts.length) return null;
    return <section className="imbc-card pub-section" aria-label={p("stage")} data-cabinet-result="admin-forecast-versions">
      <h2 className="section-title">{p("stage")}</h2>
      {small ? <MobileCardList label={p("stage")}>{drafts.map(r=><MobileRowCard key={r.id} title={t('viewEdition',{year:String(r.horizonEndYear),date:format.dateTime(r.importedAt)})} open={{to:routes.pages+'/'+r.id,fa:'pub-history-view',fv:r.id}} fields={[{label:t('editionState'),value:t('versionStates.'+r.state)},{label:t('sourceRows'),value:format.number(r.sourceRows)}]}/>)}</MobileCardList>
      : <DataTable rows={drafts} rowKey={r => r.id} columns={[
          { id: "horizon", header: t("horizon"), cell: r => String(r.horizonEndYear) },
          { id: "importedAt", header: t("importedAt"), cell: r => format.dateTime(r.importedAt) },
          { id: "sourceRows", header: t("sourceRows"), cell: r => format.number(r.sourceRows) },
        ]} rowActions={r => <RowMenu name={t("viewEdition", { year: String(r.horizonEndYear), date: format.dateTime(r.importedAt) })} fa="pub-history-menu" fv={r.id}
          items={[{ id: "pub-history-view", label: t("openEdition"), icon: "eye", onSelect: () => void navigate(routes.pages + "/" + r.id) }]} />} empty={p("noHistory")} />}
    </section>;
  }
  return (
    <Card>
      <CardHeader><CardTitle>{t("savedEditions")}</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        {checkingIdentity || versions.fetchStatus !== "idle" || versions.isPending ? <p role="status">{t("loading")}</p>
          : unauthorized ? <Status>{t("forbidden")}</Status>
          : versions.isError || !versions.data ? <Status>{t("failed")} <Button variant="outline" onClick={() => void versions.refetch()}>{t("retry")}</Button></Status>
          : <>
            {versions.data.rows.length && small ? <div className="imbc-card" data-cabinet-result="admin-forecast-versions"><MobileCardList label={t('savedEditions')}>{versions.data.rows.map(r=><MobileRowCard key={r.id} title={t('viewEdition',{year:String(r.horizonEndYear),date:format.dateTime(r.importedAt)})} open={{to:routes.pages+'/'+r.id,fa:'pub-history-view',fv:r.id}} fields={[{label:t('editionState'),value:t('versionStates.'+r.state)},{label:t('sourceRows'),value:format.number(r.sourceRows)}]}/>)}</MobileCardList></div> : versions.data.rows.length ? <Table data-cabinet-result="admin-forecast-versions" aria-label={t("savedEditions")}>
              <TableHeader><TableRow>
                {(["horizon", "editionState", "importedAt", "sourceRows", "editionActions"] as const)
                  .map(key => <TableHead scope="col" key={key}>{t(key)}</TableHead>)}
              </TableRow></TableHeader>
              <TableBody>{versions.data.rows.map(entry => (
                <TableRow key={entry.id}>
                  <TableCell>{entry.horizonEndYear}</TableCell><TableCell>{t(`versionStates.${entry.state}`)}</TableCell>
                  <TableCell>{format.dateTime(entry.importedAt)}</TableCell><TableCell>{format.number(entry.sourceRows)}</TableCell>
                  <TableCell><Link to={`${routes.pages}/${entry.id}`} className={cn(buttonVariants({ size: "sm", variant: "outline" }))}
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

/** FC-10, решение IMBC 01.12.2026: what the reference step added to the dictionaries. */
function BookReferences({ value }: { value: ForecastBookReferences }) {
  const p = useTranslations("portalForecastEditions"), fmt = useFormat();
  return <div className="pub-callout" data-forecast-references="">
    <Icon name="info"/>
    <div><strong>{p("bookReferences", {
      commodities: fmt.number(value.created.commodities), units: fmt.number(value.created.units),
      kpved: fmt.number(value.created.kpved), tnVed: fmt.number(value.created.tnVed),
    })}</strong>{value.retired>0&&<p>{p("retiredReferences", { count: value.retired, total: fmt.number(value.retired) })}</p>}</div>
  </div>;
}

/** FC-05: possible operator, project or brand names. A hint for the specialist; publication is not blocked. */
function SensitiveTerms({ value }: { value: NonNullable<ForecastIntakeReview["sensitiveTerms"]> }) {
  const p = useTranslations("portalForecastEditions"), fmt = useFormat();
  if (!value.rows) return <div className="pub-callout success" data-forecast-sensitive="none"><Icon name="check-circle"/><strong>{p("sensitiveNone")}</strong></div>;
  return <div className="pub-callout warning" role="status" data-forecast-sensitive={value.rows}>
    <Icon name="warning-circle"/>
    <div>
      <strong>{p("sensitiveTitle", { count: value.rows, total: fmt.number(value.rows) })}</strong>
      <p>{p("sensitiveHelp")}</p>
      <p>{value.terms.map(term => p("sensitiveTerm", { term: term.term, rows: fmt.number(term.rows) })).join(" · ")}</p>
      <details className="pub-columns"><summary>{p("sensitiveRows")}</summary>
        <ul>{value.sample.map(row => <li key={row.rowNumber + row.field}>{p("sensitiveRow", {
          row: fmt.number(row.rowNumber), field: p(row.field === "description" ? "description" : "subcategory"), term: row.term,
        })}</li>)}</ul>
        {value.rows > value.sample.length && <p>{p("sensitiveMore", { total: fmt.number(value.rows - value.sample.length) })}</p>}
      </details>
    </div>
  </div>;
}

function Status({ children }: { children: React.ReactNode }) {
  return <Alert><AlertDescription>{children}</AlertDescription></Alert>;
}
