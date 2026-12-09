import { type Ref, type RefObject, useLayoutEffect, useRef, useState } from "react";

import { Icon } from "./icon";

/**
 * P2-17 (wave 2, 04.12.2026): ширина поля поиска, при которой подсказка видна целиком, — ширина строки шрифтом поля и
 * то, что поле отнимает у текста (значок слева, отступы, кнопка очистки). Меряется в документе, без canvas; там, где
 * раскладки нет (jsdom), — 0, и ширина остаётся по стилю.
 */
function usePlaceholderFit(placeholder: string, fieldRef?: RefObject<HTMLInputElement | null>) {
  const own = useRef<HTMLInputElement>(null);
  const input = fieldRef ?? own;
  const [fit, setFit] = useState(0);
  useLayoutEffect(() => {
    const field = input.current;
    if (!field) return;
    let live = true;
    const measure = () => {
      if (!live || !field.isConnected) return;
      const style = getComputedStyle(field);
      const probe = document.createElement("span");
      probe.textContent = placeholder;
      probe.setAttribute("aria-hidden", "true");
      probe.style.cssText = "position:absolute;visibility:hidden;white-space:pre;left:-9999px;top:0";
      probe.style.font = style.font;
      probe.style.letterSpacing = style.letterSpacing;
      document.body.append(probe);
      const text = probe.getBoundingClientRect().width;
      probe.remove();
      const overhead =
        field.offsetWidth - (field.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight));
      setFit(text > 0 ? Math.ceil(text + overhead + 1) : 0);
    };
    measure();
    void document.fonts?.ready.then(measure);
    return () => {
      live = false;
    };
  }, [input, placeholder]);
  return [input, fit ? { minWidth: `min(${fit}px, 100%)` } : undefined] as const;
}

/** `F.search`: поле поиска; `data-final-search` прототипа не нужен (значение и изменения — через props). */
export function SearchInput({
  value,
  onChange,
  placeholder,
  className,
  id,
  autoFocus,
  label,
  fullWidth = false,
  maxLength,
  fieldRef,
  controls,
  clearButton,
  autoComplete,
}: {
  fieldRef?: RefObject<HTMLInputElement | null>;
  controls?: string;
  clearButton?: { id: string; label: string };
  autoComplete?: string;
  maxLength?: number;
  fullWidth?: boolean;
  id?: string;
  autoFocus?: boolean;
  label?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  /** Дополнительный класс корня (шторка фильтров добавляет `mobile-filter-search`). */
  className?: string;
}) {
  // P2-17: поле не уже подсказки — на любом языке она видна целиком (не шире контейнера).
  const [input, fitStyle] = usePlaceholderFit(placeholder, fieldRef);
  return (
    <div
      className={`toolbar-search relative w-full${fullWidth ? "" : " sm:w-[280px]"}${className ? ` ${className}` : ""}`}
      style={fitStyle}
    >
      <Icon
        name="magnifying-glass"
        className="text-[16px] text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
      />
      <input
        ref={input}
        autoComplete={autoComplete}
        aria-controls={controls}
        maxLength={maxLength}
        id={id}
        autoFocus={autoFocus}
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        aria-label={label ?? placeholder}
        // Длинная подсказка (kk, ru) не помещается в 280 px: полный текст — во всплывающей подсказке.
        title={placeholder}
        className="w-full h-9 pl-9 pr-3 rounded-[8px] bg-white border border-border text-[13px] text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary/20"
      />
      {clearButton && value && (
        <button
          type="button"
          id={clearButton.id}
          className="portal-search-clear"
          aria-label={clearButton.label}
          onClick={() => {
            onChange("");
            input.current?.focus();
          }}
        >
          <Icon name="x" />
        </button>
      )}
    </div>
  );
}

/** F.filter / F.choice: the compact search inside a popup, with the same icon inset and focus treatment. */
export function PickerSearch({
  value,
  onChange,
  label,
  placeholder = label,
  inputRef,
}: {
  value: string;
  onChange: (q: string) => void;
  label: string;
  placeholder?: string;
  inputRef?: Ref<HTMLInputElement>;
}) {
  return (
    <div className="relative">
      <i
        aria-hidden="true"
        className="ph ph-magnifying-glass text-[14px] text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
      />
      <input
        ref={inputRef}
        type="search"
        value={value}
        aria-label={label}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className="w-full h-8 pl-8 pr-2.5 rounded-[7px] bg-slate-50 border border-slate-200 text-xs focus:outline-none focus:border-primary"
      />
    </div>
  );
}
