import { DatePicker } from "@/portal/ui/date-picker";
/**
 * Поля формы профиля на компонентах прототипа (решение владельца 06.12.2026: shadcn в профиле производителя не
 * используется): `F.field` — подпись, элемент и ошибка под полем (`@/portal/ui/field`), `F.input` — текстовое поле
 * (`inputClass`), `F.choice` — кнопка `.filter-btn` со списком (`@/portal/ui/choice`).
 */
import { ProfileFieldRemark } from "./review-notes";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { useProfileFieldId, useFieldMessage } from "./form-data";
import { useTranslations } from "use-intl";
import { useFormat } from "@/i18n/format";
import type { ReactNode } from "react";
import type { SectionFieldErrors } from "./section-draft";
import { maskCompanyPhone, maskPhone, PHONE_MASK_PLACEHOLDER } from "./phone-mask";
import { formatPhone } from "@/portal/ui/validate";
import { SuggestInput } from "@/portal/ui/search-combobox";
import { FieldErrorText, RequiredMark, inputClass } from "@/portal/ui/field";
import { fieldInvalidProps } from "@/portal/ui/field-a11y";
import { Choice, type ChoicePanelProps } from "@/portal/ui/choice";
import { cn } from "@/lib/utils";

/** `F.field` (js/ui.js): `.form-field` с подписью, элементом, подсказкой, замечанием SME и ошибкой под полем. */
export function ProfileField({
  id,
  label,
  required = false,
  hint,
  error,
  remark,
  className,
  labelHidden = false,
  children,
}: {
  id: string;
  label: ReactNode;
  required?: boolean;
  hint?: ReactNode;
  error?: ReactNode;
  /** Путь поля для замечания SME (`ProfileFieldRemark`). */
  remark?: string;
  className?: string;
  labelHidden?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={cn("form-field space-y-2", className)} data-invalid={error ? "" : undefined}>
      {labelHidden ? null : (
        <label className="block text-[13px] font-medium text-slate-800" htmlFor={id}>
          {label}
          {required ? <RequiredMark /> : null}
        </label>
      )}
      {children}
      {hint ? <p className="text-xs text-slate-500 leading-relaxed">{hint}</p> : null}
      {remark ? <ProfileFieldRemark path={remark} /> : null}
      <FieldErrorText id={id}>{error}</FieldErrorText>
    </div>
  );
}

/** Значение поля без правки: то же поле прототипа только для чтения (`readonly`), длинный текст переносится. */
export function ReadOnlyValue({ id, value, invalid }: { id: string; value: string; invalid?: boolean }) {
  return (
    <textarea
      id={id}
      value={value}
      readOnly
      rows={1}
      className={cn(inputClass, "form-textarea min-h-9 h-auto resize-none overflow-hidden [overflow-wrap:anywhere]")}
      aria-invalid={invalid || undefined}
    />
  );
}

export function ProfileTextField({
  path,
  label,
  value,
  onChange,
  disabled,
  errors,
  type = "text",
  hint,
  className,
  suggestions,
  required = false,
  placeholder,
}: {
  path: string;
  label: string;
  value: string | null;
  onChange: (value: string) => void;
  disabled: boolean;
  errors: SectionFieldErrors;
  /** Пример значения (`placeholder` прототипа, например «Например: Касымов Ерлан Серикович»). */
  placeholder?: string;
  type?: "text" | "email" | "tel" | "url" | "date";
  hint?: string;
  /** B-30: подсказки при вводе (должность); своё значение тоже принимается. */
  suggestions?: readonly string[];
  /** Ячейка сетки формы, например `formGridFull`. */
  className?: string;
  /** SYS-06: маркер `*` у подписи и `aria-required` у поля ввода. */
  required?: boolean;
}) {
  const fieldId = useProfileFieldId();
  const id = fieldId(path);
  const error = useFieldMessage(errors[path]);
  const format = useFormat();
  const mobile = useSmallScreen();
  // P2-13: телефон вводится по маске +7 (___) ___-__-__, хранится в E.164 (контракт нормализует).
  const phoneMask = path === "companyPhone" ? maskCompanyPhone : maskPhone;
  const shown = type === "date" ? format.date(value) : type === "tel" ? formatPhone(value) : value;
  if (mobile && disabled)
    return (
      <div className={["mfr-read-value", className].filter(Boolean).join(" ")}>
        <span className="text-sm text-muted-foreground">{label}</span>
        <p id={id}>{shown || "—"}</p>
        <ProfileFieldRemark path={path} />
      </div>
    );
  return (
    <ProfileField id={id} label={label} required={required && !disabled} hint={hint} error={error} remark={path} className={className}>
      {disabled ? (
        <ReadOnlyValue id={id} value={shown ?? ""} invalid={Boolean(error)} />
      ) : suggestions?.length ? (
        <SuggestInput
          id={id}
          value={value ?? ""}
          onChange={onChange}
          suggestions={suggestions}
          invalid={Boolean(error)}
          describedBy={error ? `${id}-error` : undefined}
          required={required}
        />
      ) : type === "date" ? (
        <DatePicker id={id} value={value ?? ""} onValueChange={onChange} {...fieldInvalidProps(id, error, required)} />
      ) : (
        <input
          id={id}
          className={inputClass}
          type={type === "url" ? "text" : type}
          inputMode={type === "url" ? "url" : undefined}
          value={type === "tel" ? phoneMask(value ?? "") : (value ?? "")}
          placeholder={type === "tel" ? PHONE_MASK_PLACEHOLDER : placeholder}
          autoComplete={type === "tel" ? "tel" : undefined}
          onChange={(event) => onChange(type === "tel" ? phoneMask(event.target.value) : event.target.value)}
          {...fieldInvalidProps(id, error, required)}
        />
      )}
    </ProfileField>
  );
}

/** Многострочное поле прототипа (`textarea.form-input.form-textarea`). */
export function ProfileTextArea({
  path,
  label,
  value,
  onChange,
  disabled,
  errors,
  hint,
  rows = 3,
  required = false,
  className,
  maxLength,
}: {
  path: string;
  label: string;
  value: string | null;
  onChange: (value: string) => void;
  disabled: boolean;
  errors: SectionFieldErrors;
  hint?: ReactNode;
  rows?: number;
  required?: boolean;
  className?: string;
  maxLength?: number;
}) {
  const fieldId = useProfileFieldId();
  const id = fieldId(path);
  const error = useFieldMessage(errors[path]);
  return (
    <ProfileField id={id} label={label} required={required && !disabled} hint={hint} error={error} remark={path} className={className}>
      <textarea
        id={id}
        rows={rows}
        className={cn(inputClass, "form-textarea h-auto")}
        value={value ?? ""}
        readOnly={disabled}
        maxLength={maxLength}
        onChange={(event) => onChange(event.target.value)}
        {...fieldInvalidProps(id, error, required)}
      />
    </ProfileField>
  );
}

type Option = { value: string; label: string; disabled?: boolean };
/**
 * Выбор значения `F.choice` (PP:299): кнопка `.filter-btn` и список шириной с поле; у необязательного поля первым
 * идёт «Не выбрано». `searchLabel` — поиск внутри списка (длинные справочники, PP:302 `searchLabel`).
 */
export function ProfileChoice({
  id,
  label,
  value,
  choices,
  onChange,
  required,
  invalid,
  describedBy,
  disabled,
  search,
  remoteSearch,
  footer,
  notFound,
  selectedLabel,
  emptyLabel,
  sortByLabel,
}: {
  id: string;
  label: string;
  value: string | null;
  choices: readonly Option[];
  onChange: (value: string | null) => void;
  required?: boolean;
  invalid?: boolean;
  describedBy?: string;
  disabled?: boolean;
  search?: boolean;
  remoteSearch?: ChoicePanelProps["remoteSearch"];
  footer?: ReactNode;
  notFound?: string;
  /** Подпись выбранного значения, которого нет в текущей выдаче поиска (список справочника с сервера). */
  selectedLabel?: string;
  emptyLabel?: string;
  sortByLabel?: boolean;
}) {
  const t = useTranslations("profileEditor");
  const records = useTranslations("profileRecords");
  const selected = choices.find((choice) => choice.value === value);
  const empty = emptyLabel ?? t("selectPlaceholder");
  const caption = selected?.label ?? selectedLabel ?? empty;
  const options = [...(required || remoteSearch ? [] : [{ value: "", label: empty }]), ...choices];
  if (disabled)
    return (
      <button type="button" id={id} className="filter-btn" disabled aria-label={label} aria-describedby={describedBy}>
        <span data-choice-label="">{caption}</span>
      </button>
    );
  return (
    <Choice
      invalid={invalid}
      describedBy={describedBy}
      id={id}
      value={value ?? ""}
      options={options}
      label={caption}
      sortByLabel={sortByLabel}
      ariaLabel={label}
      fieldPopover
      // Поле поиска названо по полю («Поиск: ТН ВЭД»), а не общим «Поиск» — у нескольких списков в окне.
      searchLabel={search || remoteSearch ? records("searchReference", { label }) : undefined}
      remoteSearch={remoteSearch}
      footer={footer}
      notFound={notFound}
      onChange={(next) => onChange(next === "" ? null : next)}
    />
  );
}

export function ProfileChoiceField({
  path,
  label,
  value,
  onChange,
  disabled,
  errors,
  choices,
  className,
  required = false,
  search = false,
}: {
  path: string;
  label: string;
  value: string | null;
  onChange: (value: string | null) => void;
  disabled: boolean;
  errors: SectionFieldErrors;
  choices: readonly Option[];
  /** Ячейка сетки формы, например `formGridFull`. */
  className?: string;
  /** SYS-06: маркер `*` у подписи и `aria-required` у кнопки выбора. */
  required?: boolean;
  /** Поиск внутри списка (UI-контракт: 15+ значений). */
  search?: boolean;
}) {
  const fieldId = useProfileFieldId();
  const id = fieldId(path);
  const error = useFieldMessage(errors[path]);
  const mobile = useSmallScreen();
  if (mobile && disabled)
    return (
      <div className={["mfr-read-value", className].filter(Boolean).join(" ")}>
        <span className="text-sm text-muted-foreground">{label}</span>
        <p id={id}>{choices.find((choice) => choice.value === value)?.label ?? "—"}</p>
        <ProfileFieldRemark path={path} />
      </div>
    );
  return (
    <ProfileField id={id} label={label} required={required && !disabled} error={error} remark={path} className={className}>
      <ProfileChoice
        id={id}
        label={label}
        value={value}
        choices={choices}
        onChange={onChange}
        required={required}
        disabled={disabled}
        search={search || choices.length >= 15}
        invalid={Boolean(error)}
        describedBy={error ? `${id}-error` : undefined}
      />
    </ProfileField>
  );
}

/** Group and server-owned identity errors must be visible even without a matching editable input. */
export function ProfileGroupError({ path, errors }: { path: string; errors: SectionFieldErrors }) {
  const fieldId = useProfileFieldId();
  const error = useFieldMessage(errors[path]);
  return (
    <>
      <FieldErrorText id={fieldId(path)}>{error}</FieldErrorText>
      <ProfileFieldRemark path={path} />
    </>
  );
}

/** Флажок прототипа (`label.mfr-check` с нативным `input[type=checkbox]`, PP:519). */
export function ProfileCheck({
  id,
  label,
  checked,
  disabled,
  onChange,
  hint,
}: {
  id: string;
  label: ReactNode;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  hint?: ReactNode;
}) {
  return (
    <label className="mfr-check" htmlFor={id}>
      <input id={id} type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
      <span>
        {label}
        {hint ? <small className="block text-xs text-slate-500">{hint}</small> : null}
      </span>
    </label>
  );
}

/**
 * Выбор из 2–4 значений (PP:290 `radioFields`): `fieldset.form-field` с подписью-легендой и рядом `label.subscription-radio`
 * с нативными переключателями. У обязательного поля нет варианта «не выбрано».
 */
export function ProfileRadioGroup({
  path,
  label,
  value,
  choices,
  onChange,
  errors,
  required = false,
  disabled = false,
}: {
  path: string;
  label: string;
  value: string | null;
  choices: readonly Option[];
  onChange: (value: string) => void;
  errors: SectionFieldErrors;
  required?: boolean;
  disabled?: boolean;
}) {
  const fieldId = useProfileFieldId();
  const id = fieldId(path);
  const error = useFieldMessage(errors[path]);
  return (
    <fieldset className="form-field space-y-2" data-invalid={error ? "" : undefined}>
      <legend id={id + "-label"} className="block text-[13px] font-medium text-slate-800">
        {label}
        {required ? <RequiredMark /> : null}
      </legend>
      <div
        id={id}
        className="radio-group"
        role="radiogroup"
        aria-labelledby={id + "-label"}
        {...fieldInvalidProps(id, error, required)}
      >
        {choices.map((choice) => (
          <label key={choice.value} className="subscription-radio">
            <input
              type="radio"
              name={id}
              value={choice.value}
              checked={value === choice.value}
              disabled={disabled || choice.disabled}
              onChange={() => onChange(choice.value)}
            />
            {choice.label}
          </label>
        ))}
      </div>
      <ProfileFieldRemark path={path} />
      <FieldErrorText id={id}>{error}</FieldErrorText>
    </fieldset>
  );
}
