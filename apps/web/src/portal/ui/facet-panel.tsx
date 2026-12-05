import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "use-intl";

import { Button } from "./button";
import { FilterSummary } from "./filter-control";
import { type FilterOption, type FilterValue, sortedOptions } from "./filter-state";
import { PopoverPanel } from "./popover";

/** `drawFacet`: панель множественного выбора с поиском, «Сбросить» и «Готово». */
export function FacetPanel({
  id,
  label,
  options,
  value,
  labels,
  onChange,
  onClose,
  anchor,
  query: external,
  status,
  paging,
  onDone,
}: {
  id: string;
  label: string;
  options: FilterOption[];
  value: FilterValue[];
  labels: string[];
  onChange: (values: FilterValue[]) => void;
  onClose: () => void;
  anchor: HTMLElement | null;
  /** Внешний поиск (OPR-01): значение и правку держит вызывающий, варианты панель не отбирает (отбор на сервере). */
  query?: { value: string; onChange: (query: string) => void };
  /** Состояние поиска (загрузка, ошибка, «введите название…»): вместо «Ничего не найдено» и строкой под списком. */
  status?: string;
  paging?: ReactNode;
  onDone?: () => void;
}) {
  const t = useTranslations("portal.ui");
  const locale = useLocale();
  const [own, setOwn] = useState("");
  const query = external ? external.value : own;
  const setQuery = external ? external.onChange : setOwn;
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => search.current?.focus(), []);
  const matches = sortedOptions(options, locale, external ? "" : query);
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
      {/* SYS-01: варианты прокручиваются отдельно от заголовка, поиска и подвала «Сбросить / Готово». */}
      <div className="max-h-60 overflow-y-auto thin-scroll p-1.5 space-y-0.5" data-pop-scroll="">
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
            {status ?? t("nothingFound")}
          </p>
        )}
        {status && matches.length ? (
          <p className="px-3 py-2 text-center text-xs text-slate-500" role="status">
            {status}
          </p>
        ) : null}
      </div>
      {paging}
      <div className="px-2.5 py-2 border-t border-slate-100 bg-slate-50/80 flex items-center justify-between">
        <Button label={t("reset")} small data-fa="clear-facet" data-fv={id} onClick={() => onChange([])} />
        <Button label={t("done")} small primary data-fa="close-menu" data-fv="" onClick={onDone ?? onClose} />
      </div>
    </PopoverPanel>
  );
}
