import { useState } from "react";

import { syncClippedTitle } from "./clipped-title";
import { Chevron } from "./filter-control";
import { type ChoiceOption } from "./filter-state";
import { type ChoicePanelProps, ChoicePanel } from "./choice-panel";
import { usePanelDirty } from "./panel-dirty";
import { type ReactNode } from "react";

export { ChoicePanel, type ChoicePanelProps, type ChoiceOption };
export { Chevron, FilterSummary } from "./filter-control";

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
  /** Дополнительный класс кнопки: `filter-btn sort-control`. */
  extraClass?: string;
  /** SYS-06: поле формы с ошибкой — `aria-invalid` и связь с текстом ошибки под полем. */
  invalid?: boolean;
  describedBy?: string;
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
  extraClass,
  invalid,
  describedBy,
  ...panel
}: ChoiceProps) {
  const [open, setOpen] = useState(false);
  const [button, setButton] = useState<HTMLButtonElement | null>(null);
  const markDirty = usePanelDirty();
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
        className={extraClass ? `filter-btn ${extraClass}` : "filter-btn"}
        data-fa="choice-open"
        data-fv={id}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={aria}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        onPointerEnter={(event) => syncClippedTitle(event.currentTarget, aria)}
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
            // `choice-select`: скрытое поле в форме панели — правка (`F.markPanelDirty`).
            if (name) markDirty(button);
            onChange(next);
            button?.focus({ preventScroll: true });
          }}
        />
      ) : null}
    </>
  );
}
