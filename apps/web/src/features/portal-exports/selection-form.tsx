import {
  AGAR_PROGRAM_STATUSES,
  COMMODITY_GROUPS,
  PROFILE_TIERS,
  UPDATE_STATUSES,
  catalogFilterSchema,
  catalogDownloadContext,
  type PortalExportSelection,
  type PortalSubscriptionView,
  type DictionaryChoicesPage,
} from "@imbc/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useLocale, useTranslations } from "use-intl";
import { downloadLink, scopeDenied } from "@/features/export-subscriptions/api";
import { useDictionaryFilter } from "@/features/catalogue/use-dictionary-filter";
import { catalogSessionProof, readCatalog } from "@/features/catalog-downloads/session-proof";
import { catalogExportPreviewSchema } from "@/features/catalog-downloads/preview";

import { meKey, type Me } from "@/lib/session";
import { Button } from "@/portal/ui/button";
import { Panel } from "@/portal/ui/panel";
import { Filter } from "@/portal/ui/filter";
import { Icon } from "@/portal/ui/icon";
import { usePortalFormat } from "@/portal/ui/use-portal-format";
import { saveSelection, type Scope } from "./api";

const css =
  "w-full h-9 px-3 rounded-[8px] bg-white border border-border text-[13px] text-slate-900 focus:outline-none focus:border-primary";
const fieldKeys = [
  "tnved",
  "kpved",
  "headcountMin",
  "headcountMax",
  "certValidUntil",
  "verifiedFrom",
  "verifiedTo",
] as const;
const boolKeys = ["surveyed", "unifiedRegister", "certAnyStatus"] as const;
export function ExportSelectionForm({
  scope,
  me,
  mode,
  record,
  onClose,
  onSaved,
  onDenied,
}: {
  scope: Scope;
  me: Me;
  mode: "create" | "edit" | "once";
  record?: PortalSubscriptionView;
  onClose: () => void;
  onSaved: () => void;
  onDenied: () => void;
}) {
  const t = useTranslations("portalExports"),
    old = useTranslations("exportSubscriptions"),
    fresh = useTranslations("catalog.status"),
    fmt = usePortalFormat(),
    locale = useLocale();
  const client = useQueryClient(),
    live = useRef(false);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const activity = useTranslations("privateWork");
  const prefix = mode === "once" ? "export" : "subscription",
    once = mode === "once",
    id = once ? "final-export-form" : "final-subscription-form";
  const [name, setName] = useState(record?.name ?? (once ? t("defaultReport") : "")),
    [format, setFormat] = useState<"csv" | "xlsx">(record?.format ?? "xlsx"),
    [period, setPeriod] = useState(record?.period ?? "weekly");
  const [selection, setSelection] = useState<PortalExportSelection>(record?.filters ?? { sort: "name" }),
    [reported, setReported] = useState(false),
    [unknown, setUnknown] = useState(false);
  const [debounced, setDebounced] = useState(selection);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(selection), 250);
    return () => clearTimeout(id);
  }, [selection]);
  const op = useRef(crypto.randomUUID()),
    sending = useRef(false);
  const set = (k: string, v: unknown) =>
    setSelection((s) => {
      const next = { ...s };
      if (v === "" || v === undefined || (Array.isArray(v) && !v.length)) delete (next as Record<string, unknown>)[k];
      else Object.assign(next, { [k]: v });
      return next;
    });
  const authority = {
    identity: catalogDownloadContext(me.user),
    proof: client.getQueryState(meKey)?.dataUpdateCount ?? -1,
  };
  const type = useDictionaryFilter({
    authority,
    kind: "commodity_type",
    selected: selection.type ?? [],
    enabled: true,
  });
  const oked = useDictionaryFilter({ authority, kind: "oked", selected: selection.oked ?? [], enabled: true });
  const dict = async (kind: string, signal: AbortSignal) => {
    const rows: DictionaryChoicesPage["items"] = [];
    for (let n = 1; ; n++) {
      const params = new URLSearchParams({ lang: locale, page: String(n), pageSize: "100" });
      const page = await readCatalog<DictionaryChoicesPage>(
        client,
        authority,
        "/v1/dictionaries/" + kind + "/choices?" + params,
        signal,
      );
      rows.push(...page.items);
      if (!page.items.length || rows.length >= page.total) return rows;
    }
  };
  const choices = useQuery({
    queryKey: ["export-choices", scope, authority.proof, locale],
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      const [region, cert] = await Promise.all(["region", "certificate_type"].map((k) => dict(k, signal)));
      return { region, cert };
    },
  });
  const legacy = record?.groupAndType === "independent";
  const valid = catalogFilterSchema.safeParse(selection);
  const preview = useQuery({
    queryKey: ["export-draft-preview", scope, authority.proof, debounced, record?.id],
    gcTime: 0,
    retry: false,
    enabled: catalogFilterSchema.safeParse(debounced).success,
    queryFn: async ({ signal }) =>
      catalogExportPreviewSchema.parse(
        await readCatalog(
          client,
          authority,
          record ? "/v1/catalog/subscriptions/" + record.id + "/preview" : "/v1/catalog/exports/preview",
          signal,
          { method: "POST", json: record ? { ...scope, filters: debounced } : debounced },
        ),
      ),
  });
  const write = useMutation({
    retry: false,
    mutationFn: () =>
      saveSelection(
        scope,
        { name: name.trim(), format, period, filters: selection, operationId: op.current },
        mode,
        record,
      ),
    onSuccess: (result) => {
      if (!live.current || !catalogSessionProof(client, catalogDownloadContext(me.user))?.current()) return;
      if ("source" in result && result.fileId) {
        const a = document.createElement("a");
        a.href = downloadLink(scope, result.fileId);
        a.download = "";
        document.body.append(a);
        a.click();
        a.remove();
      }
      onSaved();
    },
    onError: (error) => {
      if (scopeDenied(error)) onDenied();
      else setUnknown(true);
    },
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    if (sending.current || unknown) return;
    setReported(true);
    if (
      !name.trim() ||
      !valid.success ||
      (once && (!preview.data || preview.isError || debounced !== selection || preview.data.rowCount === 0))
    )
      return;
    sending.current = true;
    write.mutate(undefined, {
      onSettled: () => {
        sending.current = false;
      },
    });
  }
  function options(key: "region" | "type" | "cert" | "oked" | "group" | "tier" | "updateStatus" | "worksWith" | "work") {
    if (key === "work") return (["cooperation", "visits", "notes"] as const).map(value=>({value,label:activity(`title.${value === "notes" ? "note" : value === "visits" ? "visit" : value}`)}));
    if (key === "group" || key === "tier" || key === "updateStatus" || key === "worksWith")
      return (
        key === "group"
          ? COMMODITY_GROUPS
          : key === "tier"
            ? PROFILE_TIERS
            : key === "updateStatus"
              ? UPDATE_STATUSES
              : [0, 1, 2, 3]
      ).map((v) => ({ value: v, label: key === "updateStatus" ? fresh(String(v)) : String(v) }));
    if (key === "type" || key === "oked") return (key === "type" ? type : oked).options;
    const o = (choices.data?.[key] ?? []).map((x) => ({ value: x.code, label: x.name }));
    for (const v of selection[key] ?? []) {
      if (!o.some((x) => x.value === v)) o.push({ value: v, label: v });
    }
    return o;
  }
  const close = () => {
    if (!write.isPending) onClose();
  };
  return (
    <Panel
      open
      subscription
      title={t(mode)}
      kind={once ? "report-export" : mode === "edit" ? "subscription-edit" : "subscription-create"}
      icon={once ? "download-simple" : mode === "edit" ? "pencil-simple" : "calendar-plus"}
      onClose={close}
      footer={
        <>
          <Button label={old("cancel")} data-fa="close-panel" disabled={write.isPending} />
          <Button
            primary
            id={once ? "final-export-save" : "final-sub-save"}
            type="submit"
            form={id}
            icon={once ? "download-simple" : undefined}
            label={write.isPending ? t("saving") : t(once ? "generate" : "save")}
            disabled={
              write.isPending ||
              unknown ||
              (once && (!preview.data || preview.isError || debounced !== selection || preview.data.rowCount === 0))
            }
          />
        </>
      }
    >
      <form id={id} noValidate className="space-y-5" onSubmit={submit}>
        <fieldset className="space-y-5" disabled={write.isPending || unknown}>
          {!once && <p className="text-xs text-slate-500">{t("required")}</p>}
          <div>
            <label
              className="block text-[13px] font-medium text-slate-800 mb-1.5"
              htmlFor={once ? "final-export-name" : "final-sub-name"}
            >
              {t(once ? "reportName" : "subName")} *
            </label>
            <input
              id={once ? "final-export-name" : "final-sub-name"}
              className={css}
              required
              maxLength={100}
              value={name}
              onChange={(e) => setName(e.target.value)}
              aria-invalid={reported && !name.trim()}
            />
            {reported && !name.trim() && <p role="alert">{t("nameRequired")}</p>}
          </div>
          {!once && (
            <div>
              <span id="final-sub-period-label" className="block text-[13px] font-medium text-slate-800 mb-2">
                {t("period")} *
              </span>
              <div className="subscription-radio-group" role="radiogroup" aria-labelledby="final-sub-period-label">
                {(["daily", "weekly", "monthly"] as const).map((v) => (
                  <label className="subscription-radio" key={v}>
                    <input name="period" type="radio" checked={period === v} onChange={() => setPeriod(v)} />
                    <span>{old("periods." + v)}</span>
                  </label>
                ))}
              </div>
            </div>
          )}
          <div>
            <span id="final-sub-format-label" className="block text-[13px] font-medium text-slate-800 mb-2">
              {t("format")} *
            </span>
            <div className="subscription-radio-group" role="radiogroup" aria-labelledby="final-sub-format-label">
              {(["xlsx", "csv"] as const).map((v) => (
                <label className="subscription-radio" key={v}>
                  <input type="radio" name="format" checked={format === v} onChange={() => setFormat(v)} />
                  <span>{v.toUpperCase()}</span>
                </label>
              ))}
            </div>
          </div>
          {!once && (
            <div className="subscription-delivery" data-subscription-delivery>
              <Icon name="envelope-simple" />
              <div>
                <p>
                  {t("delivery")}: <strong>{me.user.email}</strong>
                </p>
                <small>{t("accountMail")}</small>
              </div>
            </div>
          )}
          <section className="space-y-3">
            <h3 className="text-[13px] font-semibold text-slate-800">{t("parameters")}</h3>
            <label className="block text-[13px]">
              <span>{t("q")}</span>
              <input
                className={css}
                id={prefix + "-selection-q"}
                value={selection.q ?? ""}
                onChange={(e) => set("q", e.target.value)}
              />
            </label>
            <div id={prefix + "-draft-facets"} className="subscription-draft-grid">
              {(["region", "group", "type", "cert", "tier", "updateStatus"] as const).map((k) => (
                <div key={k} className="subscription-draft-facet">
                  <span className="subscription-draft-label block text-[13px] font-medium text-slate-800 mb-1.5">
                    {t(k)}
                  </span>
                  <Filter
                    id={prefix + "-" + k}
                    label={t(k)}
                    query={k === "type" ? type.query : undefined}
                    status={k === "type" ? type.status : undefined}
                    options={options(k)}
                    value={selection[k] ?? []}
                    onChange={(v) => set(k, v)}
                  />
                </div>
              ))}
            </div>
            <details className="rounded-[8px] border border-border p-3">
              <summary className="text-[13px] font-medium cursor-pointer text-slate-700">{t("advanced")}</summary>
              <div className="subscription-draft-grid mt-3">
                {fieldKeys.map((k) => (
                  <label key={k}>
                    {t(k)}
                    <input
                      className={css}
                      value={selection[k] ?? ""}
                      type={
                        k.startsWith("headcount")
                          ? "number"
                          : k.startsWith("verified") || k === "certValidUntil"
                            ? "date"
                            : "text"
                      }
                      onChange={(e) =>
                        set(
                          k,
                          k.startsWith("headcount") && e.target.value !== "" ? Number(e.target.value) : e.target.value,
                        )
                      }
                    />
                  </label>
                ))}
                {boolKeys.map((k) => (
                  <label key={k}>
                    {t(k)}
                    <select
                      className={css}
                      value={selection[k] === undefined ? "" : String(selection[k])}
                      onChange={(e) => set(k, e.target.value === "" ? undefined : e.target.value === "true")}
                    >
                      <option value="">{t("all")}</option>
                      <option value="true">{t("yes")}</option>
                      <option value="false">{t("no")}</option>
                    </select>
                  </label>
                ))}
                {(["worksWith", "oked", "work"] as const).map((k) => (
                  <div key={k}>
                    <span>{t(k)}</span>
                    <Filter
                      id={prefix + "-" + k}
                      label={t(k)}
                      query={k === "oked" ? oked.query : undefined}
                      status={k === "oked" ? oked.status : undefined}
                      options={options(k)}
                      value={selection[k] ?? []}
                      onChange={(v) => set(k, v)}
                    />
                  </div>
                ))}
                {once && (
                  <label>
                    {t("agarYear")}
                    <input
                      className={css}
                      type="number"
                      min={2000}
                      max={9999}
                      value={selection.agarYear ?? ""}
                      onChange={(e) => set("agarYear", e.target.value ? Number(e.target.value) : undefined)}
                    />
                  </label>
                )}
                {once && (
                  <>
                    <label>
                      {t("agarStatus")}
                      <select
                        className={css}
                        value={selection.agarStatus ?? ""}
                        disabled={!selection.agarYear}
                        onChange={(e) => set("agarStatus", e.target.value)}
                      >
                        <option value="">{t("all")}</option>
                        {AGAR_PROGRAM_STATUSES.map((v) => (
                          <option key={v} value={v}>
                            {t(v)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        checked={selection.productTier3 === true}
                        onChange={(e) => set("productTier3", e.target.checked || undefined)}
                      />{" "}
                      {t("productTier3")}
                    </label>
                  </>
                )}
              </div>
              <p className="text-xs text-slate-500 mt-2">{t(once ? "onceLimits" : "scheduledLimits")}</p>
            </details>
          </section>
          <div className="subscription-draft-preview" role="status">
            {legacy && <p>{t("legacyMatch")}</p>}
            {!valid.success
              ? t("invalid")
              : preview.data
                ? t("preview", {
                    companies: fmt.number(preview.data.profileCount),
                    rows: fmt.number(preview.data.rowCount),
                  })
                : preview.isError
                  ? t("previewError")
                  : t("loading")}
          </div>
          {once && <p className="text-xs text-slate-500">{t("oneRow")}</p>}
        </fieldset>
        {write.isError && (
          <p role="alert" className="text-xs text-red-700">
            {t("uncertain")}
          </p>
        )}
      </form>
    </Panel>
  );
}
