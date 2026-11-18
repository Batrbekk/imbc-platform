import {
  forecastCanonicalResolutionLineSchema, forecastCorrectionEvidenceSchema, forecastCorrectionOptionsSchema,
  type ForecastCorrectionEvidence, type ForecastCorrectionOption, type ForecastCorrectionOptionKind,
} from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import type { z } from "zod";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { api, ApiError } from "@/lib/api";
import type { ForecastAdminScope } from "@/routes/app/admin-forecast-import";

type Line = z.infer<typeof forecastCanonicalResolutionLineSchema>;
type Props = {
  endpoint: string; scope: ForecastAdminScope; versionId: string; row: number; busy: boolean;
  refreshIdentity: () => Promise<unknown>; save: (line: Line, reason: string) => void; cancel: () => void;
};
const privateRead = { retry: false, gcTime: 0, refetchOnWindowFocus: "always", refetchOnReconnect: "always" } as const;
const scopeKey = (scope: ForecastAdminScope) => [scope.expectedAccountId, scope.expectedOrganizationId];
function assertScope(expected: ForecastAdminScope, actual: ForecastAdminScope) {
  if (scopeKey(expected).some((id, index) => id !== scopeKey(actual)[index])) throw new Error("scope");
}
const denied = (error: unknown) => (error instanceof Error && error.message === "scope") ||
  (error instanceof ApiError && (error.status === 401 || error.status === 403 || error.code === "forecast_reviewer_changed"));

export function ForecastCorrection(props: Props) {
  const { endpoint, row, scope, versionId, refreshIdentity } = props;
  const t = useTranslations("forecastAdmin");
  const evidence = useQuery({
    ...privateRead,
    queryKey: ["forecast-correction", ...scopeKey(scope), versionId, row],
    queryFn: async ({ signal }) => {
      const args = new URLSearchParams(scope);
      const result = forecastCorrectionEvidenceSchema.parse(await api<unknown>(`${endpoint}/rows/${row}/correction?${args}`, { signal }));
      assertScope(scope, result.reviewer);
      if (result.versionId !== versionId || result.rowNumber !== row) throw new Error("scope");
      return result;
    },
  });
  const blocked = denied(evidence.error);
  useEffect(() => { if (blocked) void refreshIdentity(); }, [blocked, refreshIdentity]);
  if (evidence.isFetching) return <p role="status">{t("loading")}</p>;
  if (blocked || !evidence.data || evidence.isError) return <Alert><AlertDescription className="space-y-2">
    <p>{t(blocked ? "forbidden" : "correctionUnavailable")}</p><Button variant="outline" onClick={props.cancel}>{t("cancel")}</Button>
  </AlertDescription></Alert>;
  return <CorrectionInputs {...props} evidence={evidence.data} />;
}

function CorrectionInputs({ evidence, endpoint, scope, versionId, busy, refreshIdentity, save, cancel }: Props & {
  evidence: ForecastCorrectionEvidence;
}) {
  const t = useTranslations("forecastAdmin");
  const ids = useId();
  const source = evidence.defaults;
  const initial = (kind: ForecastCorrectionOptionKind) => evidence.selected.find(item => item.dictionary === kind) ?? null;
  const [sourceId, setSourceId] = useState(source?.sourceId ?? "");
  const [kpvedName, setKpvedName] = useState(source?.kpvedName ?? "");
  const [tnVed, setTnVed] = useState(source?.tnVedCode ?? "");
  const [quantity, setQuantity] = useState(source?.totalQuantity ?? "");
  const [description, setDescription] = useState(source?.description ?? "");
  const [reason, setReason] = useState("");
  const [commodity, setCommodity] = useState(() => initial("forecast_commodity"));
  const [subcommodity, setSubcommodity] = useState(() => initial("forecast_subcommodity"));
  const [unit, setUnit] = useState(() => initial("unit"));
  const [kpved, setKpved] = useState(() => initial("kpved"));
  const [invalid, setInvalid] = useState(false);
  const [revoked, setRevoked] = useState(false);
  const usedChild = commodity?.id === subcommodity?.parent ? subcommodity : null;
  const optionsScope = { endpoint, scope, versionId, disabled: busy, onDeny: () => { setRevoked(true); void refreshIdentity(); } };

  if (revoked) return <Alert><AlertDescription>{t("forbidden")}</AlertDescription></Alert>;
  return (
    <form className="space-y-4" onSubmit={event => {
      event.preventDefault();
      if (busy) return;
      const parsed = forecastCanonicalResolutionLineSchema.safeParse({
        sourceId: sourceId.trim() || null, kpvedCode: kpved?.approvedSource ?? null, kpvedName: kpvedName.trim() || null,
        kpvedEntryId: kpved?.id ?? null, tnVedCode: tnVed, description, totalQuantity: quantity,
        commodityId: commodity?.id, subcommodityId: usedChild?.id, unitId: unit?.id,
      });
      if (!parsed.success || !reason.trim() || (/^-/.test(parsed.data.totalQuantity) && /[1-9]/.test(parsed.data.totalQuantity.split(/[eE]/, 1)[0]!))) {
        setInvalid(true);
        return;
      }
      setInvalid(false);
      save(parsed.data, reason.trim());
    }}>
      <p className="text-sm text-muted-foreground">{t(source ? "correctionHelp" : "correctionNoDefaults")}</p>
      <div className="grid gap-3 md:grid-cols-2">
        <TextInput id={`${ids}-source`} label={t("fields.source_id")} value={sourceId} update={setSourceId} disabled={busy} max={32767} />
        <TextInput id={`${ids}-tnved`} label={t("fields.tn_ved_code")} value={tnVed} update={setTnVed} disabled={busy} max={10} required />
        <MappingChoice {...optionsScope} kind="forecast_commodity" value={commodity} select={value => {
          if (commodity?.id !== value?.id) setSubcommodity(null);
          setCommodity(value);
        }} />
        <MappingChoice {...optionsScope} kind="forecast_subcommodity" parent={commodity?.id} value={usedChild} select={setSubcommodity} />
        <MappingChoice {...optionsScope} kind="unit" value={unit} select={setUnit} />
        <TextInput id={`${ids}-quantity`} label={t("fields.total_quantity")} value={quantity} update={setQuantity} disabled={busy} max={1000} required />
        <MappingChoice {...optionsScope} kind="kpved" value={kpved} select={setKpved} />
        <TextInput id={`${ids}-kpved-name`} label={t("fields.kpved_name")} value={kpvedName} update={setKpvedName} disabled={busy} max={32767} />
      </div>
      <div className="space-y-2"><Label htmlFor={`${ids}-description`}>{t("fields.description")}</Label>
        <Textarea id={`${ids}-description`} disabled={busy} maxLength={32767} required value={description} onChange={event => setDescription(event.target.value)} />
      </div>
      <TextInput id={`${ids}-reason`} label={t("decisionReason")} value={reason} update={setReason} disabled={busy} max={1000} required />
      {invalid && <Alert><AlertDescription>{t("invalidCorrection")}</AlertDescription></Alert>}
      <div className="flex gap-2">
        <Button type="submit" disabled={busy}>{t("saveDecision")}</Button>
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
  const [q, setQ] = useState("");
  const available = kind !== "forecast_subcommodity" || Boolean(parent);
  const options = useQuery({
    ...privateRead,
    enabled: available,
    queryKey: ["forecast-correction-options", ...scopeKey(scope), versionId, kind, parent, q],
    queryFn: async ({ signal }) => {
      const args = new URLSearchParams({ ...scope, kind, q, ...(parent ? { parent } : {}) });
      const result = forecastCorrectionOptionsSchema.parse(await api<unknown>(`${endpoint}/correction-options?${args}`, { signal }));
      assertScope(scope, result.reviewer);
      if (result.versionId !== versionId || result.kind !== kind || result.parent !== (parent ?? null)) throw new Error("scope");
      return result;
    },
  });
  const blocked = denied(options.error);
  useEffect(() => { if (blocked) onDeny(); }, [blocked, onDeny]);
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
        onChange={event => setSearch(event.target.value)} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); setQ(search.trim()); } }} />
      <Button type="button" variant="outline" aria-label={t("findMapping", { field: label })} disabled={disabled || !available}
        onClick={() => search.trim() === q ? void options.refetch() : setQ(search.trim())}>{t("search")}</Button>
    </div>
    <div className="flex min-w-0 gap-2">
      <Select items={choices} value={value ? optionKey(value) : null} onValueChange={key => select(key ? items.get(key) ?? null : null)}
        disabled={disabled || !available || options.isFetching || blocked}>
        <SelectTrigger id={`${ids}-choice`} className="w-full min-w-0"><SelectValue placeholder={t("selectMapping")} /></SelectTrigger>
        <SelectContent alignItemWithTrigger={false}>{choices.map(entry => <SelectItem key={entry.value} value={entry.value}>{entry.label}</SelectItem>)}</SelectContent>
      </Select>
      {kind === "kpved" && value && <Button type="button" variant="outline" disabled={disabled} onClick={() => select(null)}>{t("clearMapping")}</Button>}
    </div>
    {!available ? <p className="text-sm text-muted-foreground">{t("selectCommodityFirst")}</p>
      : options.isFetching ? <p role="status" className="text-sm">{t("loading")}</p>
      : options.isError ? <p role="status" className="text-sm">{t("failed")}</p>
      : options.data?.hasMore ? <p className="text-sm text-muted-foreground">{t("refineMapping")}</p>
      : choices.length === 0 ? <p className="text-sm text-muted-foreground">{t("noMappings")}</p> : null}
  </div>;
}
