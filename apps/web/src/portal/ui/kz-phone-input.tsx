import { useLayoutEffect, useRef, type ComponentProps } from "react";
import { formatNational, nationalDigits, PHONE_MASK_PLACEHOLDER } from "@/features/profile/phone-mask";

type Props = Omit<ComponentProps<"input">, "onChange" | "value" | "defaultValue"> & {
  value: string; onValueChange: (value: string) => void;
};

const count = (text: string) => text.replace(/\D/g, "").length;
function position(value: string, digits: number) {
  let pos = 2;
  for (; pos < value.length && digits > 0; pos++) if (/\d/.test(value[pos]!)) digits--;
  return pos;
}

/** Controlled input with a permanent country code. The caret moves through digits, not mask punctuation. */
export function KzPhoneInput({ value, onValueChange, ...props }: Props) {
  const ref = useRef<HTMLInputElement>(null);
  const caret = useRef<number | null>(null);
  const code = useRef<"plus" | "foreign" | null>(null);
  const national = nationalDigits(value);
  const digits = national ?? "";
  const shown = formatNational(digits);
  function restore() {
    if (caret.current !== null && ref.current) {
      ref.current.setSelectionRange(caret.current, caret.current);
      caret.current = null;
    }
  }
  useLayoutEffect(restore);
  function set(next: string, index: number, rejected = false) {
    const display = formatNational(next);
    if (ref.current) ref.current.value = display;
    caret.current = position(display, index);
    onValueChange(next.length > 0 || rejected ? display : "");
    restore();
  }
  function selection() {
    const el = ref.current!;
    const index = (pos: number | null) => count(shown.slice(2, Math.max(2, pos ?? 2)));
    return [index(el.selectionStart), index(el.selectionEnd)] as const;
  }
  function insert(text: string, paste: boolean) {
    const [a, b] = selection();
    const whole = a === 0 && b === digits.length;
    const part = paste ? nationalDigits(text) : text;
    if (part === null || (!whole && paste && /^(\+|00)/.test(text.trim()))) {
      // Never turn the digits following a foreign prefix into a local phone.
      if (whole) set("", 0, true);
      return;
    }
    const next = digits.slice(0, a) + part + digits.slice(b);
    if (next.length > 10) return;
    set(next, a + part.length);
  }
  return <>
    <input {...props} ref={ref} type="tel" inputMode="tel" autoComplete="tel" placeholder={PHONE_MASK_PLACEHOLDER}
      value={shown}
      onPaste={(event) => { event.preventDefault(); code.current = null; insert(event.clipboardData.getData("text"), true); }}
      onKeyDown={(event) => {
        if (event.metaKey || event.ctrlKey || event.altKey || event.nativeEvent.isComposing) return;
        const [a, b] = selection();
        if (event.key === "Backspace" || event.key === "Delete") {
          event.preventDefault(); code.current = null;
          // A deletion restricted to the prefix must not delete the first subscriber digit.
          const el = ref.current!;
          if (digits && (el.selectionEnd ?? 2) <= 2 && (event.key === "Backspace" || el.selectionStart !== 2 || el.selectionEnd !== 2)) return;
          const start = a === b && event.key === "Backspace" ? Math.max(0, a - 1) : a;
          const end = a === b && event.key === "Delete" ? Math.min(digits.length, b + 1) : b;
          set(digits.slice(0, start) + digits.slice(end), start);
        } else if (event.key.length === 1) {
          event.preventDefault();
          if (event.key === "+" && a === 0 && b === digits.length) { code.current = "plus"; return; }
          if (!/^\d$/.test(event.key)) return;
          if (code.current === "plus") {
            code.current = event.key === "7" ? null : "foreign";
            set("", 0, code.current === "foreign"); return;
          }
          if (code.current === "foreign") {
            if (ref.current!.selectionStart !== 0) return;
            code.current = null;
          }
          if (event.key === "8" && a === 0 && b === digits.length) { set("", 0); return; }
          insert(event.key, false);
        }
      }}
      onChange={(event) => {
        // Mobile keyboards, cut, and browser autofill may emit input without keydown.
        code.current = null;
        const raw = event.currentTarget.value;
        if (digits && [shown.slice(1), "+" + shown.slice(2), shown.slice(2)].includes(raw)) {
          set(digits, 0); return;
        }
        const inputType = (event.nativeEvent as InputEvent).inputType;
        if (digits.length === 10 && inputType === "insertText" && raw.startsWith("+7") && count(raw) > 11) {
          set(digits, selection()[0]); return;
        }
        const next = nationalDigits(raw);
        const before = raw.slice(0, event.currentTarget.selectionStart ?? raw.length);
        set(next ?? "", Math.max(0, count(before) - (raw.startsWith("+7") ? 1 : 0)), next === null && raw !== "+");
      }}
    />
    {national === null && value && <small className="form-hint" dir="ltr">{value}</small>}
  </>;
}
