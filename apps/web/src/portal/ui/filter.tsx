import { type ButtonHTMLAttributes, type Ref, useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "use-intl";

import { Button } from "./button";
import { Chevron, FilterSummary } from "./choice";
import { type FilterOption, type FilterValue, sortedOptions } from "./filter-state";
import { Icon } from "./icon";
import { PopoverPanel } from "./popover";

/** `F.filterControl`: кнопка фильтра со сводкой выбранного и кнопкой очистки. */
export function FilterControl({
  label,
  labels,
  fa,
  fv,
  trigger,
  triggerRef,
  clearFa,
  onClear,
  idleText,
  idleLabel,
}: {
  label: string;
  labels: string[];
  fa: string;
  fv: string;
  trigger: ButtonHTMLAttributes<HTMLButtonElement>;
  triggerRef?: Ref<HTMLButtonElement>;
  clearFa: string;
  onClear: () => void;
  idleText?: string;
  idleLabel?: string;
}) {
  const t = useTranslations("portal.ui");
  const n = labels.length;
  const text = n === 1 ? labels[0] : n > 1 ? label : idleText || idleLabel || label;
  const summary = n ? `${label}: ${labels.join(", ")}` : idleLabel || label;
  const clear = t("resetFilter", { name: label });
  return (
    <div className="filter-control" data-filter-active={String(n > 0)}>
      <button
        {...trigger}
        ref={triggerRef}
        type="button"
        className="filter-btn filter-selection-trigger"
        data-fa={fa}
        data-fv={fv}
        title={summary}
        aria-label={summary}
      >
        <span data-choice-label="" className="filter-selection-label">
          {text}
        </span>
        {n > 1 ? <span className="filter-count-badge">{n}</span> : null}
        <Chevron />
      </button>
      {n ? (
        <button
          type="button"
          className="filter-clear"
          data-fa={clearFa}
          data-fv={fv}
          title={clear}
          aria-label={clear}
          onClick={onClear}
        >
          <Icon name="x" />
        </button>
      ) : null}
    </div>
  );
}

/** `drawFacet`: панель множественного выбора с поиском, «Сбросить» и «Готово». */
function FacetPanel({
  id,
  label,
  options,
  value,
  labels,
  onChange,
  onClose,
  anchor,
}: {
  id: string;
  label: string;
  options: FilterOption[];
  value: FilterValue[];
  labels: string[];
  onChange: (values: FilterValue[]) => void;
  onClose: () => void;
  anchor: HTMLElement | null;
}) {
  const t = useTranslations("portal.ui");
  const locale = useLocale();
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => search.current?.focus(), []);
  const matches = sortedOptions(options, locale, query);
  return (
    <PopoverPanel anchor={anchor} onClose={onClose}>
      <FilterSummary label={label} labels={labels} />
      <div className="p-2 border-b border-slate-100">
        <div className="relative">
          <i className="ph ph-magnifying-glass text-[14px] text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            ref={search}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label={t("searchInFilter")}
            placeholder={t("search")}
            className="w-full h-8 pl-8 pr-2.5 rounded-[7px] bg-slate-50 border border-slate-200 text-xs focus:outline-none focus:border-primary"
          />
        </div>
      </div>
      <div className="max-h-60 overflow-y-auto thin-scroll p-1.5 space-y-0.5">
        {matches.length ? (
          matches.map((option) => {
            const checked = value.includes(option.value);
            return (
              <label
                key={option.value}
                className={`flex items-center gap-2 px-2.5 py-2 rounded-[7px] text-xs cursor-pointer ${checked ? "bg-primary-soft text-primary" : "text-slate-700 hover:bg-slate-50"}`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={(event) =>
                    onChange(
                      event.target.checked
                        ? [...new Set([...value, option.value])]
                        : value.filter((v) => v !== option.value),
                    )
                  }
                  className="w-3.5 h-3.5 accent-blue-600 rounded border-slate-300"
                />
                <span>{option.label}</span>
              </label>
            );
          })
        ) : (
          <p className="px-3 py-5 text-center text-xs text-slate-500" role="status">
            {t("nothingFound")}
          </p>
        )}
      </div>
      <div className="px-2.5 py-2 border-t border-slate-100 bg-slate-50/80 flex items-center justify-between">
        <Button label={t("reset")} small data-fa="clear-facet" data-fv={id} onClick={() => onChange([])} />
        <Button label={t("done")} small primary data-fa="close-menu" data-fv="" onClick={onClose} />
      </div>
    </PopoverPanel>
  );
}

/** `F.filter`: фильтр с множественным выбором. `options` — значения или объекты `{ value, label }`. */
export function Filter({
  id,
  label,
  options,
  value,
  onChange,
}: {
  id: string;
  label: string;
  options: Array<FilterValue | FilterOption>;
  value: FilterValue[];
  onChange: (values: FilterValue[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [button, setButton] = useState<HTMLButtonElement | null>(null);
  const values = options.map((o) => (typeof o === "object" ? o : { value: o, label: String(o) }));
  const labels = value.map((v) => values.find((o) => String(o.value) === String(v))?.label ?? String(v));
  return (
    <>
      <FilterControl
        label={label}
        labels={labels}
        fa="filter"
        fv={id}
        trigger={{ "aria-haspopup": "dialog", onClick: () => setOpen((was) => !was) }}
        triggerRef={setButton}
        clearFa="clear-facet"
        onClear={() => onChange([])}
      />
      {open ? (
        <FacetPanel
          id={id}
          label={label}
          options={values}
          value={value}
          labels={labels}
          onChange={onChange}
          onClose={() => setOpen(false)}
          anchor={button}
        />
      ) : null}
    </>
  );
}
