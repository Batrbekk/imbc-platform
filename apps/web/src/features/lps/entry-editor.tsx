import { KzPhoneInput } from "@/portal/ui/kz-phone-input";
import { normalizeKazakhstanPhone } from "@imbc/contracts";
import { DatePicker } from "@/portal/ui/date-picker";
import { FilePicker, PickedFile } from "@/portal/ui/file-picker";
import { ProjectAttachmentLink } from "./project-attachment";
import { ManufacturerProfilePicker } from "./manufacturer-profile-picker";
import { MAX_FILE_BYTES, LPS_POTENTIALS, entryDisplayName, type DictionaryChoicesPage, type DictionaryCode } from "@imbc/contracts";
import { lpsOutsideEntrySchema, lpsEntryWriteSchema, type LpsCompanyRead, type LpsEntryRead } from "@imbc/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "use-intl";
import { useFormat } from "@/i18n/format";
import { api, ApiError } from "@/lib/api";
import { Panel } from "@/portal/ui/panel";
import { Field, inputClass } from "@/portal/ui/field";
import { fieldErrorId, fieldInvalidProps, useFocusFirstInvalid } from "@/portal/ui/field-a11y";
import { FormGrid } from "@/portal/ui/form-grid";
import { Disclosure } from "@/portal/ui/disclosure";
import { SearchCombobox } from "@/portal/ui/search-combobox";
import { Button } from "@/portal/ui/button";
import { lpsApi } from "./api";
import { useLpsAuthority, mayLinkProfile } from "./authority";
import type { LpsChoice } from "./controls";
import { lpsDraftInput, lpsEntryDraft, reorderLps } from "./data";
import { LpsError } from "./feedback";
import { useStageName } from "@/features/lps-operator/name";

/*
 * Форма проекта LPS в вёрстке прототипа (`js/roles/sme.js`, `projects()`): «Выбрать из списка производителей /
 * Вне каталога», компания или её название, объект локализации,
 * регион, товарный вид, стадия и потенциал радиокнопками, план запуска — в боковой панели. Поля реестра из ТЗ,
 * которых в макете нет (LPS-03…06: тип записи, места, контакты, инвестиции, рабочие места, дата, комментарий,
 * связь с профилем производителя, другие товарные виды), сохранены в раскрывающемся блоке под основными полями.
 * Форма общая для эксперта и директора IMBC.
 */
type Option = { id: string; label: string; choice: LpsChoice };

// Contract paths for list items and attachments are normalized to the field that can correct them.
function fieldPath(source: string) {
  const path = source.replace(/^entry\./, "");
  if (/^(companyId|outsideCompanyName|scopeDescription|statusId|sourceTypeId|manufacturerProfileId|plannedLaunch|lastUpdatedOn|investmentUsd|newJobs|comment|potential)$/.test(path)) return path;
  if (/^commodityTypeIds(?:\.\d+)?$/.test(path)) return "commodityTypeIds";
  if (/^locations\.\d+(?:\.(city|regionId))?$/.test(path) || /^contacts\.\d+(?:\.(fullName|roleTitle|emails\.\d+|phones\.\d+))?$/.test(path)) return path;
  return "";
}

function useChoices(kind: DictionaryCode, query: string, enabled = true) {
  const authority = useLpsAuthority(),
    locale = useLocale() as "en" | "ru" | "kk";
  return useQuery({
    queryKey: [...authority.key, "reference", kind, locale, query, 1],
    enabled: authority.visible && enabled,
    gcTime: 0,
    queryFn: ({ signal }) =>
      authority.read(signal, () =>
        api<DictionaryChoicesPage>(
          `/v1/dictionaries/${kind}/choices?${new URLSearchParams({ q: query, lang: locale, page: "1", pageSize: "100", scope: "lps" })}`,
          { signal },
        ),
      ),
  });
}
const toOption = (item: { id: string; code: string; name: string }, locale: "en" | "ru" | "kk"): Option => ({
  id: item.id,
  label: item.name,
  choice: { id: item.id, code: item.code, names: { en: null, ru: null, kk: null, [locale]: item.name }, retiredAt: null },
});

/** `combo()` прототипа: поле поиска со списком; значение — элемент справочника. */
function RefCombo({ kind, id, value, known, disabled, invalid, onChange }: {
  kind: DictionaryCode; id: string; value: string | null; known: readonly LpsChoice[]; disabled?: boolean; invalid?: boolean;
  onChange: (id: string | null, choice?: LpsChoice) => void;
}) {
  const t = useTranslations("lpsProjects.form"),
    locale = useLocale() as "en" | "ru" | "kk";
  const current = known.find((item) => item.id === value);
  const label = (choice: LpsChoice) => entryDisplayName(choice.names, locale, choice.code);
  const [input, setInput] = useState(current ? label(current) : ""),
    [query, setQuery] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQuery(current && input === label(current) ? "" : input.trim()), 250);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [input]);
  const result = useChoices(kind, query, !disabled);
  const options = (result.data?.items ?? []).map((item) => toOption(item, locale));
  const selected = current ? { id: current.id, label: label(current), choice: current } : null;
  return (
    <SearchCombobox<Option>
      id={id}
      items={options}
      value={selected}
      inputValue={input}
      disabled={disabled}
      invalid={invalid}
      describedBy={invalid ? fieldErrorId(id) : undefined}
      itemKey={(x) => x.id}
      itemLabel={(x) => x.label}
      placeholder={t("selectOne")}
      empty={t("noMatches")}
      onInputValueChange={(v) => {
        setInput(v);
        if (!v) onChange(null);
      }}
      onValueChange={(v) => {
        setInput(v?.label ?? "");
        onChange(v?.id ?? null, v?.choice);
      }}
    />
  );
}

/** Компания реестра LPS: поиск по названию на сервере, выбор из списка. */
function CompanyCombo({ id, value, selected, disabled, invalid, onChange }: {
  id: string; value: string; selected: LpsCompanyRead | null; disabled: boolean; invalid: boolean; onChange: (value: LpsCompanyRead | null) => void;
}) {
  const t = useTranslations("lpsProjects.form"),
    locale = useLocale(),
    authority = useLpsAuthority();
  const [input, setInput] = useState(selected?.name ?? ""),
    [query, setQuery] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQuery(selected && input === selected.name ? "" : input.trim()), 250);
    return () => clearTimeout(timer);
  }, [input, selected]);
  // A company created in the side editor replaces the typed text (state adjusted during render).
  const [shown, setShown] = useState(selected?.id ?? null);
  if ((selected?.id ?? null) !== shown) {
    setShown(selected?.id ?? null);
    setInput(selected?.name ?? "");
  }
  const result = useQuery({
    queryKey: [...authority.key, "companies", locale, query, 0],
    enabled: authority.visible,
    gcTime: 0,
    queryFn: ({ signal }) =>
      authority.read(signal, () =>
        lpsApi.companies(new URLSearchParams({ q: query, locale, offset: "0", limit: "50" }).toString(), signal),
      ),
  });
  const items = [...(result.data?.items ?? [])];
  if (selected && !items.some((item) => item.id === selected.id)) items.unshift(selected);
  const countries = (item: LpsCompanyRead) =>
    item.countries.length
      ? item.countries.map((country) => entryDisplayName(country.names, locale as "en" | "ru" | "kk", country.code)).join(", ")
      : "—";
  return (
    <>
      <SearchCombobox<LpsCompanyRead>
        id={id}
        items={items}
        value={selected && selected.id === value ? selected : null}
        inputValue={input}
        disabled={disabled || result.isError}
        invalid={invalid}
      describedBy={invalid ? fieldErrorId(id) : undefined}
        itemKey={(x) => x.id}
        itemLabel={(x) => x.name}
        itemDescription={countries}
        placeholder={t("selectOne")}
        empty={t("noMatches")}
        onInputValueChange={(v) => setInput(v)}
        onValueChange={(v) => {
          setInput(v?.name ?? "");
          onChange(v ?? null);
        }}
      />
      {result.isError ? <LpsError error={result.error} retry={() => void result.refetch()} /> : null}
    </>
  );
}

function Radios<T extends string>({ name, label, items, value, disabled, error, onChange }: {
  name: string; label: string; items: readonly (readonly [T, string])[]; value: T | null; disabled?: boolean; error?: string; onChange: (value: T) => void;
}) {
  return (
    <div className="sme-radios" role="radiogroup" id={name} aria-label={label} {...fieldInvalidProps(name,error)}>
      {items.map(([v, label]) => (
        <label key={v}>
          <input type="radio" name={name} value={v} checked={v === value} disabled={disabled} onChange={() => onChange(v)} />
          {label}
        </label>
      ))}
    </div>
  );
}

function Text({ id, label, value, onChange, disabled, multiline, type = "text", hint, error, inputMode, required }: {
  id: string; label: string; value: string; onChange: (value: string) => void; disabled?: boolean; multiline?: boolean;
  type?: string; hint?: string; error?: string; inputMode?: "decimal" | "numeric"; required?: boolean;
}) {
  const t = useTranslations("lps");
  const [base, extension = ""] = type === "tel" ? value.split(/ ext\. /i) : [value];
  if (type === "tel" && base === "+7") error = t("fieldErrors.phone");
  return (
    <Field label={label} id={id} hint={hint} required={required} error={error}>
      {multiline ? (
        <textarea id={id} className="profile-textarea" rows={3} value={value} disabled={disabled} {...fieldInvalidProps(id, error, required)}
          onChange={(event) => onChange(event.target.value)} />
      ) : type === "tel" ? (
        <>
          <KzPhoneInput id={id} className={inputClass} disabled={disabled} value={base ?? ""} {...fieldInvalidProps(id, error, required)}
            onValueChange={(number) => onChange(extension ? number + " ext. " + extension : number)} />
          <label htmlFor={id + "-ext"}>{t("phoneExtension")}</label>
          <input id={id + "-ext"} className={inputClass} disabled={disabled} inputMode="numeric" value={extension}
            onChange={(event) => { const ext = event.target.value; if (/^\d*$/.test(ext)) onChange(ext ? base + " ext. " + ext : base ?? ""); }} />
        </>
      ) : type === "date" ? (
        <DatePicker id={id} value={value} disabled={disabled} onValueChange={onChange} {...fieldInvalidProps(id, error, required)} />
      ) : (
        <input id={id} className={inputClass} type={type} inputMode={inputMode} value={value} disabled={disabled} {...fieldInvalidProps(id, error, required)}
          onChange={(event) => onChange(event.target.value)} />
      )}
    </Field>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="space-y-3 rounded-[8px] border border-border p-3">
      <h4 className="text-[13px] font-semibold text-slate-900">{title}</h4>
      {children}
    </section>
  );
}

export function LpsEntryEditor({ retry, initial, onClose, onSaved, onDirtyChange, onPendingChange }: {
  retry: () => void; initial: LpsEntryRead | null; onClose: () => void; onSaved: (entry: LpsEntryRead) => void; onDirtyChange: (value: boolean) => void; onPendingChange: (value: boolean) => void;
}) {
  const p = useTranslations("lpsProjects"),
    f = useTranslations("lpsProjects.form");
  const t = useTranslations("lps"), format = useFormat(), client = useQueryClient(), authority = useLpsAuthority(), uid = useId();
  const locale = useLocale() as "en" | "ru" | "kk";
  const [draft, setDraft] = useState(() => lpsEntryDraft(initial)), [company, setCompany] = useState<LpsCompanyRead | null>(initial?.company ?? null);
  // LPS-03, прототип `mode`: компания из реестра LPS или «Вне каталога» — новая компания реестра по названию (создаётся при сохранении).
  const [mode, setMode] = useState<"list" | "outside">("list"), [outsideName, setOutsideName] = useState("");
  // The legacy staff table opens the summary row; fetch the current private pin before a replacement.
  const attachmentProof=useQuery({queryKey:[...authority.key,"editable-attachment",initial?.id,locale],retry:false,gcTime:0,
    enabled:!!initial && initial.attachment===undefined && authority.visible,
    queryFn:({signal})=>authority.read(signal,()=>lpsApi.entry(initial!.id,locale,signal))});
  const currentAttachment=initial?.attachment===undefined ? attachmentProof.data?.attachment : initial.attachment;
  const needsProof=!!initial && initial.attachment===undefined;
  const [attachment,setAttachment]=useState<File|null>(null);
  const [attachmentError, setAttachmentError]=useState(false);
  const [issues, setIssues] = useState<ReadonlyMap<string, string>>(new Map());
  const [moreOpen, setMoreOpen] = useState(false);
  const [formRef, focusInvalid] = useFocusFirstInvalid();
  const showIssues = (errors: ReadonlyMap<string, string>) => {
    setIssues(errors);
    if ([...errors.keys()].some(path => !["", "companyId", "outsideCompanyName", "scopeDescription", "statusId", "plannedLaunch", "potential", "commodityTypeIds"].includes(path))) {
      setMoreOpen(true);
    }
    focusInvalid();
  };
  const [known, setKnown] = useState<LpsChoice[]>(() => [
    ...(initial ? [initial.status, initial.sourceType, ...initial.commodityTypes] : []),
    ...(initial?.locations.flatMap((value) => (value.region ? [value.region] : [])) ?? []),
  ]);
  const remember = (choice?: LpsChoice) => { if (choice) setKnown((previous) => [...previous.filter((item) => item.id !== choice.id), choice]); };
  const dirty = JSON.stringify(draft) !== JSON.stringify(lpsEntryDraft(initial)) || mode !== "list" || outsideName !== "" || !!attachment;
  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);
  const stages = useChoices("lps_status", "");
  // Прототип: новый проект начинается со стадии «Планирование» и потенциала «Средний» (значения по умолчанию, не правка формы).
  const planning = stages.data?.items.find((item) => item.code === "planning")?.id ?? "";
  const statusId = draft.statusId || (initial ? "" : planning), potential = draft.potential ?? (initial ? null : "medium");
  const save = useMutation({ mutationFn: async () => {
    if(attachmentError || (attachment && needsProof && !attachmentProof.isSuccess)) return null;
    const { companyId, ...input } = lpsDraftInput({ ...draft, statusId, potential }, initial);
    if (!mayLinkProfile(authority)) delete input.manufacturerProfileId;
    const phoneIssues = new Map<string, string>();
    input.contacts.forEach((contact, i) => contact.phones.forEach((phone, j) => {
      const previous = initial?.contacts.find((row) => row.id === contact.id)?.phones ?? [];
      if (!previous.includes(phone) && !normalizeKazakhstanPhone(phone.split(" ext. ")[0]!))
        phoneIssues.set(`contacts.${i}.phones.${j}`, "phone_format");
    }));
    const parsed = mode === 'outside'
      ? lpsOutsideEntrySchema.safeParse({ ...input, manufacturerProfileId: mayLinkProfile(authority) ? null : undefined, outsideCompanyName: outsideName.trim() })
      : lpsEntryWriteSchema.safeParse({ ...input, companyId });
    if (!parsed.success || phoneIssues.size) {
      const errors = new Map(parsed.success ? [] : parsed.error.issues.map(issue => [fieldPath(issue.path.join(".")), issue.message] as const));
      for (const [path, code] of phoneIssues) errors.set(path, code);
      showIssues(errors); return null;
    }
    setIssues(new Map());
    if(attachment && authority.me) {
      const actor=authority.me.user;
      return authority.write(()=>lpsApi.saveEntryWithAttachment(initial?.id??null,parsed.data,attachment,{expectedVersionId:currentAttachment?.fileVersionId??null,
        expectedAccountId:actor.id,expectedOrganizationId:actor.organizationId}));
    }
    return authority.write(() => lpsApi.saveEntry(initial?.id ?? null, parsed.data));
  }, onError: (problem) => {
    if (problem instanceof ApiError && problem.code === "validation" && problem.fieldErrors.length) {
      showIssues(new Map(problem.fieldErrors.map(issue => [fieldPath(issue.path),issue.code])));
    }
  }, onSuccess: (entry) => { if (!entry) return; void client.invalidateQueries({ queryKey: ["lps"] }); onSaved(entry); } });
  const error = (path: string) => {
    if (!issues.has(path)) return undefined;
    const reason = issues.get(path);
    if (reason?.startsWith("duplicate_")) return t("fieldErrors.duplicate");
    if (path === "outsideCompanyName") return t("companyNameMissing");
    if (path === "plannedLaunch") return t("launchHint");
    const simple: Record<string,string> = {companyId:"company",scopeDescription:"scope",statusId:"status",investmentUsd:"amount",newJobs:"jobs",lastUpdatedOn:"date"};
    const kind = simple[path] ?? (reason === "location_required" ? "location" : reason === "contact_required" ? "contact" : path.includes(".emails.") ? "email" : path.includes(".phones.") ? "phone" : "invalid");
    return t(`fieldErrors.${kind}`);
  };
  const disabled = save.isPending;
  // GEN-08/LPS-09: the company control never signals whether a hidden profile is linked.
  const companyReadOnly = initial !== null && !mayLinkProfile(authority);
  useEffect(() => { onPendingChange(disabled); }, [disabled, onPendingChange]);
  const patch = (value: Partial<typeof draft>) => setDraft((previous) => ({ ...previous, ...value }));
  // P2-02: стадия называется так же, как в фильтрах и сводке («Остановленные», а не «Приостановлено» словаря).
  const stageName = useStageName();
  const stageItems = [...(stages.data?.items ?? []).map((item) => [item.id, stageName({ id: item.id, code: item.code, names: { en: null, ru: null, kk: null, [locale]: item.name } })] as const)];
  if (initial && !stageItems.some(([id]) => id === initial.status.id)) stageItems.push([initial.status.id, stageName(initial.status)]);
  // The prototype's single region and product type are the first location and the first type of the record.
  const firstRegion = draft.locations[0]?.regionId ?? null;
  const setFirstRegion = (regionId: string | null) =>
    patch({ locations: draft.locations.length
      ? draft.locations.map((value, at) => (at === 0 ? { ...value, regionId } : value))
      : regionId ? [{ key: crypto.randomUUID(), id: null, city: "", regionId }] : [] });
  const small = (label: string, onClick: () => void, off = false) => <Button small type="button" label={label} disabled={disabled || off} onClick={onClick} />;
  const rowActions = (index: number, size: number, move: (direction: -1 | 1) => void, remove: () => void) => <div className="flex flex-wrap gap-2">
    {small(t("moveUp"), () => move(-1), index === 0)}{small(t("moveDown"), () => move(1), index === size - 1)}{small(t("remove"), remove)}</div>;
  const formId = "lps-entry-form";
  return <>
    <Panel open title={f(initial ? "edit" : "add")} icon="globe-hemisphere-east" kind="project" eyebrow={authority.visible ? initial?.company.name : undefined} onClose={onClose}
      dirty={authority.visible && (dirty || disabled)}
      footer={<><Button label={f("cancel")} data-fa="close-panel" disabled={disabled} />
        {authority.visible ? <Button primary type="submit" form={formId} disabled={disabled} label={t(disabled ? "saving" : "save")} /> : null}</>}>
    {!authority.visible ? <LpsError error={authority.error} retry={retry} /> : <form ref={formRef} id={formId} className="sme-form" noValidate onSubmit={(event) => { event.preventDefault(); save.mutate(); }}>
      <fieldset disabled={disabled} className="contents">
      {!companyReadOnly ? <Radios name={uid + "-mode"} label={f("company")} items={[["list", f("pick")], ["outside", f("outside")]] as const} value={mode} disabled={disabled}
        onChange={(value) => { setMode(value); setIssues(new Map()); }} /> : null}
      {mode === "list" ? <Field label={f("company")} id={uid + "-company"} required error={error("companyId")} hint={companyReadOnly ? t("errors.profileLinkRequiresCatalog") : undefined}>
        <CompanyCombo id={uid + "-company"} value={draft.companyId} selected={company} invalid={!!error("companyId")} disabled={disabled || companyReadOnly}
          onChange={(value) => { setCompany(value); patch({ companyId: value?.id ?? "", ...(draft.companyId !== value?.id && { manufacturerProfileId: "" }) }); }} />
      </Field> : <Text id={uid + "-company-name"} label={f("companyName")} required error={error("outsideCompanyName")} value={outsideName} disabled={disabled} onChange={setOutsideName} />}
      <Text id={uid + "-scope"} label={f("scope")} required error={error("scopeDescription")} value={draft.scopeDescription} disabled={disabled} onChange={(value) => patch({ scopeDescription: value })} />
      <Field label={f("region")} id={uid + "-region"}>
        <RefCombo kind="region" id={uid + "-region"} value={firstRegion} known={known} disabled={disabled} onChange={(value, choice) => { remember(choice); setFirstRegion(value); }} />
      </Field>
      <Field error={error("commodityTypeIds")} label={f("productType")} id={uid + "-type"}>
        <RefCombo invalid={!!error("commodityTypeIds")} kind="commodity_type" id={uid + "-type"} value={draft.commodityTypeIds[0] ?? null} known={known} disabled={disabled}
          onChange={(value, choice) => { remember(choice); patch({ commodityTypeIds: value ? [value, ...draft.commodityTypeIds.slice(1).filter((x) => x !== value)] : draft.commodityTypeIds.slice(1) }); }} />
      </Field>
      <Field label={f("stage")} id={uid+"-stage"} required error={error("statusId")}>
        {stages.isError ? <LpsError error={stages.error} retry={() => void stages.refetch()} />
          : <Radios name={uid + "-stage"} label={f("stage")} items={stageItems} error={error("statusId")} value={statusId || null} disabled={disabled} onChange={(statusId) => patch({ statusId })} />}
      </Field>
      <Field label={f("potential")} id={uid+"-potential"} error={error("potential")}>
        <Radios name={uid + "-potential"} label={f("potential")} error={error("potential")} items={LPS_POTENTIALS.map((value) => [value, p(`levels.${value}`)] as const)} value={potential} disabled={disabled} onChange={(potential) => patch({ potential })} />
      </Field>
      <Text id={uid + "-launch"} label={t("columns.plannedLaunch")} error={error("plannedLaunch")} value={draft.plannedLaunch} hint={t("launchHint")} disabled={disabled} onChange={(value) => patch({ plannedLaunch: value })} />
      <Field id={uid+"-attachment"} label={f("attachment")} hint={f("attachmentHint")} error={attachmentError ? f("attachmentInvalid") : undefined}>
        <FilePicker id={uid+"-attachment"} accept=".pdf,.xlsx" disabled={disabled || (needsProof && !attachmentProof.isSuccess)} invalid={attachmentError} onFiles={files=>{
          const selected=files[0];if(!selected)return;
          const invalid= !/\.(pdf|xlsx)$/i.test(selected.name)||!selected.size||selected.size>MAX_FILE_BYTES;
          setAttachmentError(invalid);setAttachment(invalid?null:selected);
        }}/>
        {attachment&&<PickedFile name={attachment.name} action={<button type="button" className="text-xs underline" disabled={disabled} onClick={()=>setAttachment(null)}>{f("removeSelection")}</button>}/>}
        {!attachment&&currentAttachment&&<ProjectAttachmentLink value={currentAttachment}/>}
        {needsProof&&attachmentProof.isError&&<LpsError error={attachmentProof.error} retry={()=>void attachmentProof.refetch()}/>}
      </Field>
      <Disclosure title={f("more")} open={moreOpen} onOpenChange={setMoreOpen} keepMounted>
        <div className="space-y-4">
        <p className="text-xs text-slate-500">{f("moreHint")}</p>
        <Field error={error("sourceTypeId")} label={t("columns.sourceType")} id={uid + "-programme"} hint={initial ? undefined : t("defaultLps")}>
          <RefCombo invalid={!!error("sourceTypeId")} kind="programme" id={uid + "-programme"} value={draft.sourceTypeId ?? null} known={known} disabled={disabled}
            onChange={(value, choice) => { remember(choice); patch({ sourceTypeId: value ?? initial?.sourceType.id }); }} />
        </Field>
        {mode === "list" && mayLinkProfile(authority) && <ManufacturerProfilePicker error={error("manufacturerProfileId")} value={draft.manufacturerProfileId} disabled={disabled} onChange={(manufacturerProfileId) => patch({ manufacturerProfileId })} />}
        <Field label={f("extraTypes")} id={uid + "-type-more"} hint={t("groupsDerived")}>
          {draft.commodityTypeIds.length > 1 && <ul className="space-y-2">{draft.commodityTypeIds.slice(1).map((typeId) => {
            const item = known.find((x) => x.id === typeId);
            return <li key={typeId} className="flex items-start justify-between gap-2 text-[13px]"><span className="wrap-anywhere">{item ? entryDisplayName(item.names, locale, item.code) : t("selectedReference")}</span>
              {small(t("remove"), () => patch({ commodityTypeIds: draft.commodityTypeIds.filter((x) => x !== typeId) }))}</li>;
          })}</ul>}
          <RefCombo key={draft.commodityTypeIds.join()} kind="commodity_type" id={uid + "-type-more"} value={null} known={known} disabled={disabled || !draft.commodityTypeIds.length}
            onChange={(value, choice) => { remember(choice); if (value && !draft.commodityTypeIds.includes(value)) patch({ commodityTypeIds: [...draft.commodityTypeIds, value] }); }} />
        </Field>
        <FormGrid cols={3} alignRows>
          <Text id={uid + "-updated"} label={t("columns.lastUpdatedOn")} error={error("lastUpdatedOn")} type="date" value={draft.lastUpdatedOn} hint={t("businessDateHint")} disabled={disabled} onChange={(value) => patch({ lastUpdatedOn: value })} />
          <Text id={uid + "-investment"} label={t("columns.investmentUsd")} error={error("investmentUsd")} value={draft.investmentUsd} inputMode="decimal" hint={t("amountHint")} disabled={disabled} onChange={(value) => patch({ investmentUsd: value })} />
          <Text id={uid + "-jobs"} label={t("columns.newJobs")} error={error("newJobs")} value={draft.newJobs} inputMode="numeric" disabled={disabled} onChange={(value) => patch({ newJobs: value })} />
        </FormGrid>
        <Text id={uid + "-comment"} label={t("columns.comment")} multiline value={draft.comment} error={error("comment")} disabled={disabled} onChange={(value) => patch({ comment: value })} />
        <Group title={t("locations")}>
          <p className="text-xs text-slate-500">{t("locationHint")}</p>
          {draft.locations.map((location, index) => <section key={location.key} aria-label={t("locationNumber", { number: format.number(index + 1) })} className="space-y-3 border-t border-border pt-3">
            <Text id={uid + "-city-" + location.key} label={t("columns.cities")} error={error(`locations.${index}.city`) ?? error(`locations.${index}`)} value={location.city} disabled={disabled}
              onChange={(city) => patch({ locations: draft.locations.map((value, at) => at === index ? { ...value, city } : value) })} />
            <Field label={t("columns.regions")} id={uid + "-loc-" + location.key} error={error(`locations.${index}.regionId`)}>
              <RefCombo invalid={!!error(`locations.${index}.regionId`)} kind="region" id={uid + "-loc-" + location.key} value={location.regionId} known={known} disabled={disabled}
                onChange={(regionId, choice) => { remember(choice); patch({ locations: draft.locations.map((value, at) => at === index ? { ...value, regionId } : value) }); }} />
            </Field>
            {rowActions(index, draft.locations.length, (direction) => patch({ locations: reorderLps(draft.locations, index, direction) }), () => patch({ locations: draft.locations.filter((_, at) => at !== index) }))}
          </section>)}
          {small(t("addLocation"), () => patch({ locations: [...draft.locations, { key: crypto.randomUUID(), id: null, city: "", regionId: null }] }))}
        </Group>
        <Group title={t("contacts")}>
          <p className="text-xs text-slate-500">{t("contactHint")}</p>
          {draft.contacts.map((contact, index) => <section key={contact.key} aria-label={t("contactNumber", { number: format.number(index + 1) })} className="space-y-3 border-t border-border pt-3">
            {(["fullName", "roleTitle"] as const).map((field) => <Text key={field} id={uid + "-" + field + "-" + contact.key} label={t(field === "fullName" ? "columns.contactNames" : "columns.contactTitles")} value={contact[field]} error={error(`contacts.${index}.${field}`) ?? (field === "fullName" ? error(`contacts.${index}`) : undefined)} disabled={disabled}
              onChange={(value) => patch({ contacts: draft.contacts.map((item, at) => at === index ? { ...item, [field]: value } : item) })} />)}
            {(["emails", "phones"] as const).map((field) => <section key={field} aria-label={t(`columns.${field}`)} className="space-y-2">
              <h5 className="text-[13px] font-medium">{t(`columns.${field}`)}</h5>
              {contact[field].map((value, at) => <div key={at} className="space-y-2">
                <Text id={uid + "-" + field + "-" + contact.key + "-" + at} label={t(field === "emails" ? "emailNumber" : "phoneNumber", { number: format.number(at + 1) })} type={field === "phones" ? "tel" : "email"} value={value} error={error(`contacts.${index}.${field}.${at}`)} disabled={disabled} hint={field === "phones" ? t("phoneHint") : undefined}
                  onChange={(value) => patch({ contacts: draft.contacts.map((item, contactIndex) => contactIndex === index ? { ...item, [field]: item[field].map((method, methodIndex) => methodIndex === at ? value : method) } : item) })} />
                {rowActions(at, contact[field].length, (direction) => patch({ contacts: draft.contacts.map((item, contactIndex) => contactIndex === index ? { ...item, [field]: reorderLps(item[field], at, direction) } : item) }), () => patch({ contacts: draft.contacts.map((item, contactIndex) => contactIndex === index ? { ...item, [field]: item[field].filter((_, methodIndex) => methodIndex !== at) } : item) }))}</div>)}
              {small(t(field === "emails" ? "addEmail" : "addPhone"), () => patch({ contacts: draft.contacts.map((item, at) => at === index ? { ...item, [field]: [...item[field], ""] } : item) }))}
            </section>)}
            {rowActions(index, draft.contacts.length, (direction) => patch({ contacts: reorderLps(draft.contacts, index, direction) }), () => patch({ contacts: draft.contacts.filter((_, at) => at !== index) }))}
          </section>)}
          {small(t("addContact"), () => patch({ contacts: [...draft.contacts, { key: crypto.randomUUID(), id: null, fullName: "", roleTitle: "", emails: [], phones: [] }] }))}
        </Group>
        </div>
      </Disclosure>
      {issues.has("") && <p className="text-[13px] text-red-700" role="alert">{t("errors.validation")}</p>}{save.isError && !(save.error instanceof ApiError && save.error.code === "validation" && save.error.fieldErrors.length) && <LpsError error={save.error} />}
      </fieldset>
    </form>}
    </Panel>
  </>;
}
