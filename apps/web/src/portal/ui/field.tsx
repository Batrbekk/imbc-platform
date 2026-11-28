import type { ReactNode } from "react";

/** `F.input`: классы текстового поля прототипа. */
export const inputClass =
  "form-input w-full h-9 px-3 rounded-[8px] bg-white border border-border text-[13px] text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary/20";

/** `F.link`: классы ссылки-текста. */
export const linkClass = "font-medium text-primary hover:underline";

/** `F.field`: подпись, элемент ввода и необязательная подсказка. `id` связывает подпись с элементом. */
export function Field({ label, id, hint, children }: { label: string; id?: string; hint?: string; children?: ReactNode }) {
  return (
    <div className="form-field space-y-2">
      <label className="block text-[13px] font-medium text-slate-800" htmlFor={id || undefined}>
        {label}
      </label>
      {children}
      {hint ? <p className="text-xs text-slate-500 leading-relaxed">{hint}</p> : null}
    </div>
  );
}
