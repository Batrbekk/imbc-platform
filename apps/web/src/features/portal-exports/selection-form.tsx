import { inputClass as css } from "@/portal/ui/field";
import { DatePicker } from "@/portal/ui/date-picker";
import {
  AGAR_PROGRAM_STATUSES,
  CATALOG_GROUP_VALUES,
  PROFILE_TIERS,
  UPDATE_STATUSES,
  catalogFilterSchema,
  catalogOverviewSchema,
  createExportSubscriptionSchema,
  exportRegistryConsistent,
  catalogDownloadContext,
  type PortalExportSelection,
  type PortalSubscriptionView,
  type DictionaryChoicesPage,
} from "@imbc/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useContext, useEffect, useRef, useState, type FormEvent } from "react";
import { UNSAFE_DataRouterContext } from "react-router";
import { ApiError } from "@/lib/api";
import { useLocale, useTranslations } from "use-intl";
import { downloadLink, scopeDenied } from "@/features/export-subscriptions/api";
import { withStKzChoice } from "@/features/catalogue/certificate-filter";
import { useDictionaryFilter } from "@/features/catalogue/use-dictionary-filter";
import { catalogSessionProof, readCatalog } from "@/features/catalog-downloads/session-proof";
import { catalogExportPreviewSchema } from "@/features/catalog-downloads/preview";

import { meKey, type Me } from "@/lib/session";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Button } from "@/portal/ui/button";
import { FilterChoice } from "@/portal/ui/filter-choice";
import { Panel } from "@/portal/ui/panel";
import { inactiveShown, toggleInactive } from "@/features/catalogue/catalogue-filters";
import { SMALL_SCREEN_QUERY } from "@/portal/ui/use-small-screen";
import { Filter } from "@/portal/ui/filter";
import { Icon } from "@/portal/ui/icon";
import { usePortalFormat } from "@/portal/ui/use-portal-format";
import { saveSelection, type Scope, type FormValues } from "./api";

const labelCss = "block text-[13px] font-medium text-slate-800 mb-1.5";
const fieldKeys = [
  "tnved",
  "kpved",
  "headcountMin",
  "headcountMax",
  "verifiedFrom",
  "verifiedTo",
  "certValidUntil",
] as const;
const exportDraftSchema = catalogFilterSchema.refine(exportRegistryConsistent);
const boolKeys = ["unifiedRegister", "certAnyStatus"] as const;
export function ExportSelectionForm({
  scope,
  me,
  mode,
  record,
  onClose,
  onSaved,
  onDenied,
  initialFilters,
  visible = true,
  onAcknowledgedOutOfView,
}: {
  scope: Scope;
  me: Me;
  mode: "create" | "edit" | "once";
  record?: PortalSubscriptionView;
  onClose: () => void;
  onSaved: () => void;
  onDenied: () => void;
  initialFilters?: PortalExportSelection;
  visible?: boolean;
  onAcknowledgedOutOfView?: () => void;
}) {
  const t = useTranslations("portalExports"),
    old = useTranslations("exportSubscriptions"),
    cat = useTranslations("portal.catalogue"), overview=useTranslations("portal.overview"),
    fresh = useTranslations("catalog.status"),
    fmt = usePortalFormat(),
    ui = useTranslations("portal.ui"),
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
  const [selection, setSelection] = useState<PortalExportSelection>(() => {
    const saved: PortalExportSelection = record?.filters ?? initialFilters ?? { sort: "name" };
    if (saved.unifiedRegister === undefined || !exportRegistryConsistent(saved)) return saved;
    const { unifiedRegister, ...rest } = saved;
    return { ...rest, eondiris: unifiedRegister ? "yes" : "no" };
  }),
    [reported, setReported] = useState(false);
  const [debounced, setDebounced] = useState(selection);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(selection), 250);
    return () => clearTimeout(id);
  }, [selection]);
  const router = useContext(UNSAFE_DataRouterContext)?.router;
  const sent = useRef<FormValues | null>(null);
  const currentIntent = useRef<() => boolean>(() => false);
  const [operationId] = useState(() => crypto.randomUUID()),
    sending = useRef(false);
  const set = (k: string, v: unknown) =>
    setSelection((s) => {
      const next = { ...s };
      // The primary and advanced registry controls describe the same predicate. A deliberate change replaces both.
      if (k === "eondiris" || k === "unifiedRegister") { delete next.eondiris; delete next.unifiedRegister; }
      if (v === "" || v === undefined || (Array.isArray(v) && !v.length)) delete (next as Record<string, unknown>)[k];
      else if (k === "unifiedRegister") next.eondiris = v ? "yes" : "no";
      else Object.assign(next, { [k]: v });
      return next;
    });
  // P1-07: «Tier 3» — как в каталоге (`catalogue-toolbar`): уровень компании Tier 3 или текущая продукция Tier 3,
  // то есть tier=tier_3 и productTier3=true. Сохранённая выборка открывается с исходными ключами: productTier3
  // меняется, только когда пользователь сам включает или снимает Tier 3.
  const tierValue = [...new Set([...(selection.tier ?? []), ...(selection.productTier3 === true ? ["tier_3" as const] : [])])];
  const setTier = (next: readonly string[]) =>
    setSelection((s) => {
      const was = (s.tier ?? []).includes("tier_3") || s.productTier3 === true,
        on = next.includes("tier_3");
      const base = next.filter((v): v is "tier_1" | "tier_2" => v === "tier_1" || v === "tier_2");
      const tier = on && (!was || (s.tier ?? []).includes("tier_3")) ? [...base, "tier_3" as const] : base;
      const draft: PortalExportSelection = { ...s, tier };
      if (on && !was) draft.productTier3 = true;
      if (!on && was) delete draft.productTier3;
      if (!tier.length) delete draft.tier;
      return draft;
    });
  const authority = {
    identity: catalogDownloadContext(me.user),
    proof: client.getQueryState(meKey)?.dataUpdateCount ?? -1,
  };
  const type = useDictionaryFilter({
    authority,
    kind: "commodity_type",
    selected: selection.type ?? [],
    enabled: visible,
    // Замечания IMBC 03.12.2026 (5, 7): виды выбранных групп, которые предлагает каталог.
    groups: selection.group ?? [],
    offered: true,
  });
  /** Выбор группы снимает виды других групп: такое сочетание ничего не находит (замечание 5 от 03.12.2026). */
  const setGroups = (groups: string[]) =>
    setSelection((s) => {
      const next = { ...s } as PortalExportSelection & Record<string, unknown>;
      if (groups.length) next.group = groups as PortalExportSelection["group"]; else delete next.group;
      const kept = (s.type ?? []).filter((code) => { const owner = type.groupOf(code); return !groups.length || owner === undefined || groups.includes(owner??"none"); });
      if (kept.length) next.type = kept; else delete next.type;
      return next;
    });
  const oked = useDictionaryFilter({ authority, kind: "oked", selected: selection.oked ?? [], enabled: visible });
  // P1-07: the year of the AGAR programme is the roster year of the overview (`agar.year`, OPR-31…34), the same one the
  // overview drilldown puts into the catalogue. A saved selection keeps its own year. No roster for the role — no facet.
  const roster = useQuery({
    queryKey: ["export-agar-year", authority.identity, authority.proof, locale],
    gcTime: 0,
    retry: false,
    enabled: visible && selection.agarYear === undefined,
    queryFn: async ({ signal }) =>
      catalogOverviewSchema.parse(
        await readCatalog(client, authority, "/v1/dashboard/overview?" + new URLSearchParams({ lang: locale }), signal),
      ).agar?.year ?? null,
  });
  const agarYear = selection.agarYear ?? roster.data ?? undefined;
  const setAgar = (value: string) =>
    setSelection((s) => {
      const next = { ...s };
      delete next.agarStatus;
      if (!value || agarYear === undefined) delete next.agarYear;
      else {
        next.agarYear = agarYear;
        if (value !== "all") next.agarStatus = value as (typeof AGAR_PROGRAM_STATUSES)[number];
      }
      return next;
    });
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
    enabled: visible,
    queryFn: async ({ signal }) => {
      const [region, cert] = await Promise.all(["region", "certificate_type"].map((k) => dict(k, signal)));
      return { region, cert };
    },
  });
  const legacy = record?.groupAndType === "independent";
  const valid = exportDraftSchema.safeParse(selection);
  const preview = useQuery({
    queryKey: ["export-draft-preview", scope, authority.proof, debounced, record?.id],
    gcTime: 0,
    retry: false,
    enabled: visible && exportDraftSchema.safeParse(debounced).success,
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
    mutationFn: (values: FormValues) => saveSelection(scope, values, mode, record),
    onSuccess: (result) => {
      if (!live.current) return;
      if (!currentIntent.current()) {
        onAcknowledgedOutOfView?.();
        return;
      }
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
      if (live.current && currentIntent.current() && scopeDenied(error)) onDenied();
    },
  });
  const denied = scopeDenied(write.error);
  const conflict = write.error instanceof ApiError && write.error.code === "subscription_operation_conflict";
  const uncertain =
    write.isError && !denied && !conflict && (!(write.error instanceof ApiError) || write.error.status >= 500);
  const locked = write.isPending || denied || conflict || uncertain;
  const mobileCreation=mode==="create" && !!initialFilters && me.user.role==="operator";
  function submit(e: FormEvent) {
    e.preventDefault();
    if (
      (!mobileCreation && window.matchMedia(SMALL_SCREEN_QUERY).matches) ||
      sending.current ||
      denied ||
      conflict ||
      !visible ||
      (router && router.state.navigation.state !== "idle")
    )
      return;
    const proof = catalogSessionProof(client, catalogDownloadContext(me.user)),
      locationKey = router?.state.location.key;
    if (!proof?.current()) return;
    currentIntent.current = () =>
      !!proof.current() &&
      (mobileCreation || !window.matchMedia(SMALL_SCREEN_QUERY).matches) &&
      (!router || (router.state.navigation.state === "idle" && router.state.location.key === locationKey));
    setReported(true);
    if (
      !name.trim() ||
      !valid.success ||
      (once && (!preview.data || preview.isError || debounced !== selection || preview.data.rowCount === 0))
    )
      return;
    const values = uncertain
      ? sent.current
      : { name: name.trim(), format, period, filters: selection, operationId };
    if (!values || (mode === "create" && !createExportSubscriptionSchema.safeParse({ ...scope, ...values }).success))
      return;
    sent.current = values;
    sending.current = true;
    write.mutate(values, {
      onSettled: () => {
        sending.current = false;
      },
    });
  }
  function options(
    key: "region" | "type" | "cert" | "oked" | "group" | "tier" | "updateStatus" | "worksWith" | "work" | "surveyed" | "eondiris",
  ) {
    // `subscriptionFacetOptions` прототипа: «Обследование площадки» — «Проведено» / «Не проведено», «e-Ondiris» — «Есть данные» / «Нет данных».
    if (key === "surveyed")
      return [
        { value: "yes", label: t("surveyDone") },
        { value: "no", label: t("surveyMissing") },
      ];
    if (key === "eondiris")
      return [
        { value: "yes", label: cat("eondirisYes") },
        { value: "no", label: cat("eondirisNo") },
      ];
    if (key === "work")
      return (["cooperation", "visits", "notes"] as const).map((value) => ({
        value,
        label: activity(`title.${value === "notes" ? "note" : value === "visits" ? "visit" : value}`),
      }));
    if (key === "group" || key === "tier" || key === "updateStatus" || key === "worksWith")
      return (
        key === "group"
          ? CATALOG_GROUP_VALUES
          : key === "tier"
            ? PROFILE_TIERS
            : key === "updateStatus"
              ? UPDATE_STATUSES
              : [0, 1, 2, 3]
      ).map((v) => ({
        value: v,
        label:
          key === "updateStatus"
            ? fresh(String(v))
            : key === "tier"
              ? cat("tier." + v)
              : key === "group"
                ? v==="none" ? overview("ungrouped") : cat("groupValue", { group: String(v) })
                : typeof v === "number"
                  ? fmt.number(v)
                  : String(v),
      }));
    if (key === "type" || key === "oked") return (key === "type" ? type : oked).options;
    // SYS-07: регион — названием, не кодом. Пока справочник формы грузится, подпись берётся из справочника каталога, если он
    // уже прочитан (окно открыто из каталога), иначе — «Загрузка…»; код без записи справочника — «—».
    const cached = key === "region"
      ? client.getQueryData<DictionaryChoicesPage>(["catalog", authority.identity, "dictionary", "region", locale])?.items ?? []
      : [];
    const items = (choices.data?.[key] ?? cached).map((x) => ({ value: x.code, label: x.name }));
    const o = key === "cert" ? withStKzChoice(items, cat("stKzCertificate")) : items;
    for (const v of selection[key] ?? []) {
      if (!o.some((x) => x.value === v))
        o.push({ value: v, label: key !== "region" ? v : choices.isPending ? ui("loading") : "—" });
    }
    return o;
  }
  /** Два варианта «да / нет» в фильтре прототипа: выбран один — условие, оба или ни одного — без условия. */
  const pair = (values: readonly string[]) => (values.length === 1 ? values[0] : undefined);
  type MainFacet = "region" | "group" | "type" | "cert" | "surveyed" | "tier" | "work" | "updateStatus" | "eondiris";
  const facetValue = (k: MainFacet): readonly (string | number)[] =>
    k === "tier"
      ? tierValue
      : k === "surveyed"
        ? selection.surveyed === undefined ? [] : [selection.surveyed ? "yes" : "no"]
        : k === "eondiris"
          ? selection.eondiris ? [selection.eondiris] : []
          : (selection[k] ?? []);
  const setFacet = (k: MainFacet, v: string[]) => {
    if (k === "tier") setTier(v);
    else if (k === "group") setGroups(v);
    else if (k === "surveyed") set("surveyed", pair(v) === undefined ? undefined : pair(v) === "yes");
    else if (k === "eondiris") set("eondiris", pair(v));
    else set(k, v);
  };
  const facets = ["region", "group", "type", "cert", "tier", "updateStatus", "oked", "worksWith", "work"] as const;
  const chips: { key: string; label: string; clear: () => void }[] = [];
  for (const key of facets) {
    for (const value of key === "tier" ? tierValue : (selection[key] ?? [])) {
      const selected = options(key).find((o) => o.value === value);
      const label = cat("selectionChip", { label: t(key), value: selected?.label ?? String(value) });
      chips.push({
        key: key + ":" + value,
        label,
        clear: () =>
          key === "tier"
            ? setTier(tierValue.filter((v) => v !== value))
            : set(
                key,
                (selection[key] as readonly (string | number)[]).filter((v) => v !== value),
              ),
      });
    }
  }
  if (selection.agarYear !== undefined)
    chips.push({
      key: "agar",
      label: selection.agarStatus ? t("agarChip", { status: t(selection.agarStatus) }) : t("agarAll"),
      clear: () => setAgar(""),
    });
  for (const key of ["q", ...fieldKeys, "surveyed", ...boolKeys, "productTier3", "adata", "eondiris"] as const) {
    const value = selection[key];
    // Tier 3 продукции входит в чип «Уровень: Tier 3»; отдельно показывается только явное «нет».
    if (value === undefined || value === "" || (key === "productTier3" && value === true)) continue;
    const display =
      key === "surveyed"
        ? t(value ? "surveyDone" : "surveyMissing")
        : key === "eondiris"
          ? cat(value === "yes" ? "eondirisYes" : "eondirisNo")
          : typeof value === "boolean"
        ? t(value ? "yes" : "no")
        : typeof value === "number"
          ? fmt.number(value)
          : key === "adata"
              ? cat(value === "yes" ? "adataYes" : "adataNo")
            : key.startsWith("verified") || key === "certValidUntil"
              ? fmt.date(value)
              : String(value);
    chips.push({
      key,
      label: cat("selectionChip", { label: t(key), value: display }),
      clear: () =>
        setSelection((draft) => {
          const next = { ...draft };
          delete next[key];
          return next;
        }),
    });
  }
  const advancedField = (k: typeof fieldKeys[number]) => (
    <div key={k} className="block min-w-0">
      <label id={prefix + "-" + k + "-label"} htmlFor={prefix + "-" + k} className={labelCss}>{t(k)}</label>
      {k === "verifiedFrom" || k === "verifiedTo" || k === "certValidUntil" ? (
        <DatePicker id={prefix + "-" + k} value={selection[k] ?? ""} onValueChange={(day) => set(k, day)} />
      ) : (
        <input id={prefix + "-" + k} className={css} value={selection[k] ?? ""}
          type={k.startsWith("headcount") ? "number" : "text"}
          onChange={(e) => set(k, k.startsWith("headcount") && e.target.value !== "" ? Number(e.target.value) : e.target.value)} />
      )}
    </div>
  );
  const close = () => {
    if (!write.isPending) onClose();
  };
  return (
    <Panel
      open={visible}
      subscription
      title={t(mode === "edit" ? "editTitle" : mode)}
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
              denied ||
              conflict ||
              (once && (!preview.data || preview.isError || debounced !== selection || preview.data.rowCount === 0))
            }
          />
        </>
      }
    >
      <form id={id} noValidate className="space-y-5" onSubmit={submit}>
        <fieldset className="space-y-5" disabled={locked}>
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
              placeholder={once ? undefined : t("subNamePlaceholder")}
              value={name}
              onChange={(e) => setName(e.target.value)}
              aria-invalid={reported && !name.trim()}
            />
            {reported && !name.trim() && <p role="alert" className="text-xs text-red-700 mt-1">{t(once ? "nameRequired" : "subNameRequired")}</p>}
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
              <span className={labelCss}>{t("q")}</span>
              <input
                className={css}
                id={prefix + "-selection-q"}
                value={selection.q ?? ""}
                onChange={(e) => set("q", e.target.value)}
              />
            </label>
            <div id={prefix + "-draft-facets"} className="subscription-draft-grid">
              {/* `subKeys` прототипа: регион, группа, вид, сертификат, обследование, Tier, работа с компанией, актуальность,
                  e-Ondiris, AGAR. Условия — ключи общего фильтра каталога (`catalogFilterSchema`), те же, что у поиска. */}
              {(["region", "group", "type", "cert", "surveyed", "tier", "work", "updateStatus", "eondiris"] as const).map((k) => (
                <div key={k} className="subscription-draft-facet">
                  <span id={prefix+"-label-"+k} className="subscription-draft-label block text-[13px] font-medium text-slate-800 mb-1.5">
                    {t(k)}
                  </span>
                  <Filter
                    id={prefix + "-" + k}
                    label={t(k)}
                    descriptionId={prefix+"-label-"+k}
                    idleText={cat("unifiedAny")}
                    query={k === "type" ? type.query : undefined}
                    status={k === "type" ? type.status : undefined}
                    options={options(k)}
                    value={[...facetValue(k)]}
                    onChange={(v) => setFacet(k, v.map(String))}
                  />
                </div>
              ))}
              {/* P1-07 (ретест 04.12.2026): «Программа AGAR» — одна грань среди основных, как `subKeys` прототипа. Условие —
                  общий контракт каталога: год программы (agarYear) и, если выбран, статус участника (agarStatus). */}
              {agarYear !== undefined ? (
                <div className="subscription-draft-facet">
                  <span id={prefix + "-label-agar"} className="subscription-draft-label block text-[13px] font-medium text-slate-800 mb-1.5">
                    {t("agar")}
                  </span>
                  <FilterChoice
                    id={prefix + "-agar"}
                    label={t("agar")}
                    value={selection.agarYear === undefined ? "" : (selection.agarStatus ?? "all")}
                    options={[
                      { value: "", label: cat("unifiedAny") },
                      { value: "all", label: t("agarAll") },
                      ...AGAR_PROGRAM_STATUSES.map((v) => ({ value: v, label: t(v) })),
                    ]}
                    onChange={setAgar}
                    idleText={cat("unifiedAny")}
                  />
                </div>
              ) : null}
            </div>
            {once && <div className="flex items-center gap-2 text-[13px] text-slate-700">
              <Checkbox
                id={prefix + "-selection-include"}
                checked={inactiveShown(selection.updateStatus ?? [])}
                onCheckedChange={(checked) => set("updateStatus", toggleInactive(selection.updateStatus ?? [], checked))}
              />
              <label htmlFor={prefix + "-selection-include"} className="cursor-pointer">{cat(me.user.role==="operator"?"includeUnresponsive":"inactive")}</label>
            </div>}
            {/* Раскрывающийся блок — Collapsible shadcn/ui вместо нативного `<details>`; поля в оформлении формы. */}
            <Collapsible className="rounded-[8px] border border-border">
              <CollapsibleTrigger className="flex w-full items-center justify-between gap-3 rounded-[8px] px-3 py-2.5 text-left text-[13px] font-medium text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-ring [&[data-panel-open]>i]:rotate-180">
                {t("advanced")}<Icon name="caret-down" className="text-slate-500 transition-transform" />
              </CollapsibleTrigger>
              <CollapsibleContent className="border-t border-border p-3">
              <div className="subscription-draft-grid">
                {fieldKeys.filter(k => k !== "verifiedFrom" && k !== "verifiedTo" && k !== "certValidUntil").map(advancedField)}
                <div role="group" aria-labelledby={prefix + "-verifiedFrom-label " + prefix + "-verifiedTo-label"}
                  className="subscription-draft-grid col-span-full">
                  {advancedField("verifiedFrom")}
                  {advancedField("verifiedTo")}
                </div>
                {advancedField("certValidUntil")}
                {boolKeys.map((k) => (
                  <div key={k} className="subscription-draft-facet min-w-0">
                    <span className={labelCss}>{t(k)}</span>
                    <FilterChoice
                      id={prefix + "-" + k}
                      label={t(k)}
                      value={k === "unifiedRegister" && selection[k] === undefined && selection.eondiris !== undefined ? String(selection.eondiris === "yes") : selection[k] === undefined ? "" : String(selection[k])}
                      options={[{ value: "", label: t("all") }, { value: "true", label: t("yes") }, { value: "false", label: t("no") }]}
                      onChange={(v) => set(k, v === "" ? undefined : v === "true")}
                      idleText={t("all")}
                    />
                  </div>
                ))}
                {(["worksWith", "oked"] as const).map((k) => (
                  <div key={k} className="subscription-draft-facet min-w-0">
                    <span className={labelCss}>{t(k)}</span>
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
                {/* P1-07: «Проверка Adata» — в разовой выгрузке и в подписке, как в поиске каталога. */}
                <div className="subscription-draft-facet min-w-0">
                  <span className={labelCss}>{t("adata")}</span>
                  <FilterChoice
                    id={prefix + "-adata"}
                    label={t("adata")}
                    value={selection.adata ?? ""}
                    options={[
                      { value: "", label: cat("adataAny") },
                      { value: "yes", label: cat("adataYes") },
                      { value: "no", label: cat("adataNo") },
                    ]}
                    onChange={(v) => set("adata", v === "yes" || v === "no" ? v : undefined)}
                    idleText={cat("adataAny")}
                  />
                </div>
              </div>
              <p className="text-xs text-slate-500 mt-2">{t("selectionLimits")}</p>
              </CollapsibleContent>
            </Collapsible>
            <div id={prefix + "-draft-chips"}>
              {chips.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  {chips.map((chip) => (
                    <button
                      type="button"
                      key={chip.key}
                      data-fa="selection-clear"
                      aria-label={cat("removeChip", { label: chip.label })}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[7px] bg-primary-soft border border-primary-border text-primary text-xs font-medium text-left"
                      onClick={chip.clear}
                    >
                      <span>{chip.label}</span>
                      <Icon name="x" />
                    </button>
                  ))}
                  <Button
                    small
                    label={t("reset")}
                    data-fa="selection-reset"
                    onClick={() => setSelection({ sort: "name" })}
                  />
                </div>
              )}
            </div>
          </section>
          <div id={prefix + "-draft-preview"} className="subscription-draft-preview" role="status" aria-live="polite">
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
          {mode === "create" &&
            reported &&
            name.trim() &&
            !createExportSubscriptionSchema.safeParse({
              ...scope,
              name: name.trim(),
              format,
              period,
              filters: selection,
              operationId,
            }).success && <p role="alert">{old("invalid")}</p>}
        </fieldset>
        {write.isError && (
          <p role="alert" className="text-xs text-red-700">
            {old(denied ? "scopeChanged" : conflict ? "operationConflict" : uncertain ? "retrySame" : "error")}
          </p>
        )}
      </form>
    </Panel>
  );
}
