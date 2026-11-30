import { Combobox } from "@base-ui/react/combobox";
import { ManufacturerProfilePicker } from "./manufacturer-profile-picker";
import { LPS_POTENTIALS, entryDisplayName, type DictionaryChoicesPage, type DictionaryCode } from "@imbc/contracts";
import { lpsEntryWriteSchema, type LpsCompanyRead, type LpsEntryRead } from "@imbc/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "use-intl";
import { useFormat } from "@/i18n/format";
import { api } from "@/lib/api";
import { Panel } from "@/portal/ui/panel";
import { Field, inputClass } from "@/portal/ui/field";
import { Button } from "@/portal/ui/button";
import { lpsApi } from "./api";
import { useLpsAuthority, mayLinkProfile } from "./authority";
import { LpsCompanyEditor } from "./company-editor";
import type { LpsChoice } from "./controls";
import { lpsDraftInput, lpsEntryDraft, reorderLps } from "./data";
import { LpsError } from "./feedback";

/*
 * Форма проекта LPS в вёрстке прототипа (`js/roles/sme.js`, `projects()`): компания, объект локализации,
 * регион, товарный вид, стадия и потенциал радиокнопками, план запуска — в боковой панели. Поля реестра из ТЗ,
 * которых в макете нет (LPS-03…06: тип записи, места, контакты, инвестиции, рабочие места, дата, комментарий,
 * связь с профилем производителя, другие товарные виды), сохранены в раскрывающемся блоке под основными полями.
 * Форма общая для эксперта и директора IMBC.
 */
type Option = { id: string; label: string; choice: LpsChoice };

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
    <div className="sme-combo">
      <Combobox.Root<Option>
        items={options}
        filter={null}
        value={selected}
        inputValue={input}
        disabled={disabled}
        itemToStringLabel={(x) => x.label}
        isItemEqualToValue={(x, y) => x.id === y.id}
        onInputValueChange={(v) => {
          setInput(v);
          if (!v) onChange(null);
        }}
        onValueChange={(v) => {
          setInput(v?.label ?? "");
          onChange(v?.id ?? null, v?.choice);
        }}
      >
        <Combobox.Input id={id} className={inputClass} placeholder={t("selectOne")} aria-invalid={invalid || undefined} />
        <Combobox.Portal>
          <Combobox.Positioner sideOffset={3} className="z-[100]">
            <Combobox.Popup className="sme-choice-list !static !block">
              <Combobox.Empty>
                <p className="px-3 py-2 text-xs text-slate-500">{t("noMatches")}</p>
              </Combobox.Empty>
              <Combobox.List>
                {(v: Option) => (
                  <Combobox.Item key={v.id} value={v} className="cursor-pointer px-3 py-2 data-highlighted:bg-slate-100">
                    {v.label}
                  </Combobox.Item>
                )}
              </Combobox.List>
            </Combobox.Popup>
          </Combobox.Positioner>
        </Combobox.Portal>
      </Combobox.Root>
    </div>
  );
}

/** Компания реестра LPS: поиск по названию на сервере, выбор из списка. */
function CompanyCombo({ id, value, selected, disabled, invalid, onChange }: {
  id: string; value: string; selected: LpsCompanyRead | null; disabled: boolean; invalid: boolean; onChange: (value: LpsCompanyRead | null) => void;
}) {
  const t = useTranslations("lpsProjects.form"),
    l = useTranslations("lps"),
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
      : l("unknown");
  return (
    <>
      <div className="sme-combo">
        <Combobox.Root<LpsCompanyRead>
          items={items}
          filter={null}
          value={selected && selected.id === value ? selected : null}
          inputValue={input}
          disabled={disabled || result.isError}
          itemToStringLabel={(x) => x.name}
          isItemEqualToValue={(x, y) => x.id === y.id}
          onInputValueChange={(v) => setInput(v)}
          onValueChange={(v) => {
            setInput(v?.name ?? "");
            onChange(v ?? null);
          }}
        >
          <Combobox.Input id={id} className={inputClass} placeholder={t("selectOne")} aria-invalid={invalid || undefined} />
          <Combobox.Portal>
            <Combobox.Positioner sideOffset={3} className="z-[100]">
              <Combobox.Popup className="sme-choice-list !static !block">
                <Combobox.Empty>
                  <p className="px-3 py-2 text-xs text-slate-500">{t("noMatches")}</p>
                </Combobox.Empty>
                <Combobox.List>
                  {(v: LpsCompanyRead) => (
                    <Combobox.Item key={v.id} value={v} className="cursor-pointer px-3 py-2 data-highlighted:bg-slate-100">
                      <strong>{v.name}</strong>
                      <small>{countries(v)}</small>
                    </Combobox.Item>
                  )}
                </Combobox.List>
              </Combobox.Popup>
            </Combobox.Positioner>
          </Combobox.Portal>
        </Combobox.Root>
      </div>
      {result.isError ? <LpsError error={result.error} retry={() => void result.refetch()} /> : null}
    </>
  );
}

function Radios<T extends string>({ name, label, items, value, disabled, onChange }: {
  name: string; label: string; items: readonly (readonly [T, string])[]; value: T | null; disabled?: boolean; onChange: (value: T) => void;
}) {
  return (
    <div className="sme-radios" role="radiogroup" aria-label={label}>
      {items.map(([v, label]) => (
        <label key={v}>
          <input type="radio" name={name} value={v} checked={v === value} disabled={disabled} onChange={() => onChange(v)} />
          {label}
        </label>
      ))}
    </div>
  );
}

function Text({ id, label, value, onChange, disabled, multiline, type = "text", hint, error, inputMode }: {
  id: string; label: string; value: string; onChange: (value: string) => void; disabled?: boolean; multiline?: boolean;
  type?: string; hint?: string; error?: string; inputMode?: "decimal" | "numeric";
}) {
  return (
    <Field label={label} id={id} hint={hint}>
      {multiline ? (
        <textarea id={id} className="profile-textarea" rows={3} value={value} disabled={disabled} aria-invalid={Boolean(error) || undefined}
          onChange={(event) => onChange(event.target.value)} />
      ) : (
        <input id={id} className={inputClass} type={type} inputMode={inputMode} value={value} disabled={disabled} aria-invalid={Boolean(error) || undefined}
          onChange={(event) => onChange(event.target.value)} />
      )}
      {error ? <p className="text-xs text-red-700" role="alert">{error}</p> : null}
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
  const [companyEditor, setCompanyEditor] = useState(false), [companyDirty, setCompanyDirty] = useState(false), [companyPending, setCompanyPending] = useState(false), [issues, setIssues] = useState<Set<string>>(new Set());
  const [known, setKnown] = useState<LpsChoice[]>(() => [
    ...(initial ? [initial.status, initial.sourceType, ...initial.commodityTypes] : []),
    ...(initial?.locations.flatMap((value) => (value.region ? [value.region] : [])) ?? []),
  ]);
  const remember = (choice?: LpsChoice) => { if (choice) setKnown((previous) => [...previous.filter((item) => item.id !== choice.id), choice]); };
  const dirty = JSON.stringify(draft) !== JSON.stringify(lpsEntryDraft(initial));
  useEffect(() => { onDirtyChange(dirty || companyDirty); }, [dirty, companyDirty, onDirtyChange]);
  const save = useMutation({ mutationFn: async () => {
    const input = lpsDraftInput(draft, initial);
    if (!mayLinkProfile(authority)) delete input.manufacturerProfileId;
    const parsed = lpsEntryWriteSchema.safeParse(input);
    if (!parsed.success) { setIssues(new Set(parsed.error.issues.map((issue) => issue.path.join(".")))); return null; }
    setIssues(new Set()); return authority.write(() => lpsApi.saveEntry(initial?.id ?? null, parsed.data));
  }, onSuccess: (entry) => { if (!entry) return; void client.invalidateQueries({ queryKey: ["lps"] }); onSaved(entry); } });
  const error = (path: string) => issues.has(path) ? t("errors.validation") : undefined;
  const disabled = save.isPending || companyPending;
  // GEN-08/LPS-09: the company control never signals whether a hidden profile is linked.
  const companyReadOnly = initial !== null && !mayLinkProfile(authority);
  useEffect(() => { onPendingChange(disabled); }, [disabled, onPendingChange]);
  const patch = (value: Partial<typeof draft>) => setDraft((previous) => ({ ...previous, ...value }));
  const stages = useChoices("lps_status", "");
  const stageItems = [...(stages.data?.items ?? []).map((item) => [item.id, item.name] as const)];
  if (initial && !stageItems.some(([id]) => id === initial.status.id)) stageItems.push([initial.status.id, entryDisplayName(initial.status.names, locale, initial.status.code)]);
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
    {!authority.visible ? <LpsError error={authority.error} retry={retry} /> : <form id={formId} className="sme-form" noValidate onSubmit={(event) => { event.preventDefault(); save.mutate(); }}>
      <fieldset disabled={disabled} className="contents">
      <Field label={t("companyRequired")} id={uid + "-company"} hint={companyReadOnly ? t("errors.profileLinkRequiresCatalog") : f("companyHint")}>
        <CompanyCombo id={uid + "-company"} value={draft.companyId} selected={company} invalid={!!error("companyId")} disabled={disabled || companyReadOnly}
          onChange={(value) => { setCompany(value); patch({ companyId: value?.id ?? "", ...(draft.companyId !== value?.id && { manufacturerProfileId: "" }) }); }} />
        {!companyReadOnly ? <button type="button" className="sme-link text-[13px]" onClick={() => setCompanyEditor(true)}>{t("newCompany")}</button> : null}
      </Field>
      <Text id={uid + "-scope"} label={t("scopeRequired")} error={error("scopeDescription")} value={draft.scopeDescription} disabled={disabled} onChange={(value) => patch({ scopeDescription: value })} />
      <Field label={f("region")} id={uid + "-region"}>
        <RefCombo kind="region" id={uid + "-region"} value={firstRegion} known={known} disabled={disabled} onChange={(value, choice) => { remember(choice); setFirstRegion(value); }} />
      </Field>
      <Field label={f("productType")} id={uid + "-type"}>
        <RefCombo kind="commodity_type" id={uid + "-type"} value={draft.commodityTypeIds[0] ?? null} known={known} disabled={disabled}
          onChange={(value, choice) => { remember(choice); patch({ commodityTypeIds: value ? [value, ...draft.commodityTypeIds.slice(1).filter((x) => x !== value)] : draft.commodityTypeIds.slice(1) }); }} />
      </Field>
      <Field label={t("statusRequired")}>
        {stages.isError ? <LpsError error={stages.error} retry={() => void stages.refetch()} />
          : <Radios name={uid + "-stage"} label={t("statusRequired")} items={stageItems} value={draft.statusId || null} disabled={disabled} onChange={(statusId) => patch({ statusId })} />}
        {error("statusId") ? <p className="text-xs text-red-700" role="alert">{error("statusId")}</p> : null}
      </Field>
      <Field label={f("potential")}>
        <Radios name={uid + "-potential"} label={f("potential")} items={LPS_POTENTIALS.map((value) => [value, p(`levels.${value}`)] as const)} value={draft.potential} disabled={disabled} onChange={(potential) => patch({ potential })} />
      </Field>
      <Text id={uid + "-launch"} label={t("columns.plannedLaunch")} error={error("plannedLaunch")} value={draft.plannedLaunch} hint={t("launchHint")} disabled={disabled} onChange={(value) => patch({ plannedLaunch: value })} />
      <details className="space-y-4" open={[...issues].some((path) => !["companyId", "scopeDescription", "statusId", "plannedLaunch"].includes(path)) || undefined}>
        <summary className="cursor-pointer text-[13px] font-medium text-slate-800">{f("more")}</summary>
        <p className="text-xs text-slate-500">{f("moreHint")}</p>
        <Field label={t("columns.sourceType")} id={uid + "-programme"} hint={initial ? undefined : t("defaultLps")}>
          <RefCombo kind="programme" id={uid + "-programme"} value={draft.sourceTypeId ?? null} known={known} disabled={disabled}
            onChange={(value, choice) => { remember(choice); patch({ sourceTypeId: value ?? initial?.sourceType.id }); }} />
        </Field>
        {mayLinkProfile(authority) && <ManufacturerProfilePicker value={draft.manufacturerProfileId} disabled={disabled} onChange={(manufacturerProfileId) => patch({ manufacturerProfileId })} />}
        <Group title={f("extraTypes")}>
          <ul className="space-y-2">{draft.commodityTypeIds.slice(1).map((typeId) => {
            const item = known.find((x) => x.id === typeId);
            return <li key={typeId} className="flex items-start justify-between gap-2 text-[13px]"><span className="wrap-anywhere">{item ? entryDisplayName(item.names, locale, item.code) : t("selectedReference")}</span>
              {small(t("remove"), () => patch({ commodityTypeIds: draft.commodityTypeIds.filter((x) => x !== typeId) }))}</li>;
          })}</ul>
          <RefCombo key={draft.commodityTypeIds.join()} kind="commodity_type" id={uid + "-type-more"} value={null} known={known} disabled={disabled || !draft.commodityTypeIds.length}
            onChange={(value, choice) => { remember(choice); if (value && !draft.commodityTypeIds.includes(value)) patch({ commodityTypeIds: [...draft.commodityTypeIds, value] }); }} />
          <p className="text-xs text-slate-500">{t("groupsDerived")}</p>
        </Group>
        <div className="grid gap-4 sm:grid-cols-2">
          <Text id={uid + "-updated"} label={t("columns.lastUpdatedOn")} error={error("lastUpdatedOn")} type="date" value={draft.lastUpdatedOn} hint={t("businessDateHint")} disabled={disabled} onChange={(value) => patch({ lastUpdatedOn: value })} />
          <Text id={uid + "-investment"} label={t("columns.investmentUsd")} error={error("investmentUsd")} value={draft.investmentUsd} inputMode="decimal" hint={t("amountHint")} disabled={disabled} onChange={(value) => patch({ investmentUsd: value })} />
          <Text id={uid + "-jobs"} label={t("columns.newJobs")} error={error("newJobs")} value={draft.newJobs} inputMode="numeric" disabled={disabled} onChange={(value) => patch({ newJobs: value })} />
        </div>
        <Text id={uid + "-comment"} label={t("columns.comment")} multiline value={draft.comment} disabled={disabled} onChange={(value) => patch({ comment: value })} />
        <Group title={t("locations")}>
          <p className="text-xs text-slate-500">{t("locationHint")}</p>
          {draft.locations.map((location, index) => <section key={location.key} aria-label={t("locationNumber", { number: format.number(index + 1) })} className="space-y-3 border-t border-border pt-3">
            <Text id={uid + "-city-" + location.key} label={t("columns.cities")} error={error(`locations.${index}.city`) ?? error(`locations.${index}`)} value={location.city} disabled={disabled}
              onChange={(city) => patch({ locations: draft.locations.map((value, at) => at === index ? { ...value, city } : value) })} />
            <Field label={t("columns.regions")} id={uid + "-loc-" + location.key}>
              <RefCombo kind="region" id={uid + "-loc-" + location.key} value={location.regionId} known={known} disabled={disabled}
                onChange={(regionId, choice) => { remember(choice); patch({ locations: draft.locations.map((value, at) => at === index ? { ...value, regionId } : value) }); }} />
            </Field>
            {rowActions(index, draft.locations.length, (direction) => patch({ locations: reorderLps(draft.locations, index, direction) }), () => patch({ locations: draft.locations.filter((_, at) => at !== index) }))}
          </section>)}
          {small(t("addLocation"), () => patch({ locations: [...draft.locations, { key: crypto.randomUUID(), id: null, city: "", regionId: null }] }))}
        </Group>
        <Group title={t("contacts")}>
          <p className="text-xs text-slate-500">{t("contactHint")}</p>
          {draft.contacts.map((contact, index) => <section key={contact.key} aria-label={t("contactNumber", { number: format.number(index + 1) })} className="space-y-3 border-t border-border pt-3">
            {(["fullName", "roleTitle"] as const).map((field) => <Text key={field} id={uid + "-" + field + "-" + contact.key} label={t(field === "fullName" ? "columns.contactNames" : "columns.contactTitles")} value={contact[field]} disabled={disabled}
              onChange={(value) => patch({ contacts: draft.contacts.map((item, at) => at === index ? { ...item, [field]: value } : item) })} />)}
            {(["emails", "phones"] as const).map((field) => <section key={field} aria-label={t(`columns.${field}`)} className="space-y-2">
              <h5 className="text-[13px] font-medium">{t(`columns.${field}`)}</h5>
              {contact[field].map((value, at) => <div key={at} className="space-y-2">
                <Text id={uid + "-" + field + "-" + contact.key + "-" + at} label={t(field === "emails" ? "emailNumber" : "phoneNumber", { number: format.number(at + 1) })} value={value} error={error(`contacts.${index}.${field}.${at}`)} disabled={disabled} hint={field === "phones" ? t("phoneHint") : undefined}
                  onChange={(value) => patch({ contacts: draft.contacts.map((item, contactIndex) => contactIndex === index ? { ...item, [field]: item[field].map((method, methodIndex) => methodIndex === at ? value : method) } : item) })} />
                {rowActions(at, contact[field].length, (direction) => patch({ contacts: draft.contacts.map((item, contactIndex) => contactIndex === index ? { ...item, [field]: reorderLps(item[field], at, direction) } : item) }), () => patch({ contacts: draft.contacts.map((item, contactIndex) => contactIndex === index ? { ...item, [field]: item[field].filter((_, methodIndex) => methodIndex !== at) } : item) }))}</div>)}
              {small(t(field === "emails" ? "addEmail" : "addPhone"), () => patch({ contacts: draft.contacts.map((item, at) => at === index ? { ...item, [field]: [...item[field], ""] } : item) }))}
            </section>)}
            {rowActions(index, draft.contacts.length, (direction) => patch({ contacts: reorderLps(draft.contacts, index, direction) }), () => patch({ contacts: draft.contacts.filter((_, at) => at !== index) }))}
          </section>)}
          {small(t("addContact"), () => patch({ contacts: [...draft.contacts, { key: crypto.randomUUID(), id: null, fullName: "", roleTitle: "", emails: [], phones: [] }] }))}
        </Group>
      </details>
      {issues.size > 0 && <p className="text-[13px] text-red-700" role="alert">{t("errors.validation")}</p>}{save.isError && <LpsError error={save.error} />}
      </fieldset>
    </form>}
    </Panel>
    {companyEditor && <LpsCompanyEditor retry={retry} initial={null} onDirtyChange={setCompanyDirty} onPendingChange={setCompanyPending} onClose={() => { setCompanyEditor(false); setCompanyDirty(false); setCompanyPending(false); }} onSaved={(value) => { setCompany(value); patch({ companyId: value.id, manufacturerProfileId: "" }); setCompanyEditor(false); setCompanyDirty(false); setCompanyPending(false); }} />}
  </>;
}
