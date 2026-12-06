import { ProfileFieldRemark } from "./review-notes";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { useProfileFieldId, useFieldMessage } from "./form-data";
import { ArrowDownIcon, ArrowUpIcon, Trash2Icon } from "lucide-react";
import { useTranslations } from "use-intl";
import { useFormat } from "@/i18n/format";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { SectionFieldErrors } from "./section-draft";
import { maskPhone, PHONE_MASK_PLACEHOLDER } from "./phone-mask";
import { formatPhone } from "@/portal/ui/validate";
import { SuggestInput } from "@/portal/ui/search-combobox";
import { RequiredMark } from "@/portal/ui/field";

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
}: {
  path: string;
  label: string;
  value: string | null;
  onChange: (value: string) => void;
  disabled: boolean;
  errors: SectionFieldErrors;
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
  const error = useFieldMessage(errors[path]);
  const format = useFormat();
  const mobile=useSmallScreen();
  // P2-13: телефон вводится по маске +7 (___) ___-__-__, хранится в E.164 (контракт нормализует).
  const shown = type === "date" ? format.date(value) : type === "tel" ? formatPhone(value) : value;
  if(mobile&&disabled)return <div className={["mfr-read-value",className].filter(Boolean).join(" ")}><span className="text-sm text-muted-foreground">{label}</span><p id={fieldId(path)}>{shown||"—"}</p><ProfileFieldRemark path={path}/></div>;
  return (
    <Field data-invalid={Boolean(error)} className={className}>
      <FieldLabel htmlFor={fieldId(path)}>{label}{required && !disabled ? <RequiredMark /> : null}</FieldLabel>
      {disabled ? <Textarea
        id={fieldId(path)}
        value={shown ?? ""}
        readOnly
        rows={1}
        className="min-h-9 resize-none overflow-hidden [overflow-wrap:anywhere]"
        aria-invalid={Boolean(error)}
        aria-describedby={error ? `${fieldId(path)}-error` : undefined}
      /> : suggestions?.length ? <SuggestInput
        id={fieldId(path)}
        value={value ?? ""}
        onChange={onChange}
        suggestions={suggestions}
        invalid={Boolean(error)}
        describedBy={error ? `${fieldId(path)}-error` : undefined}
      /> : <Input
        id={fieldId(path)}
        type={type}
        value={type === "tel" ? maskPhone(value ?? "") : value ?? ""}
        placeholder={type === "tel" ? PHONE_MASK_PLACEHOLDER : undefined}
        autoComplete={type === "tel" ? "tel" : undefined}
        onChange={(event) => onChange(type === "tel" ? maskPhone(event.target.value) : event.target.value)}
        aria-required={required || undefined}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? `${fieldId(path)}-error` : undefined}
      />}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      <ProfileFieldRemark path={path}/>{error && <FieldError id={`${fieldId(path)}-error`}>{error}</FieldError>}
    </Field>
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
}: {
  path: string;
  label: string;
  value: string | null;
  onChange: (value: string | null) => void;
  disabled: boolean;
  errors: SectionFieldErrors;
  choices: readonly { value: string; label: string; disabled?: boolean }[];
  /** Ячейка сетки формы, например `formGridFull`. */
  className?: string;
  /** SYS-06: маркер `*` у подписи и `aria-required` у кнопки выбора. */
  required?: boolean;
}) {
  const t = useTranslations("profileEditor");
  const fieldId = useProfileFieldId();
  const error = useFieldMessage(errors[path]);
  const items = [{ value: null, label: t("selectPlaceholder") }, ...choices];
  const mobile=useSmallScreen();
  if(mobile&&disabled)return <div className={["mfr-read-value",className].filter(Boolean).join(" ")}><span className="text-sm text-muted-foreground">{label}</span><p id={fieldId(path)}>{choices.find(choice=>choice.value===value)?.label??"—"}</p><ProfileFieldRemark path={path}/></div>;
  return (
    <Field data-invalid={Boolean(error)} className={className}>
      <FieldLabel htmlFor={fieldId(path)}>{label}{required && !disabled ? <RequiredMark /> : null}</FieldLabel>
      <Select items={items} value={value} onValueChange={(next) => onChange(next)} disabled={disabled}>
        <SelectTrigger
          id={fieldId(path)}
          className="w-full"
          aria-required={required || undefined}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? `${fieldId(path)}-error` : undefined}
        >
          <SelectValue>{choices.find((choice) => choice.value === value)?.label ?? t("selectPlaceholder")}</SelectValue>
        </SelectTrigger>
        <SelectContent alignItemWithTrigger={false}>
          {items.map((item) => (
            <SelectItem
              key={item.value ?? "empty"}
              value={item.value}
              disabled={"disabled" in item && Boolean(item.disabled)}
            >
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <ProfileFieldRemark path={path}/>{error && <FieldError id={`${fieldId(path)}-error`}>{error}</FieldError>}
    </Field>
  );
}

/** Group and server-owned identity errors must be visible even without a matching editable input. */
export function ProfileGroupError({ path, errors }: { path: string; errors: SectionFieldErrors }) {
  const fieldId = useProfileFieldId();
  const error = useFieldMessage(errors[path]);
  return <>{error && <FieldError id={`${fieldId(path)}-error`}>{error}</FieldError>}<ProfileFieldRemark path={path}/></>;
}

export function ProfileRowActions({
  index,
  count,
  disabled,
  onMove,
  onRemove,
}: {
  index: number;
  count: number;
  disabled: boolean;
  onMove: (to: number) => void;
  onRemove: () => void;
}) {
  const t = useTranslations("profileEditor");
  return (
    <div className="flex gap-1">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        disabled={disabled || index === 0}
        aria-label={t("moveUp")}
        onClick={() => onMove(index - 1)}
      >
        <ArrowUpIcon />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        disabled={disabled || index === count - 1}
        aria-label={t("moveDown")}
        onClick={() => onMove(index + 1)}
      >
        <ArrowDownIcon />
      </Button>
      <Button type="button" variant="ghost" size="icon" disabled={disabled} aria-label={t("remove")} onClick={onRemove}>
        <Trash2Icon />
      </Button>
    </div>
  );
}
