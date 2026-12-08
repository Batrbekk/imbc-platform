import { lazy, Suspense, useEffect, useId, useRef, useState, type ComponentProps } from "react";
import { CalendarDays } from "lucide-react";
import { useTranslations } from "use-intl";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { almatyIsoDate, useFormat } from "@/i18n/format";
import { inputClass } from "./field";
import { usePanelDirty } from "./panel-dirty";

const DateCalendar = lazy(() => import("./date-calendar"));

function localDay(iso?: string) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return undefined;
  const day = new Date(iso + "T12:00:00");
  return Number.isFinite(day.getTime()) && isoDay(day) === iso ? day : undefined;
}
function parseText(raw: string) {
  return raw.trim().replace(/^(\d{2})\.(\d{2})\.(\d{4})$/, "$3-$2-$1");
}
function inRange(iso: string, min?: string, max?: string) {
  return !!localDay(iso) && (!min || iso >= min) && (!max || iso <= max);
}
function isoDay(day: Date) {
  return [
    String(day.getFullYear()).padStart(4, "0"),
    String(day.getMonth() + 1).padStart(2, "0"),
    String(day.getDate()).padStart(2, "0"),
  ].join("-");
}
type Props = Pick<
  ComponentProps<"input">,
  "id" | "name" | "disabled" | "required" | "aria-label" | "aria-required" | "aria-invalid" | "aria-describedby"
> & {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  min?: string;
  max?: string;
  rangeError?: string;
};

/** Users see a calendar date; forms and services always receive YYYY-MM-DD, without a timezone conversion. */
export function DatePicker({
  value,
  defaultValue = "",
  onValueChange,
  min,
  max,
  rangeError,
  id,
  name,
  disabled,
  ...aria
}: Props) {
  const t = useTranslations("datePicker"),
    format = useFormat();
  const markDirty = usePanelDirty(),
    generatedId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false),
    [blurred, setBlurred] = useState(false);
  const [local, setLocal] = useState(defaultValue);
  const iso = value ?? local,
    shown = iso ? format.dateNumeric(iso) : "";
  const [draft, setDraft] = useState<{ source: string; text: string } | null>(null);
  const text = draft?.source === iso ? draft.text : shown;
  const candidate = parseText(text);
  const valid = inRange(candidate, min, max);
  const invalid = !!text && !valid,
    errorId = (id ?? generatedId) + "-calendar-error";
  const message = rangeError && localDay(candidate) ? rangeError : t("invalid");
  const selected = localDay(iso);
  const [today] = useState(() => localDay(almatyIsoDate(Date.now()))!);
  const first = localDay(min),
    last = localDay(max);
  const initial = selected ?? (first && today < first ? first : last && today > last ? last : today);
  useEffect(() => {
    input.current?.setCustomValidity(invalid ? message : "");
  }, [invalid, message]);
  useEffect(() => {
    const form = input.current?.form;
    const reset = () => {
      setLocal(defaultValue);
      setDraft(null);
      setBlurred(false);
      setOpen(false);
    };
    // Several portal forms use noValidate and validate their domain model on submit.
    // An unfinished optional date must not silently turn into an empty filter or value.
    const submit = (event: Event) => {
      if (invalid && !input.current?.matches(":disabled")) {
        event.preventDefault();
        event.stopImmediatePropagation();
        setBlurred(true);
        input.current?.focus();
      }
    };
    form?.addEventListener("reset", reset);
    form?.addEventListener("submit", submit, true);
    return () => {
      form?.removeEventListener("reset", reset);
      form?.removeEventListener("submit", submit, true);
    };
  }, [defaultValue, invalid]);
  function change(next: string) {
    setLocal(next);
    onValueChange?.(next);
    if (!input.current?.closest("[data-final-pop]")) markDirty(input.current);
  }
  return (
    <div className="portal-date-picker">
      <div className="portal-date-control">
        <input
          {...aria}
          type="text"
          id={id ?? generatedId}
          ref={input}
          value={text}
          disabled={disabled}
          className={inputClass}
          placeholder={t("placeholder")}
          autoComplete="off"
          maxLength={10}
          aria-invalid={(blurred && invalid) || aria["aria-invalid"]}
          aria-describedby={
            [aria["aria-describedby"], blurred && invalid ? errorId : null].filter(Boolean).join(" ") || undefined
          }
          onChange={(e) => {
            const raw = e.target.value,
              isoText = parseText(raw);
            const next = inRange(isoText, min, max) ? isoText : "";
            setDraft({ source: next, text: raw });
            change(next);
          }}
          onBlur={() => {
            setBlurred(true);
            if (valid) setDraft(null);
          }}
          onKeyDown={(e) => {
            if (e.altKey && e.key === "ArrowDown") {
              e.preventDefault();
              setOpen(true);
            }
          }}
        />
        {name && <input type="hidden" name={name} value={valid ? candidate : ""} disabled={disabled} />}
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger
            type="button"
            className="portal-date-trigger"
            disabled={disabled}
            aria-label={t("open")}
            title={t("open")}
          >
            <CalendarDays size={17} />
          </PopoverTrigger>
          {open && (
            <PopoverContent
              initialFocus={false}
              align="end"
              className="portal-date-popup"
              aria-label={t("open")}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.stopPropagation();
                  setOpen(false);
                }
              }}
            >
              <Suspense fallback={<div className="h-64 rounded-md bg-slate-50 animate-pulse" aria-busy="true" />}>
                <DateCalendar
                  mode="single"
                  autoFocus
                  today={today}
                  captionLayout="dropdown"
                  selected={selected}
                  defaultMonth={initial}
                  startMonth={first ?? new Date(Math.min(1900, initial.getFullYear()), 0)}
                  endMonth={last ?? new Date(Math.max(today.getFullYear() + 100, initial.getFullYear()), 11)}
                  disabled={[...(first ? [{ before: first }] : []), ...(last ? [{ after: last }] : [])]}
                  onSelect={(day) => {
                    if (day) {
                      change(isoDay(day));
                      setDraft(null);
                      setBlurred(false);
                    }
                    setOpen(false);
                  }}
                />
              </Suspense>
            </PopoverContent>
          )}
        </Popover>
      </div>
      {blurred && invalid && (
        <small className="field-error-text text-red-700" role="alert" id={errorId}>
          {message}
        </small>
      )}
    </div>
  );
}
