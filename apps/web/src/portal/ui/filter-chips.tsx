import { useTranslations } from "use-intl";

import { type FilterOption, type FilterState, type FilterValue, periodActive } from "./filter-state";
import { Icon } from "./icon";
import { usePortalFormat } from "./use-portal-format";

/** `F.resetButton`. */
export function ResetButton({
  scope,
  label,
  onReset,
  inactive,
}: {
  scope: string;
  label?: string;
  onReset: () => void;
  inactive?: boolean;
}) {
  const t = useTranslations("portal.ui");
  const hidden = inactive ? ({ disabled: true, tabIndex: -1, "aria-hidden": true } as const) : {};
  return (
    <button
      type="button"
      className="filter-reset"
      data-fa="reset-filters"
      data-fv={scope}
      onClick={onReset}
      {...hidden}
    >
      <Icon name="x" />
      <span>{label ?? t("reset")}</span>
    </button>
  );
}

/**
 * `F.inlineReset`: слот под кнопку «Сбросить»; без активных фильтров кнопка отключена и скрыта от вспомогательных технологий.
 * `sortChanged` (замечания владельца 06.12.2026): сортировка не по умолчанию тоже показывает общий «Сбросить» — он
 * возвращает в исходное и условия, и сортировку (`onReset` реестра).
 */
export function InlineReset({
  scope,
  active,
  sortChanged = false,
  onReset,
}: {
  scope: string;
  active: boolean;
  sortChanged?: boolean;
  onReset: () => void;
}) {
  const shown = active || sortChanged;
  return (
    <span className="filter-reset-slot" data-reset-visible={String(shown)}>
      <ResetButton scope={scope} onReset={onReset} inactive={!shown} />
    </span>
  );
}

const chipClass =
  "selected-chip inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[7px] bg-primary-soft border border-primary-border text-primary text-xs font-medium";

/**
 * `F.chips`: чипы выбранных значений и периода и кнопка «Сбросить». Подписи значений берутся из `facets`
 * (варианты по ключу фильтра). Показывать чипы только в нужных областях (`F.isDraftScope`) решает вызывающий.
 */
export function FilterChips({
  scope,
  state,
  facets = {},
  onRemove,
  onClearPeriod,
  onReset,
}: {
  scope: string;
  state: FilterState;
  facets?: Record<string, readonly FilterOption[]>;
  onRemove: (key: string, value: FilterValue) => void;
  onClearPeriod: () => void;
  onReset: () => void;
}) {
  const t = useTranslations("portal.ui");
  const format = usePortalFormat();
  const chips = Object.entries(state.filters ?? {}).flatMap(([key, values]) =>
    values.map((value) => (
      <button
        key={`${key}\u0000${value}`}
        type="button"
        className={chipClass}
        data-fa="remove-filter"
        data-fv={JSON.stringify([scope, key, value])}
        onClick={() => onRemove(key, value)}
      >
        {facets[key]?.find((option) => String(option.value) === String(value))?.label ?? value}
        <Icon name="x" />
      </button>
    )),
  );
  const period = periodActive(state);
  if (!chips.length && !period && !state.q) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {chips}
      {period ? (
        <button type="button" className={chipClass} data-fa="clear-period" data-fv={scope} onClick={onClearPeriod}>
          {!state.from && !state.to ? t("anyPeriod") : `${format.date(state.from)} — ${format.date(state.to)}`}
          <Icon name="x" />
        </button>
      ) : null}
      <ResetButton scope={scope} onReset={onReset} />
    </div>
  );
}
