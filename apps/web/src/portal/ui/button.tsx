import type { ButtonHTMLAttributes, ReactNode } from "react";

import { Icon } from "./icon";

type NativeButton = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className" | "children">;

/**
 * Классы `F.btn`; те же — у ссылок в виде кнопок (`apps/web/AGENTS.md`, правило 2 Base UI).
 * Живёт рядом с `Button`, чтобы наборы не разошлись; правка файла перезагрузит страницу целиком.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function buttonClass({ primary, danger, small }: { primary?: boolean; danger?: boolean; small?: boolean } = {}): string {
  const variant = primary ? "button--primary" : danger ? "button--destructive" : "button--secondary";
  const size = small ? "h-8 px-3 text-xs" : "h-9 px-4 text-[13px]";
  const colors = primary
    ? "bg-primary hover:bg-primary-dark text-white shadow-xs"
    : danger
      ? "bg-red-600 hover:bg-red-700 text-white shadow-xs"
      : "bg-white hover:bg-slate-100 border border-border text-slate-700";
  return `button ${variant} inline-flex items-center justify-center gap-2 ${size} rounded-[8px] ${colors} font-medium transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed`;
}

/** `F.btn` из js/ui.js: основная, опасная или вторичная кнопка; `arrow-right` стоит после подписи, остальные значки — перед. */
export function Button({
  label,
  primary,
  danger,
  small,
  icon,
  type = "button",
  ...rest
}: NativeButton & { label: ReactNode; primary?: boolean; danger?: boolean; small?: boolean; icon?: string }) {
  return (
    <button
      {...rest}
      type={type}
      className={buttonClass({ primary, danger, small })}
    >
      {icon && icon !== "arrow-right" ? <Icon name={icon} /> : null}
      <span>{label}</span>
      {icon === "arrow-right" ? <Icon name={icon} /> : null}
    </button>
  );
}

/** `F.ghost`: квадратная кнопка со значком; подпись — и `aria-label`, и `title`. */
export function GhostButton({
  icon,
  label,
  type = "button",
  ...rest
}: NativeButton & { icon: string; label: string }) {
  return (
    <button
      {...rest}
      type={type}
      className="button button--ghost inline-flex items-center justify-center w-8 h-8 rounded-[8px] text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer shrink-0"
      aria-label={label}
      title={label}
    >
      <Icon name={icon} />
    </button>
  );
}
