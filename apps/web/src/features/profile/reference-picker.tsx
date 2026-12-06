import { entryDisplayName, type DictionaryCode, type DictionaryChoicesPage, type ProductReference } from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Combobox as ComboboxPrimitive } from "@base-ui/react";
import { useLocale, useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";
import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxItem, ComboboxList, ComboboxTrigger } from "@/components/ui/combobox";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { useFormat } from "@/i18n/format";
import { api } from "@/lib/api";
import {ProfileEntryReferences,type DraftReference} from "./entry-activity";
import { commodityTypeLabel } from "./commodity-label";
import { useFieldMessage, useProfileFieldId } from "./form-data";
import { ProfileFieldRemark } from "./review-notes";
import { ProfileChoiceField, ProfileGroupError } from "./form-fields";
import type { SectionFieldErrors } from "./section-draft";
import { cn } from "@/lib/utils";
import { RequiredMark } from "@/portal/ui/field";

/** Classification lists are searched and paginated on the server, including leading-zero codes. */
export function ProfileReferencePicker({ kind, path, label, value, selected, onChange, disabled, errors, allowedCodes, className, required = false, labelHidden = false }: {
  kind: DictionaryCode; path: string; label: string; value: string | null; selected: readonly ProductReference[];
  onChange: (id: string | null, reference?: ProductReference) => void; disabled: boolean; errors: SectionFieldErrors; allowedCodes?: readonly string[];
  /** Ячейка сетки формы (`FormGrid`). */
  className?: string;
  /** SYS-06: маркер `*` у подписи и `aria-required` у кнопки выбора. */
  required?: boolean;
  /** B-33: подпись поля выбора даёт список (`ProfileReferenceList`, `<label for>` на ту же кнопку) — без второй подписи. */
  labelHidden?: boolean;
}) {
  const fieldId = useProfileFieldId();
  const t = useTranslations("profileRecords"); const locale = useLocale() as "en" | "ru" | "kk"; const format = useFormat();
  const [search, setSearch] = useState(""); const [query, setQuery] = useState(""); const [page, setPage] = useState(1);
  const memory=useContext(ProfileEntryReferences);
  const [chosen, setChosen] = useState<ProductReference[]>([]);
  useEffect(() => { const timer = setTimeout(() => { setQuery(search.trim()); setPage(1); }, 250); return () => clearTimeout(timer); }, [search]);
  // MAN-23: a manufacturer is offered only types under a current group A–E, named "D · Name".
  const commodity = kind === "commodity_type";
  const result = useQuery({
    queryKey: ["profile", "reference-picker", kind, locale, query, page], enabled: !disabled,
    // Поиск внутри открытого поповера не блокирует поле, пока сервер отвечает на новый запрос.
    placeholderData: (previous) => previous,
    queryFn: () => api<DictionaryChoicesPage>(`/v1/dictionaries/${kind}/choices?${new URLSearchParams({ lang: locale, q: query, page: String(page), pageSize: "100", ...(commodity ? { scope: "product" } : {}) })}`),
  });
  const name = (item: ProductReference) => {
    const group = (item as ProductReference & { group?: ProductReference | null }).group;
    if (commodity) return commodityTypeLabel({ ...item, group }, locale, group?.code ?? (item as DraftReference).groupCode ?? null);
    return `${item.code} — ${entryDisplayName(item.names, locale, item.code)}${group ? ` (${group.code} — ${entryDisplayName(group.names, locale, group.code)})` : ""}`;
  };
  const choices = (result.data?.items ?? []).filter((item) => !allowedCodes || allowedCodes.includes(item.code))
    .map((item) => ({ value: item.id, label: commodity ? (item.parentCode ? `${item.parentCode} · ${item.name}` : item.name) : `${item.code} — ${item.name}${item.parentCode ? ` (${item.parentCode})` : ""}`, disabled: false }));
  const found = choices.length;
  const metadata = new Map([...chosen, ...Object.values(memory?.items[kind]??{}).filter((item)=>item.id===value), ...selected].map((item) => [item.id, item]));
  for (const item of metadata.values()) if (!choices.some((choice) => choice.value === item.id))
    choices.push({ value: item.id, label: name(item), disabled: item.retired || Boolean(allowedCodes && !allowedCodes.includes(item.code)) });
  const pages = Math.max(1, Math.ceil((result.data?.total ?? 0) / 100));
  if (disabled) return <Field className={className}><FieldLabel htmlFor={fieldId(path)}>{label}</FieldLabel>
    <Textarea id={fieldId(path)} readOnly rows={1} value={value && metadata.has(value) ? name(metadata.get(value)!) : value ? t("referenceUnknown") : "—"} />
    <ProfileGroupError path={path} errors={errors} />
  </Field>;
  // Короткий закрытый список (`allowedCodes`, единицы мощности) выбирается сразу, без поиска и страниц.
  const short = Boolean(allowedCodes) && pages <= 1;
  const pick = (id: string | null) => {
    const item = result.data?.items.find((item) => item.id === id);
    const reference: DraftReference | undefined = item ? { id: item.id, code: item.code, retired: false,
      names: { en: null, ru: null, kk: null, [locale]: item.name }, groupCode:item.parentCode } : id ? metadata.get(id) : undefined;
    if (reference) setChosen((previous) => [...previous.filter((item) => item.id !== reference.id), reference]);
    if(reference) memory?.remember(kind,reference);
    onChange(id, reference);
  };
  const failed = result.isError ? <div className="flex flex-wrap items-center gap-2"><p role="alert" className="text-sm text-destructive">{t("referenceError")}</p>
    <Button type="button" variant="outline" size="sm" onClick={() => void result.refetch()}>{t("retry")}</Button></div> : null;
  if (short) return <div className={cn("space-y-2", className)}>
    <ProfileChoiceField path={path} label={label} value={value} choices={choices} errors={errors} required={required}
      disabled={result.isPending || result.isError} onChange={pick} />
    {failed}
  </div>;
  // MFR-01 (wave 2, 04.12.2026): поиск — внутри поповера выбора, как `F.choice` прототипа с `searchLabel`; переход по
  // страницам справочника — там же и только когда страниц больше одной. Значения ищет сервер (`filter={null}`).
  return <div className={cn("space-y-2", className)}>
    <SearchablePicker path={path} label={label} value={value} choices={choices} errors={errors} required={required} labelHidden={labelHidden}
      // Пустая выдача поиска не подмешивает уже выбранное значение: оно остаётся только на кнопке поля.
      listed={query ? choices.slice(0, found) : choices} search={search} onSearch={setSearch}
      disabled={result.isPending || result.isError} onChange={pick} page={page}
      pager={pages > 1 ? <div className="flex flex-wrap items-center gap-2 border-t p-2 text-xs text-muted-foreground" data-combobox-footer="">
        <Button type="button" variant="outline" size="sm" disabled={result.isFetching || page === 1} onClick={() => setPage((value) => value - 1)}>{t("previous")}</Button>
        <span aria-live="polite">{t("page", { page: format.number(page), pages: format.number(pages), total: format.number(result.data?.total ?? 0) })}</span>
        <Button type="button" variant="outline" size="sm" disabled={result.isFetching || page >= pages} onClick={() => setPage((value) => value + 1)}>{t("next")}</Button>
      </div> : null} />
    {failed}
  </div>;
}

/**
 * A-02: длинный закрытый справочник формы (регионы площадки, 20 значений) — выбор с поиском внутри списка, как у КПВЭД
 * (UI-контракт: 20+ значений → список с поиском). Недоступное для правки поле остаётся прежним `ProfileChoiceField`.
 */
export function ProfileSearchChoiceField({ path, label, value, choices, errors, disabled, onChange, className, required = false }: {
  path: string; label: string; value: string | null; choices: readonly { value: string; label: string; disabled?: boolean }[];
  errors: SectionFieldErrors; disabled: boolean; onChange: (value: string | null) => void; className?: string;
  /** SYS-06: маркер `*` у подписи и `aria-required` у кнопки выбора. */
  required?: boolean;
}) {
  const locale = useLocale();
  const [search, setSearch] = useState("");
  if (disabled) return <ProfileChoiceField path={path} label={label} value={value} choices={choices} errors={errors} disabled onChange={onChange} className={className} required={required} />;
  const all = choices.map((choice) => ({ value: choice.value, label: choice.label, disabled: Boolean(choice.disabled) }));
  const query = search.trim().toLocaleLowerCase(locale);
  const listed = query ? all.filter((choice) => choice.label.toLocaleLowerCase(locale).includes(query)) : all;
  return <div className={className}>
    <SearchablePicker path={path} label={label} value={value} choices={all} listed={listed} errors={errors} search={search}
      onSearch={setSearch} disabled={false} onChange={onChange} pager={null} page={1} required={required} labelHidden={false} />
  </div>;
}

const ComboboxInputPopup = ComboboxPrimitive.Input;
/** Вид кнопки `SelectTrigger` (base-nova): поле выбора с поиском выглядит как соседние списки формы. */
const selectTriggerClass = "flex h-8 items-center justify-between gap-1.5 rounded-lg border border-input bg-transparent py-2 pr-2 pl-2.5 text-sm transition-colors outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20";
type PickerChoice = { value: string; label: string; disabled: boolean };
/** Кнопка поля как у `Select` и поповер Base UI `Combobox` с полем поиска внутри («Input inside popup»). */
function SearchablePicker({ path, label, value, choices, listed, errors, search, onSearch, disabled, onChange, pager, page, required, labelHidden }: {
  required: boolean; labelHidden: boolean; path: string; label: string; value: string | null; choices: readonly PickerChoice[]; listed: readonly PickerChoice[]; errors: SectionFieldErrors;
  search: string; onSearch: (value: string) => void; disabled: boolean; onChange: (id: string | null) => void; pager: ReactNode;
  /** Номер страницы справочника: при смене список прокручивается к началу (A-29). */
  page: number;
}) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { list.current?.scrollTo?.({ top: 0 }); }, [page]);
  const fieldId = useProfileFieldId();
  const error = useFieldMessage(errors[path]);
  const editor = useTranslations("profileEditor"); const ui = useTranslations("portal.ui"); const t = useTranslations("profileRecords");
  const selected = choices.find((choice) => choice.value === value) ?? null;
  return <Field data-invalid={Boolean(error)}>
    {labelHidden ? null : <FieldLabel htmlFor={fieldId(path)}>{label}{required ? <RequiredMark /> : null}</FieldLabel>}
    <Combobox<PickerChoice> items={[...listed]} filter={null} value={selected} disabled={disabled} inputValue={search}
      itemToStringLabel={(choice) => choice.label} isItemEqualToValue={(a, b) => a.value === b.value}
      onOpenChange={(open) => { if (!open) onSearch(""); }}
      onInputValueChange={(next, details) => { if (details.reason === "input-change" || details.reason === "input-clear") onSearch(next); }}
      onValueChange={(next) => onChange(next?.value ?? null)}>
      <ComboboxTrigger id={fieldId(path)} aria-required={required || undefined} aria-invalid={Boolean(error)} aria-describedby={error ? `${fieldId(path)}-error` : undefined}
        className={cn(selectTriggerClass, "w-full", !selected && "text-muted-foreground")}>
        <span className="min-w-0 flex-1 truncate text-left">{selected?.label ?? editor("selectPlaceholder")}</span>
      </ComboboxTrigger>
      <ComboboxContent className="portal-combobox-content" aria-label={label}>
        <ComboboxInputPopup aria-label={t("searchReference", { label })} placeholder={ui("search")} maxLength={100}
          className="h-8 w-full rounded-md border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring" />
        <ComboboxEmpty>{ui("noResults")}</ComboboxEmpty>
        <ComboboxList ref={list}>
          {(choice: PickerChoice) => <ComboboxItem key={choice.value} value={choice} disabled={choice.disabled} className="portal-combobox-item">
            <span className="whitespace-normal break-words">{choice.label}</span>
          </ComboboxItem>}
        </ComboboxList>
        {pager}
      </ComboboxContent>
    </Combobox>
    <ProfileFieldRemark path={path}/>{error && <FieldError id={`${fieldId(path)}-error`}>{error}</FieldError>}
  </Field>;
}

export function ProfileReferenceList({ kind, path, label, ids, selected, onChange, disabled, errors, className }: {
  kind: DictionaryCode; path: string; label: string; ids: readonly string[]; selected: readonly ProductReference[];
  onChange: (ids: string[]) => void; disabled: boolean; errors: SectionFieldErrors;
  /** Ячейка сетки формы (`FormGrid`). */
  className?: string;
}) {
  const locale = useLocale() as "en" | "ru" | "kk"; const t = useTranslations("profileRecords");
  const [added, setAdded] = useState<ProductReference[]>([]);
  const memory=useContext(ProfileEntryReferences);
  const known = new Map([...added, ...Object.values(memory?.items[kind]??{}), ...selected].map((item) => [item.id, item]));
  const fieldId = useProfileFieldId();
  // B-33 (пакет №2): одна прямая подпись поля и выбор внутри списка с поиском — без второй рамки и подписи «Добавить: …».
  return <section id={fieldId(path)} aria-label={label} className={cn("space-y-2", className)}>
    {disabled ? <p className="text-sm font-medium">{label}</p> : <FieldLabel htmlFor={fieldId(`${path}.add`)}>{label}</FieldLabel>}
    <ul className="space-y-2 empty:hidden">{ids.map((id) => { const item = known.get(id); return <li key={id} className="flex items-start justify-between gap-3 text-sm">
      <span className="break-words">{item ? `${item.code} — ${entryDisplayName(item.names, locale, item.code)}` : t("referenceUnknown")}</span>
      {!disabled && <Button type="button" variant="outline" size="sm" onClick={() => onChange(ids.filter((value) => value !== id))}>{t("remove")}</Button>}
    </li>; })}</ul>
    {!disabled && <ProfileReferencePicker labelHidden kind={kind} path={`${path}.add`} label={label} value={null}
      selected={[]} errors={errors} disabled={disabled} onChange={(id, reference) => {
        if (reference) setAdded((previous) => [...previous.filter((item) => item.id !== reference.id), reference]);
        if (id && !ids.includes(id)) onChange([...ids, id]);
      }} />}
    <ProfileGroupError path={path} errors={errors} />
  </section>;
}
