import { useState } from "react";

import { FacetPanel } from "./facet-panel";
import { FilterControl } from "./filter-control";
import { type FilterValue, type FilterOption } from "./filter-state";
import { usePanelDirty } from "./panel-dirty";

export { FilterControl, FilterSummary } from "./filter-control";

/** `F.filter`: фильтр с множественным выбором. `options` — значения или объекты `{ value, label }`. */
export function Filter({
  id,
  label,
  triggerId,
  idleText, descriptionId,
  options,
  value,
  onChange,
  query,
  status,
  searchPlaceholder,
  searchable,
  selectAll, onPanelChange,
}: {
  id: string;
  triggerId?: string;
  /** Draft forms label the facet above its button and show “Any Value” inside it. */
  idleText?: string;
  descriptionId?: string;
  label: string;
  options: Array<FilterValue | FilterOption>;
  value: FilterValue[];
  onChange: (values: FilterValue[]) => void;
  /** Внешний поиск по вариантам (OPR-01): панель не отбирает варианты сама. */
  query?: { value: string; onChange: (query: string) => void };
  /** Состояние внешнего поиска: загрузка, ошибка, «введите название…». */
  status?: string;
  /** Панель обзора прототипа: подсказка поиска, без поиска, подвал «Выбрать все / Сбросить». */
  searchPlaceholder?: string;
  searchable?: boolean;
  selectAll?: boolean | "with-done";
  onPanelChange?: (open:boolean)=>void;
}) {
  const [open, setOpen] = useState(false);
  const [button, setButton] = useState<HTMLButtonElement | null>(null);
  const markDirty = usePanelDirty();
  // Выбор, «Сбросить» и очистка фильтра в форме панели — правка, как в черновой области прототипа.
  const change = (next: FilterValue[]) => {
    markDirty(button);
    onChange(next);
  };
  const values = options.map((o) => (typeof o === "object" ? o : { value: o, label: String(o) }));
  const labels = value.map((v) => values.find((o) => String(o.value) === String(v))?.label ?? String(v));
  return (
    <>
      <FilterControl
        label={label}
        labels={labels}
        idleText={idleText}
        fa="filter"
        fv={id}
        trigger={{ id: triggerId, "aria-describedby":descriptionId, "aria-haspopup": "dialog", onClick: () => {setOpen(!open);onPanelChange?.(!open);} }}
        triggerRef={setButton}
        clearFa="clear-facet"
        onClear={() => change([])}
      />
      {open ? (
        <FacetPanel
          id={id}
          label={label}
          options={values}
          value={value}
          labels={labels}
          onChange={change}
          onClose={() => {setOpen(false);onPanelChange?.(false);}}
          anchor={button}
          query={query}
          status={status}
          searchPlaceholder={searchPlaceholder}
          searchable={searchable}
          selectAll={selectAll}
        />
      ) : null}
    </>
  );
}
