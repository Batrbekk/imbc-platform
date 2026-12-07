import { entryDisplayName, type DictionaryCode, type DictionaryChoicesPage, type ProductReference } from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { useContext, useEffect, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { useFormat } from "@/i18n/format";
import { api } from "@/lib/api";
import { Button } from "@/portal/ui/button";
import {ProfileEntryReferences,type DraftReference} from "./entry-activity";
import { useAnnualCapacityLabel } from "./annual-capacity";
import { commodityTypeLabel } from "./commodity-label";
import { useFieldMessage, useProfileFieldId } from "./form-data";
import { ProfileChoice, ProfileChoiceField, ProfileField, ProfileGroupError, ReadOnlyValue } from "./form-fields";
import type { SectionFieldErrors } from "./section-draft";
import { cn } from "@/lib/utils";

/**
 * Замечание владельца 06.12.2026: варианты вида «welding — Сварка» показывали служебный код. Код в подписи остаётся
 * только у классификаторов, где он и есть значение для производителя (ТН ВЭД, КПВЭД — MAN-23); у остальных
 * справочников (тип оборудования, процессы, единицы) — только название на языке интерфейса.
 */
const CODED: readonly DictionaryCode[] = ["tn_ved", "kpved"];
// eslint-disable-next-line react-refresh/only-export-components -- помощник рядом с компонентами, которым он служит
export const referenceLabel = (kind: DictionaryCode, code: string, name: string) =>
  CODED.includes(kind) && name !== code ? `${code} — ${name}` : name;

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
  const id = fieldId(path);
  const error = useFieldMessage(errors[path]);
  const t = useTranslations("profileRecords"); const locale = useLocale() as "en" | "ru" | "kk"; const format = useFormat();
  const [search, setSearch] = useState(""); const [query, setQuery] = useState(""); const [page, setPage] = useState(1);
  const memory=useContext(ProfileEntryReferences);
  const [chosen, setChosen] = useState<ProductReference[]>([]);
  useEffect(() => { const timer = setTimeout(() => { setQuery(search.trim()); setPage(1); }, 250); return () => clearTimeout(timer); }, [search]);
  // MAN-23: a manufacturer is offered only types under a current group A–E, named "D · Name".
  const commodity = kind === "commodity_type";
  const annual = useAnnualCapacityLabel();
  const show = (code: string, label: string) => kind === "unit" && allowedCodes ? annual(code, label) : referenceLabel(kind, code, label);
  const result = useQuery({
    queryKey: ["profile", "reference-picker", kind, locale, query, page], enabled: !disabled,
    // Поиск внутри открытого списка не блокирует поле, пока сервер отвечает на новый запрос.
    placeholderData: (previous) => previous,
    queryFn: () => api<DictionaryChoicesPage>(`/v1/dictionaries/${kind}/choices?${new URLSearchParams({ lang: locale, q: query, page: String(page), pageSize: "100", ...(commodity ? { scope: "product" } : {}) })}`),
  });
  const name = (item: ProductReference) => {
    const group = (item as ProductReference & { group?: ProductReference | null }).group;
    if (commodity) return commodityTypeLabel({ ...item, group }, locale, group?.code ?? (item as DraftReference).groupCode ?? null);
    return show(item.code, entryDisplayName(item.names, locale, item.code));
  };
  const choices = (result.data?.items ?? []).filter((item) => !allowedCodes || allowedCodes.includes(item.code))
    .map((item) => ({ value: item.id, label: commodity ? (item.parentCode ? `${item.parentCode} · ${item.name}` : item.name) : show(item.code, item.name), disabled: false }));
  const found = choices.length;
  const metadata = new Map([...chosen, ...Object.values(memory?.items[kind]??{}).filter((item)=>item.id===value), ...selected].map((item) => [item.id, item]));
  for (const item of metadata.values()) if (!choices.some((choice) => choice.value === item.id))
    choices.push({ value: item.id, label: name(item), disabled: item.retired || Boolean(allowedCodes && !allowedCodes.includes(item.code)) });
  const pages = Math.max(1, Math.ceil((result.data?.total ?? 0) / 100));
  if (disabled) return <ProfileField id={id} label={label} className={className} labelHidden={labelHidden}>
    <ReadOnlyValue id={id} value={value && metadata.has(value) ? name(metadata.get(value)!) : value ? t("referenceUnknown") : "—"} />
    <ProfileGroupError path={path} errors={errors} />
  </ProfileField>;
  // Короткий закрытый список (`allowedCodes`, единицы мощности) выбирается сразу, без поиска и страниц.
  const short = Boolean(allowedCodes) && pages <= 1;
  const pick = (next: string | null) => {
    const item = result.data?.items.find((item) => item.id === next);
    const reference: DraftReference | undefined = item ? { id: item.id, code: item.code, retired: false,
      names: { en: null, ru: null, kk: null, [locale]: item.name }, groupCode:item.parentCode } : next ? metadata.get(next) : undefined;
    if (reference) setChosen((previous) => [...previous.filter((item) => item.id !== reference.id), reference]);
    if(reference) memory?.remember(kind,reference);
    onChange(next, reference);
  };
  const failed = result.isError ? <div className="flex flex-wrap items-center gap-2"><p role="alert" className="text-xs text-red-700">{t("referenceError")}</p>
    <Button small label={t("retry")} onClick={() => void result.refetch()} /></div> : null;
  if (short) return <div className={cn("space-y-2", className)}>
    <ProfileChoiceField path={path} label={label} value={value} choices={choices} errors={errors} required={required}
      disabled={result.isPending || result.isError} onChange={pick} />
    {failed}
  </div>;
  // MFR-01 (wave 2, 04.12.2026): поиск — внутри списка выбора, как `F.choice` прототипа с `searchLabel` (PP:302);
  // значения ищет сервер, переход по страницам — в закреплённом низу списка и только когда страниц больше одной.
  // Замечание владельца 06.12.2026: список шириной с кнопку поля (`fieldPopover`) и не выходит за край окна (SYS-01).
  const selectedChoice = choices.find((choice) => choice.value === value);
  return <ProfileField id={id} label={label} required={required} labelHidden={labelHidden} error={error} remark={path} className={className}>
    <ProfileChoice id={id} label={label} value={value} required={required} invalid={Boolean(error)} describedBy={error ? `${id}-error` : undefined}
      disabled={result.isPending && !result.data}
      // Пустая выдача поиска не подмешивает уже выбранное значение: оно остаётся только на кнопке поля.
      choices={query ? choices.slice(0, found) : choices}
      selectedLabel={selectedChoice?.label}
      remoteSearch={{ value: search, onChange: setSearch }}
      onChange={pick}
      footer={pages > 1 ? <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 p-2 text-xs text-slate-500" data-combobox-footer="">
        <Button small label={t("previous")} disabled={result.isFetching || page === 1} onClick={() => setPage((value) => value - 1)} />
        <span aria-live="polite">{t("page", { page: format.number(page), pages: format.number(pages), total: format.number(result.data?.total ?? 0) })}</span>
        <Button small label={t("next")} disabled={result.isFetching || page >= pages} onClick={() => setPage((value) => value + 1)} />
      </div> : null} />
    {failed}
  </ProfileField>;
}

/**
 * A-02: длинный закрытый справочник формы (регионы площадки, 20 значений) — выбор с поиском внутри списка (UI-контракт:
 * 20+ значений → список с поиском), `F.choice` с `searchLabel` (PP:302: `type`, `region`).
 */
export function ProfileSearchChoiceField({ path, label, value, choices, errors, disabled, onChange, className, required = false }: {
  path: string; label: string; value: string | null; choices: readonly { value: string; label: string; disabled?: boolean }[];
  errors: SectionFieldErrors; disabled: boolean; onChange: (value: string | null) => void; className?: string;
  /** SYS-06: маркер `*` у подписи и `aria-required` у кнопки выбора. */
  required?: boolean;
}) {
  return <ProfileChoiceField path={path} label={label} value={value} choices={choices} errors={errors} disabled={disabled}
    onChange={onChange} className={className} required={required} search />;
}

export function ProfileReferenceList({ kind, path, label, ids, selected, onChange, disabled, errors, className, required = false }: {
  kind: DictionaryCode; path: string; label: string; ids: readonly string[]; selected: readonly ProductReference[];
  onChange: (ids: string[]) => void; disabled: boolean; errors: SectionFieldErrors;
  /** Ячейка сетки формы (`FormGrid`). */
  className?: string;
  /** SYS-06: маркер `*` у подписи (обязательный список, например «Основные процессы»). */
  required?: boolean;
}) {
  const locale = useLocale() as "en" | "ru" | "kk"; const t = useTranslations("profileRecords");
  const [added, setAdded] = useState<ProductReference[]>([]);
  const memory=useContext(ProfileEntryReferences);
  const known = new Map([...added, ...Object.values(memory?.items[kind]??{}), ...selected].map((item) => [item.id, item]));
  const fieldId = useProfileFieldId();
  // B-33 (пакет №2): одна прямая подпись поля и выбор внутри списка с поиском — без второй рамки и подписи «Добавить: …».
  return <section id={fieldId(path)} aria-label={label} className={cn("form-field space-y-2", className)}>
    {disabled ? <p className="block text-[13px] font-medium text-slate-800">{label}</p> : <label className="block text-[13px] font-medium text-slate-800" htmlFor={fieldId(`${path}.add`)}>{label}{required ? <span className="field-required-mark" aria-hidden="true">{" *"}</span> : null}</label>}
    <ul className="space-y-2 empty:hidden">{ids.map((id) => { const item = known.get(id); return <li key={id} className="flex items-center justify-between gap-3 text-[13px]">
      <span className="break-words">{item ? referenceLabel(kind, item.code, entryDisplayName(item.names, locale, item.code)) : t("referenceUnknown")}</span>
      {!disabled && <Button small label={t("remove")} onClick={() => onChange(ids.filter((value) => value !== id))} />}
    </li>; })}</ul>
    {!disabled && <ProfileReferencePicker labelHidden kind={kind} path={`${path}.add`} label={label} value={null}
      selected={[]} errors={errors} disabled={disabled} onChange={(id, reference) => {
        if (reference) setAdded((previous) => [...previous.filter((item) => item.id !== reference.id), reference]);
        if (id && !ids.includes(id)) onChange([...ids, id]);
      }} />}
    <ProfileGroupError path={path} errors={errors} />
  </section>;
}
