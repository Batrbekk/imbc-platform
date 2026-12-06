import type { ReactNode } from "react";

import { fieldErrorId } from "./field-a11y";
// Стили маркера `*` — в src/components/app (в src/portal лежат только копии прототипа и код).
import "@/components/app/form-grid.css";

/** `F.input`: классы текстового поля прототипа. */
export const inputClass =
  "form-input w-full h-9 px-3 rounded-[8px] bg-white border border-border text-[13px] text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary/20";

/** `F.link`: классы ссылки-текста. */
export const linkClass = "font-medium text-primary hover:underline";

/**
 * SYS-06: единственный маркер обязательного поля — `*` после подписи, как в прототипе (`fieldLabel + ' *'`).
 * Для чтения с экрана обязательность сообщает `aria-required` / `required` элемента, а не звёздочка.
 */
export function RequiredMark() {
  return (
    <span className="field-required-mark" aria-hidden="true">
      {" *"}
    </span>
  );
}

/** SYS-06: текст ошибки под полем (`F.field` прототипа: `p#…-error.text-xs.text-red-700`). */
export function FieldErrorText({ id, children }: { id: string; children?: ReactNode }) {
  if (!children) return null;
  return (
    <p id={fieldErrorId(id)} className="field-error-text text-xs text-red-700 mt-1.5 whitespace-pre-line">
      {children}
    </p>
  );
}

/**
 * `F.field`: подпись, элемент ввода и необязательная подсказка. `id` связывает подпись с элементом.
 * SYS-06: `required` ставит маркер `*` после подписи; `error` — текст под полем с id `${id}-error`
 * (элементу ввода передайте `fieldInvalidProps(id, error, required)`).
 */
export function Field({
  label,
  id,
  hint,
  required = false,
  error,
  children,
}: {
  label: string;
  id?: string;
  hint?: string;
  required?: boolean;
  error?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="form-field space-y-2" data-invalid={error ? "" : undefined}>
      <label className="block text-[13px] font-medium text-slate-800" htmlFor={id || undefined}>
        {label}
        {required ? <RequiredMark /> : null}
      </label>
      {children}
      {hint ? <p className="text-xs text-slate-500 leading-relaxed">{hint}</p> : null}
      {id && error ? <FieldErrorText id={id}>{error}</FieldErrorText> : null}
    </div>
  );
}
