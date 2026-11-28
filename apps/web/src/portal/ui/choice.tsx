import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "use-intl";

import { Icon } from "./icon";
import { type ChoiceOption, sortedOptions } from "./filter-state";
import { PopoverPanel } from "./popover";

/** `F.chevronSvg`. */
export function Chevron({ size = 14 }: { size?: number }) {
  return (
    <svg className="filter-chevron" width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="m4 6 4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** `F.filterSummary`. */
export function FilterSummary({ label, labels = [] }: { label: string; labels?: string[] }) {
  const t = useTranslations("portal.ui");
  return (
    <div className="faceted-popover-summary filter-popover-summary">
      <strong>{label}</strong>
      <p>{labels.length ? t("selected", { values: labels.join(", ") }) : t("allValues")}</p>
    </div>
  );
}

export type { ChoiceOption };

export type ChoicePanelProps = {
  anchor: HTMLElement | null;
  options: readonly ChoiceOption[];
  value: string;
  onSelect: (value: string) => void;
  onClose: () => void;
  searchLabel?: string;
  ariaLabel?: string;
  fieldPopover?: boolean;
  filterTitle?: string;
  filterLabels?: string[];
  markers?: Record<string, string>;
};

/** Открытый список из `F.actions['choice-open']` и `choiceItems`: поиск (необязательно), заголовок и варианты. */
export function ChoicePanel(props: ChoicePanelProps) {
  const {
    anchor,
    options,
    value,
    onSelect,
    onClose,
    searchLabel,
    ariaLabel,
    fieldPopover,
    filterTitle,
    filterLabels,
    markers,
  } = props;
  const t = useTranslations("portal.ui");
  const locale = useLocale();
  const [query, setQuery] = useState("");
  const panel = useRef<HTMLDivElement>(null);
  const items = sortedOptions(options, locale, query);
  const anchorWidth = anchor?.offsetWidth ?? 0;
  const width = fieldPopover ? Math.max(240, anchorWidth) : Math.max(240, Math.min(360, anchorWidth));

  useEffect(() => {
    const root = panel.current;
    const target = searchLabel
      ? root?.querySelector("[data-field-choice-search]")
      : root?.querySelector('[aria-selected="true"]');
    (target as HTMLElement | null)?.focus({ preventScroll: true });
  }, [searchLabel]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    const rows = Array.from(panel.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? []);
    if (target.matches("[data-field-choice-search]") && ["ArrowDown", "ArrowUp", "Enter"].includes(event.key)) {
      event.preventDefault();
      if (event.key === "Enter") rows[0]?.click();
      else (event.key === "ArrowDown" ? rows[0] : rows.at(-1))?.focus();
      return;
    }
    if (target.closest(".choice-list") && ["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      const index = rows.indexOf(target);
      const next =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? rows.length - 1
            : (index + (event.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length;
      rows[next]?.focus();
    }
  };

  let title: ReactNode = null;
  if (searchLabel) {
    title = (
      <>
        <div className="filter-popover-summary">
          <strong>{ariaLabel}</strong>
        </div>
        <div className="p-2 border-b border-slate-100">
          <div className="relative">
            <i className="ph ph-magnifying-glass text-[14px] text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              data-field-choice-search=""
              type="search"
              aria-label={searchLabel}
              placeholder={searchLabel}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="w-full h-8 pl-8 pr-2.5 rounded-[7px] bg-slate-50 border border-slate-200 text-xs focus:outline-none focus:border-primary"
            />
          </div>
        </div>
      </>
    );
  } else if (filterTitle) {
    title = <FilterSummary label={filterTitle} labels={filterLabels} />;
  }

  return (
    <PopoverPanel
      anchor={anchor}
      onClose={onClose}
      width={width}
      fit
      closeOnTab
      panelProps={{ "data-field-choice": "" }}
      panelRef={panel}
      onKeyDown={onKeyDown}
    >
      {title}
      <div className="choice-list" role="listbox" aria-label={anchor?.getAttribute("aria-label") || t("selectValue")}>
        {items.length ? (
          items.map((option) => {
            const selected = String(option.value) === value;
            const marker = markers?.[String(option.value)];
            return (
              <button
                key={option.value}
                type="button"
                className="choice-option"
                role="option"
                aria-selected={selected}
                data-fa="choice-select"
                data-fv={JSON.stringify([anchor?.id, String(option.value)])}
                onClick={() => onSelect(String(option.value))}
              >
                {marker ? (
                  <span className="choice-marked-label">
                    <i aria-hidden="true" className={marker} />
                    {option.label}
                  </span>
                ) : (
                  <span>{option.label}</span>
                )}
                {selected ? <Icon name="check" /> : null}
              </button>
            );
          })
        ) : (
          <p className="p-3 text-xs text-slate-500" role="status">
            {t("noResults")}
          </p>
        )}
      </div>
    </PopoverPanel>
  );
}

export type ChoiceProps = Omit<ChoicePanelProps, "anchor" | "options" | "value" | "onSelect" | "onClose"> & {
  id: string;
  value: string | number;
  options: readonly ChoiceOption[];
  onChange: (value: string) => void;
  /** Полная подпись кнопки; без неё — «{prefix}: {выбранное}». */
  label?: string;
  prefix?: string;
  placeholder?: string;
  iconSvg?: ReactNode;
  /** Имя скрытого поля формы. */
  name?: string;
};

/** `F.choice`: кнопка `.filter-btn` и список выбора значения. */
export function Choice({
  id,
  value,
  options,
  onChange,
  label,
  prefix,
  placeholder,
  iconSvg,
  name,
  ...panel
}: ChoiceProps) {
  const [open, setOpen] = useState(false);
  const [button, setButton] = useState<HTMLButtonElement | null>(null);
  const current = String(value);
  const selected =
    options.find((option) => String(option.value) === current) ?? (placeholder ? { label: placeholder } : options[0]);
  const text = label || `${prefix ? `${prefix}: ` : ""}${selected?.label ?? ""}`;
  const aria = panel.ariaLabel || text;
  return (
    <>
      <button
        ref={setButton}
        type="button"
        id={id}
        className="filter-btn"
        data-fa="choice-open"
        data-fv={id}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={aria}
        aria-label={aria}
        onClick={() => setOpen((was) => !was)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        {iconSvg}
        <span data-choice-label="">{text}</span>
        <Chevron />
      </button>
      {name ? <input type="hidden" id={`${id}-value`} name={name} value={current} readOnly /> : null}
      {open ? (
        <ChoicePanel
          {...panel}
          ariaLabel={aria}
          anchor={button}
          options={options}
          value={current}
          onClose={() => setOpen(false)}
          onSelect={(next) => {
            setOpen(false);
            onChange(next);
            button?.focus({ preventScroll: true });
          }}
        />
      ) : null}
    </>
  );
}
