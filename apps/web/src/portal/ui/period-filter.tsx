import { type FormEvent, useState } from "react";
import { useTranslations } from "use-intl";

import { Field, inputClass } from "./field";
import { FilterControl, FilterSummary } from "./filter-control";
import { type FilterState, periodActive } from "./filter-state";
import { usePanelDirty } from "./panel-dirty";
import { PopoverPanel } from "./popover";
import { usePortalFormat } from "./use-portal-format";

type Period = Pick<FilterState, "from" | "to" | "defaultPeriod">;

/** `F.period`: фильтр периода — кнопка, форма «С / По» в поповере и очистка до периода по умолчанию. */
export function PeriodFilter({
  scope,
  value,
  onChange,
}: {
  scope: string;
  value: Period;
  onChange: (period: { from: string; to: string }) => void;
}) {
  const t = useTranslations("portal.ui");
  const format = usePortalFormat();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [button, setButton] = useState<HTMLButtonElement | null>(null);
  // Применение и очистка периода в форме панели — правка (`F.markPanelDirty`).
  const markDirty = usePanelDirty();
  const change = (period: { from: string; to: string }) => {
    markDirty(button);
    onChange(period);
  };
  const from = value.from ?? "";
  const to = value.to ?? "";
  const range = from || to ? `${format.date(from)} — ${format.date(to)}` : t("anyPeriod");

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const nextFrom = String(data.get("from") ?? "");
    const nextTo = String(data.get("to") ?? "");
    if (nextFrom && nextTo && nextFrom > nextTo) {
      setError(t("dateRangeError"));
      return;
    }
    setOpen(false);
    change({ from: nextFrom, to: nextTo });
  };

  return (
    <>
      <FilterControl
        label={t("period")}
        labels={periodActive(value) ? [range] : []}
        fa="period"
        fv={scope}
        trigger={{
          "aria-haspopup": "dialog",
          onClick: () => {
            setError("");
            setOpen((was) => !was);
          },
        }}
        triggerRef={setButton}
        clearFa="clear-period"
        onClear={() => {
          setOpen(false);
          change({ from: value.defaultPeriod?.from ?? "", to: value.defaultPeriod?.to ?? "" });
        }}
        idleLabel={value.defaultPeriod ? range : t("period")}
      />
      {open ? (
        <PopoverPanel anchor={button} onClose={() => setOpen(false)}>
          <FilterSummary label={t("period")} labels={[range]} />
          <form id="final-period-form" className="p-4 space-y-3" onSubmit={submit}>
            <Field label={t("dateFrom")} id="final-date-from">
              <input id="final-date-from" name="from" type="date" className={inputClass} defaultValue={from} />
            </Field>
            <Field label={t("dateTo")} id="final-date-to">
              <input id="final-date-to" name="to" type="date" className={inputClass} defaultValue={to} />
            </Field>
            <p id="final-period-error" className="text-xs text-red-700" role="alert">
              {error}
            </p>
            <div className="flex justify-end">
              <button type="submit" className="h-9 px-4 rounded-[8px] bg-primary text-white text-[13px] font-medium">
                {t("apply")}
              </button>
            </div>
          </form>
        </PopoverPanel>
      ) : null}
    </>
  );
}
