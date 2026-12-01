import {
  forecastCanonicalResolutionLineSchema, forecastCorrectionEvidenceSchema, forecastCorrectionOptionsSchema,
  type ForecastCorrectionChoice, type ForecastCorrectionEvidence, type ForecastCorrectionOption, type ForecastCorrectionOptionKind,
} from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import type { z } from "zod";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { api, ApiError } from "@/lib/api";
import type { ForecastAdminScope } from "@/routes/app/admin-forecast-import";

type Line = z.infer<typeof forecastCanonicalResolutionLineSchema>;
export type ForecastCorrectionDraft = {
  sourceId: string; kpvedName: string; tnVed: string; quantity: string; description: string; reason: string;
  commodity: ForecastCorrectionOption | null; subcommodity: ForecastCorrectionOption | null;
  unit: ForecastCorrectionOption | null; kpved: ForecastCorrectionOption | null;
  confirmedClearKpved: boolean; lostKpved?: boolean;
  /** Book rows (решение IMBC 01.12.2026): the subcategory is text, FPAL is kept for IMBC staff. */
  subcommodityName?: string; fpalCode?: string;
};
type Props = {
  endpoint: string; scope: ForecastAdminScope; versionId: string; row: number; busy: boolean;
  operationKey: string; draft?: ForecastCorrectionDraft;
  updateDraft: (operationKey: string, draft: ForecastCorrectionDraft | undefined) => void;
  refreshIdentity: () => Promise<unknown>; save: (line: Line, reason: string, confirmedClearKpved?: true) => void; cancel: () => void;
};
const privateRead = { retry: false, gcTime: 0, refetchOnMount: "always", refetchOnWindowFocus: "always", refetchOnReconnect: "always" } as const;
const scopeKey = (scope: ForecastAdminScope) => [scope.expectedAccountId, scope.expectedOrganizationId];
function assertScope(expected: ForecastAdminScope, actual: ForecastAdminScope) {
  if (scopeKey(expected).some((id, index) => id !== scopeKey(actual)[index])) throw new Error("scope");
}
const denied = (error: unknown) => (error instanceof Error && error.message === "scope") ||
  (error instanceof ApiError && (error.status === 401 || error.status === 403 || error.code === "forecast_reviewer_changed"));

export function ForecastCorrection(props: Props) {
  const { endpoint, row, scope, versionId, operationKey, updateDraft, refreshIdentity } = props;
  const t = useTranslations("forecastAdmin");
  const evidence = useQuery({
    ...privateRead,
    queryKey: ["forecast-correction", ...scopeKey(scope), versionId, row, operationKey],
    queryFn: async ({ signal }) => {
      // Bind each result to the exact selections captured when this read begins;
      // a fast focus round trip need not unmount this component.
      const selection = [props.draft?.commodity, props.draft?.subcommodity, props.draft?.unit, props.draft?.kpved]
        .flatMap(item => item ? [{ id: item.id, dictionary: item.dictionary, parent: item.parent, approvedSource: item.approvedSource }] : []);
      const args = new URLSearchParams(scope);
      const path = `${endpoint}/rows/${row}/correction`;
      const result = forecastCorrectionEvidenceSchema.parse(await (selection.length
        ? api<unknown>(`${path}/recheck`, { method: "POST", json: { ...scope, selection }, signal })
        : api<unknown>(`${path}?${args}`, { signal })));
      assertScope(scope, result.reviewer);
      if (result.versionId !== versionId || result.rowNumber !== row) throw new Error("scope");
      return { result, selection };
    },
  });
  const blocked = denied(evidence.error);
  const gone = evidence.error instanceof ApiError && ["forecast_issue_row_unavailable", "forecast_draft_unavailable"].includes(evidence.error.code);
  useEffect(() => {
    if (blocked || gone) updateDraft(operationKey, undefined);
    if (blocked) void refreshIdentity();
  }, [blocked, gone, operationKey, updateDraft, refreshIdentity]);
  if (evidence.fetchStatus !== "idle") return <p role="status">{t("loading")}</p>;
  if (blocked || !evidence.data || evidence.isError) return <Alert><AlertDescription className="space-y-2">
    <p>{t(blocked ? "forbidden" : "correctionUnavailable")}</p><Button variant="outline" onClick={props.cancel}>{t("cancel")}</Button>
  </AlertDescription></Alert>;
  return <CorrectionInputs {...props} evidence={evidence.data.result} selection={evidence.data.selection} />;
}

function CorrectionInputs({ evidence, selection, endpoint, scope, versionId, busy, operationKey, draft, updateDraft, refreshIdentity, save, cancel }: Props & {
  evidence: ForecastCorrectionEvidence; selection: ForecastCorrectionChoice[];
}) {
  const t = useTranslations("forecastAdmin");
  const ids = useId();
  const source = evidence.defaults;
  // A row of the 2026-12-01 book carries its subcategory as text and has no subcategory entry.
  const book = source !== null && (source.subcommodityName !== undefined || source.subcommodityId === null);
  const initial = (kind: ForecastCorrectionOptionKind) => evidence.selected.find(item => item.dictionary === kind) ?? null;
  const start: ForecastCorrectionDraft = draft ?? {
    sourceId: source?.sourceId ?? "", kpvedName: source?.kpvedName ?? "", tnVed: source?.tnVedCode ?? "",
    quantity: source?.totalQuantity ?? "", description: source?.description ?? "", reason: "",
    commodity: initial("forecast_commodity"), subcommodity: initial("forecast_subcommodity"),
    unit: initial("unit"), kpved: initial("kpved"), confirmedClearKpved: false,
    ...(book ? { subcommodityName: source?.subcommodityName ?? "", fpalCode: source?.fpalCode ?? "" } : {}),
  };
  const expired = (value: ForecastCorrectionOption | null) => value !== null && !evidence.retained.includes(value.dictionary)
    && selection.some(item => item.dictionary === value.dictionary && item.id === value.id && item.parent === value.parent
      && item.approvedSource === value.approvedSource);
  const values: ForecastCorrectionDraft = { ...start,
    commodity: expired(start.commodity) ? null : start.commodity,
    subcommodity: expired(start.subcommodity) ? null : start.subcommodity,
    unit: expired(start.unit) ? null : start.unit,
    kpved: expired(start.kpved) ? null : start.kpved,
  };
  const lostKpved = (start.lostKpved ?? false) || (!values.kpved && (expired(start.kpved)
    || (selection.some(item => item.dictionary === "kpved") && !evidence.retained.includes("kpved"))));
  const mappingsChanged = [start.commodity, start.subcommodity, start.unit].some(expired) || (lostKpved && !values.confirmedClearKpved);
  const { sourceId, kpvedName, tnVed, quantity, description, reason, commodity, subcommodity, unit, kpved, confirmedClearKpved } = values;
  // A text edit must not silently discard a mapping that became invalid while this row was open.
  const update = (changes: Partial<ForecastCorrectionDraft>) => updateDraft(operationKey, { ...start, lostKpved, ...changes });
  const [invalid, setInvalid] = useState(false);
  const [revoked, setRevoked] = useState(false);
  const usedChild = commodity?.id === subcommodity?.parent ? subcommodity : null;
  const needsKpvedDecision = !kpved?.approvedSource && (Boolean(source?.kpvedCode) || lostKpved);
  const optionsScope = { endpoint, scope, versionId, disabled: busy, onDeny: () => {
    updateDraft(operationKey, undefined); setRevoked(true); void refreshIdentity();
  } };

  if (revoked) return <Alert><AlertDescription>{t("forbidden")}</AlertDescription></Alert>;
  return (
    <form className="space-y-4" onSubmit={event => {
      event.preventDefault();
      if (busy || (needsKpvedDecision && !confirmedClearKpved)) return;
      const parsed = forecastCanonicalResolutionLineSchema.safeParse({
        sourceId: sourceId.trim() || null, kpvedCode: kpved?.approvedSource ?? null, kpvedName: kpvedName.trim() || null,
        kpvedEntryId: kpved?.id ?? null, tnVedCode: tnVed, description, totalQuantity: quantity,
        commodityId: commodity?.id, unitId: unit?.id,
        ...(book
          ? { subcommodityId: null, subcommodityName: (values.subcommodityName ?? "").trim(), fpalCode: (values.fpalCode ?? "").trim() || null }
          : { subcommodityId: usedChild?.id }),
      });
      if (!parsed.success || !reason.trim() || (/^-/.test(parsed.data.totalQuantity) && /[1-9]/.test(parsed.data.totalQuantity.split(/[eE]/, 1)[0]!))) {
        setInvalid(true);
        return;
      }
      setInvalid(false);
      save(parsed.data, reason.trim(), needsKpvedDecision && confirmedClearKpved && source?.kpvedCode ? true : undefined);
    }}>
      <p className="text-sm text-muted-foreground">{t(source ? "correctionHelp" : "correctionNoDefaults")}</p>
      {mappingsChanged && <Alert><AlertDescription>{t("selectedMappingsChanged")}</AlertDescription></Alert>}
      <div className="grid gap-3 md:grid-cols-2">
        <TextInput id={`${ids}-source`} label={t("fields.source_id")} value={sourceId} update={value => update({ sourceId: value })} disabled={busy} max={32767} />
        <TextInput id={`${ids}-tnved`} label={t("fields.tn_ved_code")} value={tnVed} update={value => update({ tnVed: value })} disabled={busy} max={10} required />
        <MappingChoice {...optionsScope} kind="forecast_commodity" value={commodity}
          select={value => update({ commodity: value, subcommodity: commodity?.id === value?.id ? usedChild : null })} />
        {book
          ? <TextInput id={`${ids}-subcommodity`} label={t("fields.subcommodity")} value={values.subcommodityName ?? ""}
              update={value => update({ subcommodityName: value })} disabled={busy} max={32767} required />
          : <MappingChoice key={commodity?.id ?? "no-parent"} {...optionsScope} kind="forecast_subcommodity" parent={commodity?.id}
              value={usedChild} select={value => update({ subcommodity: value })} />}
        {book && <TextInput id={`${ids}-fpal`} label={t("fields.fpal_code")} value={values.fpalCode ?? ""}
          update={value => update({ fpalCode: value })} disabled={busy} max={200} />}
        <MappingChoice {...optionsScope} kind="unit" value={unit} select={value => update({ unit: value })} />
        <TextInput id={`${ids}-quantity`} label={t("fields.total_quantity")} value={quantity} update={value => update({ quantity: value })} disabled={busy} max={1000} required />
        <div className="min-w-0 space-y-2">
          <MappingChoice {...optionsScope} kind="kpved" value={kpved} select={value => update({ kpved: value, lostKpved: false, confirmedClearKpved: false })} />
          {source?.kpvedCode && <p className="text-sm text-muted-foreground wrap-anywhere">{t("originalKpved", { code: source.kpvedCode })}</p>}
          {needsKpvedDecision && <div className="space-y-2">
            <p className="text-sm">{t(source?.kpvedCode ? "confirmOriginalKpved" : "confirmLostKpved")}</p>
            <div className="flex items-start gap-2">
              <Checkbox id={`${ids}-clear-kpved`} checked={confirmedClearKpved} disabled={busy}
                onCheckedChange={checked => update({ ...(checked ? { kpved: null } : {}), confirmedClearKpved: checked })} />
              <Label htmlFor={`${ids}-clear-kpved`} className="leading-normal">{t(source?.kpvedCode ? "removeOriginalKpved" : "continueWithoutKpved")}</Label>
            </div>
          </div>}
        </div>
        <TextInput id={`${ids}-kpved-name`} label={t("fields.kpved_name")} value={kpvedName} update={value => update({ kpvedName: value })} disabled={busy} max={32767} />
      </div>
      <div className="space-y-2"><Label htmlFor={`${ids}-description`}>{t("fields.description")}</Label>
        <Textarea id={`${ids}-description`} disabled={busy} maxLength={32767} required value={description} onChange={event => update({ description: event.target.value })} />
      </div>
      <TextInput id={`${ids}-reason`} label={t("decisionReason")} value={reason} update={value => update({ reason: value })} disabled={busy} max={1000} required />
      {invalid && <Alert><AlertDescription>{t("invalidCorrection")}</AlertDescription></Alert>}
      <div className="flex gap-2">
        <Button type="submit" disabled={busy || (needsKpvedDecision && !confirmedClearKpved)}>{t("saveDecision")}</Button>
        <Button type="button" variant="outline" disabled={busy} onClick={cancel}>{t("cancel")}</Button>
      </div>
    </form>
  );
}

function TextInput({ id, label, value, update, disabled, max, required = false }: {
  id: string; label: string; value: string; update: (value: string) => void; disabled: boolean; max: number; required?: boolean;
}) {
  return <div className="space-y-2 min-w-0"><Label htmlFor={id}>{label}</Label>
    <Input id={id} disabled={disabled} value={value} maxLength={max} required={required} onChange={event => update(event.target.value)} />
  </div>;
}

const optionKey = (entry: ForecastCorrectionOption) => JSON.stringify([entry.id, entry.approvedSource]);
const field = { forecast_commodity: "commodity", forecast_subcommodity: "subcommodity", unit: "unit", kpved: "kpved_code" } as const;
function MappingChoice({ endpoint, scope, versionId, kind, parent, value, select, disabled, onDeny }: {
  endpoint: string; scope: ForecastAdminScope; versionId: string; kind: ForecastCorrectionOptionKind; parent?: string;
  value: ForecastCorrectionOption | null; select: (entry: ForecastCorrectionOption | null) => void;
  disabled: boolean; onDeny: () => void;
}) {
  const t = useTranslations("forecastAdmin");
  const locale = useLocale();
  const ids = useId();
  const [search, setSearch] = useState("");
  const [{ q, cursors }, setPage] = useState<{ q: string; cursors: string[] }>({ q: "", cursors: [] });
  const after = cursors.at(-1);
  const available = kind !== "forecast_subcommodity" || Boolean(parent);
  const options = useQuery({
    ...privateRead,
    enabled: available,
    queryKey: ["forecast-correction-options", ...scopeKey(scope), versionId, kind, parent, q, after],
    queryFn: async ({ signal }) => {
      const args = new URLSearchParams({ ...scope, kind, q, ...(parent ? { parent } : {}), ...(after ? { after } : {}) });
      const result = forecastCorrectionOptionsSchema.parse(await api<unknown>(`${endpoint}/correction-options?${args}`, { signal }));
      assertScope(scope, result.reviewer);
      if (result.versionId !== versionId || result.kind !== kind || result.parent !== (parent ?? null)) throw new Error("scope");
      return result;
    },
  });
  const blocked = denied(options.error);
  const stale = options.error instanceof ApiError && options.error.code === "forecast_correction_cursor_changed";
  const checking = options.fetchStatus !== "idle";
  useEffect(() => { if (blocked) onDeny(); }, [blocked, onDeny]);
  function findOptions() {
    if (search.trim() === q && !after) void options.refetch();
    else setPage({ q: search.trim(), cursors: [] });
  }
  const label = t(`fields.${field[kind]}`);
  const items = new Map<string, ForecastCorrectionOption>();
  for (const entry of options.data?.items ?? []) {
    if (entry.dictionary === kind && (kind !== "forecast_subcommodity" || entry.parent === parent)) items.set(optionKey(entry), entry);
  }
  if (value) items.set(optionKey(value), value);
  const choices = [...items].map(([value, entry]) => {
    const local = locale === "en" || locale === "ru" || locale === "kk" ? entry.names[locale] : undefined;
    const name = local || entry.names.kk || entry.names.ru || entry.names.en;
    const code = entry.approvedSource ?? entry.code;
    return { value, label: name && name !== code ? `${code} — ${name}` : code };
  });
  return <div className="space-y-2 min-w-0">
    <Label htmlFor={`${ids}-choice`}>{label}</Label>
    <div className="flex min-w-0 gap-2">
      <Input aria-label={t("searchMapping", { field: label })} value={search} disabled={disabled || !available} maxLength={120}
        onChange={event => setSearch(event.target.value)} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); findOptions(); } }} />
      <Button type="button" variant="outline" aria-label={t("findMapping", { field: label })} disabled={disabled || !available}
        onClick={findOptions}>{t("search")}</Button>
    </div>
    <div className="flex min-w-0 gap-2">
      <Select items={choices} value={value ? optionKey(value) : null} onValueChange={key => {
        const picked = key ? items.get(key) : undefined;
        if (picked) select(picked);
      }}
        disabled={disabled || !available || checking || options.isError}>
        <SelectTrigger id={`${ids}-choice`} className="w-full min-w-0"><SelectValue placeholder={t("selectMapping")} /></SelectTrigger>
        <SelectContent alignItemWithTrigger={false}>{choices.map(entry => <SelectItem key={entry.value} value={entry.value}>{entry.label}</SelectItem>)}</SelectContent>
      </Select>
      {kind === "kpved" && value && <Button type="button" variant="outline" disabled={disabled} onClick={() => select(null)}>{t("clearMapping")}</Button>}
    </div>
    {!available ? <p className="text-sm text-muted-foreground">{t("selectCommodityFirst")}</p>
      : checking ? <p role="status" className="text-sm">{t("loading")}</p>
      : stale ? <p role="status" className="text-sm">{t("restartMappingSearch")}</p>
      : options.isError ? <p role="status" className="text-sm">{t("failed")}</p>
      : choices.length === 0 ? <p className="text-sm text-muted-foreground">{t("noMappings")}</p> : null}
    {available && !blocked && (cursors.length > 0 || options.data?.nextAfter) && (
      <nav className="flex flex-wrap gap-2" aria-label={t("mappingPages", { field: label })}>
        <Button type="button" size="sm" variant="outline" disabled={disabled || checking || cursors.length === 0}
          onClick={() => setPage({ q, cursors: stale ? [] : cursors.slice(0, -1) })}>{t(stale ? "firstMappingPage" : "previous")}</Button>
        <Button type="button" size="sm" variant="outline" disabled={disabled || checking || options.isError || !options.data?.nextAfter}
          onClick={() => { if (options.data?.nextAfter) setPage({ q, cursors: [...cursors, options.data.nextAfter] }); }}>{t("next")}</Button>
      </nav>
    )}
  </div>;
}
