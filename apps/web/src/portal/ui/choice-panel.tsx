import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "use-intl";

import { FilterSummary } from "./filter-control";
import { type ChoiceOption, sortedOptions } from "./filter-state";
import { Icon } from "./icon";
import { PopoverPanel } from "./popover";

export type { ChoiceOption };

export type ChoicePanelProps = {
  anchor: HTMLElement | null;
  options: readonly ChoiceOption[];
  value: string;
  onSelect: (value: string) => void;
  onClose: () => void;
  searchLabel?: string;
  ariaLabel?: string;
  /** Список шириной с поле. Теперь так у всех списков; признак оставлен для вызовов из прототипа. */
  fieldPopover?: boolean;
  /** Workflow decisions retain their supplied order in every language. */
  sortByLabel?: boolean;
  /** Minimum usable height below a trigger for a scrollable list. */
  minHeightBelow?: number;
  filterTitle?: string;
  filterLabels?: string[];
  markers?: Record<string, string>;
  /**
   * SYS-02, B-34: внешний поиск не нашёл значений, хотя в списке остались служебные варианты (например, «Без привязки»
   * в новости) — показать это состояние над ними, а не выдавать служебный вариант за совпадение.
   */
  notFound?: string;
  /**
   * Поиск на сервере (длинные справочники профиля: ТН ВЭД, КПВЭД, типы оборудования): строку поиска ведёт вызывающий
   * код, список приходит готовым и не фильтруется и не сортируется здесь.
   */
  remoteSearch?: { value: string; onChange: (value: string) => void };
  /** Закреплённый низ списка (переход по страницам справочника); не прокручивается вместе с вариантами. */
  footer?: ReactNode;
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
    filterTitle,
    filterLabels,
    markers,
    notFound,
    remoteSearch,
    footer,
    fieldPopover,
    sortByLabel,
    minHeightBelow,
  } = props;
  const t = useTranslations("portal.ui");
  const locale = useLocale();
  const [localQuery, setLocalQuery] = useState("");
  const query = remoteSearch ? remoteSearch.value : localQuery;
  const setQuery = remoteSearch ? remoteSearch.onChange : setLocalQuery;
  const panel = useRef<HTMLDivElement>(null);
  // «Не указано» (пустое значение необязательного поля) остаётся первым, пока нет запроса.
  const blank = query.trim() ? [] : options.filter((option) => option.value === "");
  const items = remoteSearch
    ? options
    : [...blank, ...sortedOptions(options.filter((option) => option.value !== ""), locale, query, sortByLabel)];
  const anchorWidth = anchor?.offsetWidth ?? 0;
  // Список не уже своей кнопки (01.12.2026: «выпадающие списки совпадают по ширине с полем»). Прототип ограничивал
  // список без `fieldPopover` 360 px, и у растянутого поля формы (роль в «Пригласить пользователя») он был уже поля.
  // Замечание владельца 06.12.2026 (SYS-01, apps/web/AGENTS.md «Widths and grids»): список поля формы (`fieldPopover`)
  // ровно шириной кнопки — не шире и не выходит за правый край окна или диалога.
  const width = fieldPopover && anchorWidth ? anchorWidth : Math.max(240, anchorWidth);

  useEffect(() => {
    const root = panel.current;
    const selected = root?.querySelector<HTMLButtonElement>('[aria-selected="true"]');
    const target = searchLabel
      ? root?.querySelector("input[type=search]")
      : selected?.disabled ? root?.querySelector('[role="option"]:not(:disabled)') : selected;
    (target as HTMLElement | null)?.focus({ preventScroll: true });
    // Reveal the selected row in the shortened list without scrolling the surrounding dialog.
    const list = target?.closest<HTMLElement>("[data-pop-scroll]");
    if (minHeightBelow !== undefined && target && list) {
      const row = target.getBoundingClientRect(), view = list.getBoundingClientRect();
      if (row.top < view.top) list.scrollTop += row.top - view.top;
      else if (row.bottom > view.bottom) list.scrollTop += row.bottom - view.bottom;
    }
  }, [searchLabel, minHeightBelow]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    const rows = Array.from(panel.current?.querySelectorAll<HTMLElement>('[role="option"]:not(:disabled)') ?? []);
    if (target.matches("input[type=search]") && ["ArrowDown", "ArrowUp", "Enter"].includes(event.key)) {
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
      minHeightBelow={minHeightBelow}
      fit
      closeOnTab
      panelProps={{ "data-field-choice": "", "data-choice-for": anchor?.id ?? "" }}
      panelRef={panel}
      onKeyDown={onKeyDown}
    >
      {title}
      {notFound && items.length ? (
        <p className="choice-not-found px-3 pt-3 pb-1 text-xs text-slate-500" role="status">
          {notFound}
        </p>
      ) : null}
      {/* SYS-02: без вариантов списка нет — ни пустого listbox, ни его отступов; одно «Ничего не найдено». */}
      {items.length ? (
        <div className="choice-list" role="listbox" data-pop-scroll="" aria-label={anchor?.getAttribute("aria-label") || t("selectValue")}>
          {items.map((option) => {
            const selected = String(option.value) === value;
            const marker = markers?.[String(option.value)];
            return (
              <button
                key={option.value}
                type="button"
                className="choice-option"
                role="option"
                aria-selected={selected}
                disabled={option.disabled}
                aria-disabled={option.disabled || undefined}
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
          })}
        </div>
      ) : (
        <p className="choice-empty px-3 py-5 text-center text-xs text-slate-500" role="status">
          {notFound ?? t("noResults")}
        </p>
      )}
      {footer}
    </PopoverPanel>
  );
}
