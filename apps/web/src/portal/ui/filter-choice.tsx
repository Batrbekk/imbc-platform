import { useState } from "react";
import { useTranslations } from "use-intl";

import { type ChoiceOption, ChoicePanel } from "./choice";
import { FilterControl } from "./filter-control";
import { usePanelDirty } from "./panel-dirty";

/**
 * `F.filterChoice`: фильтр с выбором одного значения. Пустое значение (`emptyValue`) — «фильтр не задан»:
 * сводка пуста, кнопка очистки скрыта, очистка возвращает `emptyValue`.
 */
export function FilterChoice({
  id,
  value,
  options,
  onChange,
  label,
  emptyValue = "",
  idleText,
}: {
  id: string;
  value: string | number;
  options: readonly ChoiceOption[];
  onChange: (value: string) => void;
  label?: string;
  emptyValue?: string | number;
  idleText?: string;
}) {
  const t = useTranslations("portal.ui");
  const [open, setOpen] = useState(false);
  const [button, setButton] = useState<HTMLButtonElement | null>(null);
  // Выбор и очистка в форме панели — правка (`F.markPanelDirty`).
  const markDirty = usePanelDirty();
  const change = (next: string) => {
    markDirty(button);
    onChange(next);
  };
  const title = label || t("filter");
  const selected = options.find((option) => String(option.value) === String(value));
  const labels = String(value) !== String(emptyValue) && selected ? [selected.label] : [];
  return (
    <>
      <FilterControl
        label={title}
        labels={labels}
        fa="choice-open"
        fv={id}
        trigger={{
          id,
          "aria-haspopup": "listbox",
          "aria-expanded": open,
          onClick: () => setOpen((was) => !was),
          onKeyDown: (event) => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              setOpen(true);
            }
          },
        }}
        triggerRef={setButton}
        clearFa="filter-choice-clear"
        onClear={() => {
          setOpen(false);
          change(String(emptyValue));
        }}
        idleText={idleText}
      />
      {open ? (
        <ChoicePanel
          anchor={button}
          options={options}
          value={String(value)}
          filterTitle={title}
          filterLabels={labels}
          onClose={() => setOpen(false)}
          onSelect={(next) => {
            setOpen(false);
            change(next);
            button?.focus({ preventScroll: true });
          }}
        />
      ) : null}
    </>
  );
}
