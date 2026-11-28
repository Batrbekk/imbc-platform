import { useState } from "react";

import { FacetPanel } from "./facet-panel";
import { FilterControl } from "./filter-control";
import { type FilterValue, type FilterOption } from "./filter-state";

export { FilterControl, FilterSummary } from "./filter-control";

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
