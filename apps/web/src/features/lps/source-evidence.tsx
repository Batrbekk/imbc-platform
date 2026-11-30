import { can, lpsSourceResolutionWriteSchema, type LpsSourceResolutionWrite } from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { useFormat } from "@/i18n/format";
import { ApiError } from "@/lib/api";
import { lpsApi } from "./api";
import { isLpsDenial, useLpsAuthority } from "./authority";
import { LpsError } from "./feedback";

/** A source row as the staff read it; the operator reads the same row without the IMBC decision history. */
type SourceRow = Omit<Awaited<ReturnType<typeof lpsApi.evidence>>["items"][number], "currentResolution">;
const pageSize = 10;
const readOptions = { gcTime: 0, staleTime: 0, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false } as const;

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return <div className="min-w-0 space-y-1"><dt className="text-sm font-medium text-muted-foreground">{label}</dt>
    <dd className="whitespace-pre-wrap wrap-anywhere">{children ?? "—"}</dd></div>;
}

function SourcePagination({ offset, total, disabled, change, label }: {
  offset: number; total: number; disabled: boolean; change: (offset: number) => void; label: string;
}) {
  const t = useTranslations("lps"), format = useFormat();
  if (total <= pageSize && offset === 0) return null;
  return <nav aria-label={label} className="flex flex-wrap items-center gap-2 text-sm">
    <Button type="button" variant="outline" size="sm" disabled={disabled || offset === 0} onClick={() => change(offset - pageSize)}>{t("previous")}</Button>
    <span>{t("page", { page: format.number(1 + Math.floor(offset / pageSize)), pages: format.number(Math.max(1, Math.ceil(total / pageSize))) })}</span>
    <Button type="button" variant="outline" size="sm" disabled={disabled || offset + pageSize >= total} onClick={() => change(offset + pageSize)}>{t("next")}</Button>
  </nav>;
}

export function OriginalRow({ row }: { row: SourceRow }) {
  const t = useTranslations("lps.sourceEvidence"), format = useFormat();
  return <div className="min-w-0 space-y-4 rounded-lg border p-3">
    <h4 className="font-medium">{t("original")}</h4>
    <dl className="grid min-w-0 gap-3 sm:grid-cols-2">
      <Fact label={t("workbook")}>{row.sourceFilename}</Fact>
      <Fact label={t("sheet")}>{row.raw.sheet}</Fact>
      <Fact label={t("row")}>{format.number(row.raw.row)}</Fact>
      <Fact label={t("flags")}>{row.raw.flags.join("\n") || null}</Fact>
    </dl>
    {row.raw.cells.length > 0 && <ul aria-label={t("cells")} className="space-y-2">{row.raw.cells.map((cell) =>
      <li key={cell.address} className="min-w-0 rounded-lg border p-3">
        <h5 className="mb-2 font-medium wrap-anywhere">{cell.address}</h5>
        <dl className="grid min-w-0 gap-3 sm:grid-cols-2">
          <Fact label={t("cellType")}>{cell.type}</Fact>
          <Fact label={t("cellValue")}>{cell.value}</Fact>
          {cell.numericLexical !== null && <Fact label={t("cellNumber")}>{cell.numericLexical}</Fact>}
          {cell.numberFormat && <Fact label={t("cellFormat")}>{cell.numberFormat}</Fact>}
          {cell.formula !== null && <Fact label={t("cellFormula")}>{cell.formula}</Fact>}
          {cell.comment !== null && <Fact label={t("cellComment")}>{cell.comment}</Fact>}
          {cell.hyperlink !== null && <Fact label={t("cellLink")}>{cell.hyperlink}</Fact>}
        </dl>
      </li>)}</ul>}
    <h4 className="font-medium">{t("acceptedPlan")}</h4>
    <dl className="grid min-w-0 gap-3 sm:grid-cols-2">
      <Fact label={t("outcome")}>{t(row.acceptedPlan.outcome === "flagged" ? "flagged" : "imported")}</Fact>
      <Fact label={t("evidenceCells")}>{row.acceptedPlan.evidenceCells.join(", ") || null}</Fact>
      <Fact label={t("reason")}>{row.acceptedPlan.reason}</Fact>
    </dl>
  </div>;
}

function SourceDecisions({ entryId, rowId, onBusy }: {
  entryId: string; rowId: string; onBusy: (busy: boolean) => void;
}) {
  const t = useTranslations("lps.sourceEvidence"), format = useFormat(), authority = useLpsAuthority();
  const editable = !authority.readOnlyViewport && Boolean(authority.me && can(authority.me.user.role, "lps.edit"));
  const [visit] = useState(() => crypto.randomUUID());
  const [offset, setOffset] = useState(0);
  const [draft, setDraft] = useState<{ value: string; supersedesId: string | null }>();
  const [attempt, setAttempt] = useState<LpsSourceResolutionWrite>();
  const [stage, setStage] = useState<"idle" | "saving" | "uncertain" | "conflict" | "refreshing" | "saved">("idle");
  const [error, setError] = useState<unknown>();
  const action = useRef<AbortController | null>(null);
  const fieldId = useId(), hintId = useId();

  useLayoutEffect(() => () => {
    if (action.current) {
      action.current.abort();
      action.current = null;
      onBusy(false);
    }
  }, [onBusy]);
  const key = [...authority.key, "evidence-history", visit, entryId, rowId];
  const latest = useQuery({
    ...readOptions, queryKey: [...key, 0], enabled: authority.visible,
    queryFn: ({ signal }) => authority.read(signal, () => lpsApi.sourceDecisions(entryId, rowId, 0, pageSize, signal)),
  });
  const earlier = useQuery({
    ...readOptions, queryKey: [...key, "earlier", offset], enabled: authority.visible && offset > 0,
    queryFn: ({ signal }) => authority.read(signal, () => lpsApi.sourceDecisions(entryId, rowId, offset, pageSize, signal)),
  });
  const history = offset === 0 ? latest : earlier;
  const current = latest.data?.items[0]?.id ?? null;
  const busy = stage === "saving" || stage === "refreshing";

  function begin() {
    const request = new AbortController();
    action.current = request;
    onBusy(true);
    return request;
  }

  function finish(request: AbortController) {
    if (action.current !== request || request.signal.aborted) return;
    action.current = null;
    onBusy(false);
  }

  async function record() {
    const actor = authority.me?.user;
    if (!actor || !editable || action.current || stage === "conflict" || offset !== 0 ||
      (!attempt && (!latest.isSuccess || latest.isFetching || !draft || draft.supersedesId !== current))) return;
    const body = attempt ?? lpsSourceResolutionWriteSchema.safeParse({
      expectedAccountId: actor.id, expectedOrganizationId: actor.organizationId, expectedRole: actor.role,
      decision: draft?.value, supersedesId: draft?.supersedesId, operationKey: crypto.randomUUID(),
    }).data;
    if (!body) return;
    const request = begin();
    setAttempt(body);
    setStage("saving");
    setError(undefined);
    try {
      await authority.write(() => lpsApi.addSourceDecision(entryId, rowId, body, request.signal), request.signal);
      if (request.signal.aborted) return;
      setDraft(undefined);
      setAttempt(undefined);
      // Disable the editor until the server confirms the newest decision in history.
      await latest.refetch();
      if (!request.signal.aborted) setStage("saved");
    } catch (failure) {
      if (request.signal.aborted || isLpsDenial(failure)) return;
      if (failure instanceof ApiError && failure.status === 409) {
        setAttempt(undefined);
        setStage("conflict");
      } else {
        // No receipt does not tell us whether the write committed. Reuse the complete request.
        setStage("uncertain");
        setError(failure);
      }
    } finally {
      finish(request);
    }
  }

  async function reviewLatest() {
    if (action.current) return;
    const request = begin();
    setStage("refreshing");
    setError(undefined);
    setOffset(0);
    try {
      const refreshed = await latest.refetch({ throwOnError: true });
      if (request.signal.aborted) return;
      if (!refreshed.data) throw new Error("Source decision history missing");
      const supersedesId = refreshed.data.items[0]?.id ?? null;
      setDraft(value => value && { ...value, supersedesId });
      setStage("idle");
    } catch (failure) {
      if (!request.signal.aborted) {
        setStage("conflict");
        setError(failure);
      }
    } finally {
      finish(request);
    }
  }

  const needsReview = !attempt && draft !== undefined && latest.isSuccess && draft.supersedesId !== current;
  const valid = draft?.value.trim() && draft.value.length <= 10_000 && !draft.value.includes("\0");
  return <section aria-label={t("history")} className="min-w-0 space-y-3 rounded-lg border p-3">
    <h4 className="font-medium">{t("history")}</h4>
    {history.isError ? <LpsError error={history.error} retry={() => void history.refetch()} /> : history.isPending
      ? <p role="status">{t("loading")}</p> : history.data.items.length === 0
      ? <p>{t("noDecisions")}</p> : <ol className="space-y-3">{history.data.items.map(decision =>
        <li key={decision.id} className="min-w-0 rounded-lg border p-3">
          <h5 className="mb-2 font-medium">{t("revision", { revision: format.number(decision.revision) })}</h5>
          <dl className="grid min-w-0 gap-3 sm:grid-cols-2">
            <Fact label={t("recordedAt")}>{format.dateTime(decision.recordedAt)}</Fact>
            <Fact label={t("recordedBy")}>{decision.recordedBy}</Fact>
            <Fact label={t("decision")}>{decision.decision}</Fact>
          </dl>
        </li>)}</ol>}
    <SourcePagination offset={offset} total={history.data?.total ?? latest.data?.total ?? 0} disabled={busy || stage === "uncertain"}
      label={t("historyPages")} change={setOffset} />
    {stage === "saved" && <p role="status">{t("saved")}</p>}
    {editable && offset === 0 && (latest.isSuccess || attempt || stage === "conflict") && <form
      onSubmit={event => { event.preventDefault(); if (!needsReview) void record(); }} className="space-y-2 border-t pt-3">
      <Field>
        <FieldLabel htmlFor={fieldId}>{t("decision")}</FieldLabel>
        <FieldDescription id={hintId}>{t("appendHint")}</FieldDescription>
        <Textarea id={fieldId} aria-describedby={hintId} maxLength={10_000} required value={draft?.value ?? ""}
          disabled={busy || stage === "uncertain" || stage === "conflict" || needsReview}
          onChange={event => {
            const value = event.target.value;
            setDraft(previous => ({ value, supersedesId: previous ? previous.supersedesId : current }));
            if (stage === "saved") setStage("idle");
          }} />
      </Field>
      {stage === "conflict" || needsReview || stage === "refreshing" ? <>
        <p role="alert">{t("conflict")}</p>
        <Button type="button" variant="outline" disabled={busy} onClick={() => void reviewLatest()}>{t("reviewLatest")}</Button>
      </> : stage === "uncertain" ? <>
        <p role="alert">{t("uncertain")}</p>
        <Button type="submit" variant="outline">{t("retrySame")}</Button>
      </> : <Button type="submit" disabled={busy || latest.isFetching || !latest.isSuccess || !valid}>
        {stage === "saving" ? t("saving") : t("recordDecision")}
      </Button>}
      {error !== undefined && <LpsError error={error} />}
    </form>}
  </section>;
}

function LpsSourceEvidence({ entryId }: { entryId: string }) {
  const t = useTranslations("lps.sourceEvidence"), format = useFormat(), authority = useLpsAuthority();
  const [visit] = useState(() => crypto.randomUUID());
  const [offset, setOffset] = useState(0), [chosen, setChosen] = useState<string>(), [busy, setBusy] = useState(false);
  const page = useQuery({
    ...readOptions, queryKey: [...authority.key, "source-evidence", visit, entryId, offset], enabled: authority.visible,
    queryFn: ({ signal }) => authority.read(signal, () => lpsApi.evidence(entryId, offset, pageSize, signal)),
  });
  const selected = page.data?.items.find(row => row.rowId === chosen) ?? page.data?.items[0];
  if (!authority.visible) return null;
  return <section aria-label={t("title")} className="min-w-0 space-y-3 border-t pt-4">
    <h3 className="font-semibold">{t("title")}</h3>
    {page.isError ? <LpsError error={page.error} retry={() => void page.refetch()} /> : page.isPending
      ? <p role="status">{t("loading")}</p> : <>
        {selected ? <>
          <ul aria-label={t("rows")} className="flex flex-wrap gap-2">{page.data.items.map(row => <li key={row.rowId} className="min-w-0 max-w-full">
            <Button type="button" variant="outline" size="sm" aria-pressed={selected.rowId === row.rowId}
              disabled={busy} className="h-auto min-h-7 max-w-full whitespace-normal wrap-anywhere" onClick={() => setChosen(row.rowId)}>
              {t("rowChoice", { number: format.number(row.raw.row), sheet: row.raw.sheet, workbook: row.sourceFilename })}
            </Button>
          </li>)}</ul>
          <OriginalRow row={selected} />
          <SourceDecisions key={selected.rowId} entryId={entryId} rowId={selected.rowId} onBusy={setBusy} />
        </> : <p>{t("noRows")}</p>}
        <SourcePagination offset={offset} total={page.data.total} disabled={busy}
          label={t("sourcePages")} change={next => { setOffset(next); setChosen(undefined); }} />
      </>}
  </section>;
}

export function LpsSourceEvidenceDisclosure({ entryId }: { entryId: string }) {
  const t = useTranslations("lps.sourceEvidence"), [open, setOpen] = useState(false), contentId = useId();
  return <div className="min-w-0 space-y-3">
    <Button type="button" variant="outline" aria-expanded={open} aria-controls={contentId} onClick={() => setOpen(!open)}>
      {t(open ? "hide" : "open")}
    </Button>
    <div id={contentId} hidden={!open}>{open && <LpsSourceEvidence entryId={entryId} />}</div>
  </div>;
}
