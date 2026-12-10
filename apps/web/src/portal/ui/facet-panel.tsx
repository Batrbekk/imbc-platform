import { PickerSearch } from "./search-input";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "use-intl";

import { Button } from "./button";
import { FilterSummary } from "./filter-control";
import { type FilterOption, type FilterValue, sortedOptions } from "./filter-state";
import { PopoverPanel } from "./popover";
import { usePortalFormat } from "./use-portal-format";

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
  searchPlaceholder,
  searchable = true,
  selectAll = false,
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
  /** Подсказка в поле поиска, как у панели прототипа («Найти регион»); по умолчанию «Поиск». */
  searchPlaceholder?: string;
  /** `false` — без поля поиска (короткий список, как «Товарная группа» обзора). */
  searchable?: boolean;
  /** Подвал «Выбрать все / Сбросить» панелей обзора (`op01-*-select-all`) вместо «Сбросить / Готово». */
  selectAll?: boolean | "with-done";
}) {
  const t = useTranslations("portal.ui");
  const locale = useLocale();
  const [own, setOwn] = useState("");
  const query = external ? external.value : own;
  const setQuery = external ? external.onChange : setOwn;
  const search = useRef<HTMLInputElement>(null);
  const fmt = usePortalFormat();
  useEffect(() => {
    // On a phone, let the user open the keyboard only when they actually want to search.
    if (!search.current?.closest(".mobile-filter-detail")) search.current?.focus();
  }, []);
  const matches = sortedOptions(options, locale, external ? "" : query);
  return (
    <PopoverPanel anchor={anchor} onClose={onClose}>
      <FilterSummary label={label} labels={labels} />
      {searchable ? <div className="p-2 border-b border-slate-100">
        <PickerSearch inputRef={search} value={query} onChange={setQuery} label={t("searchInFilter")} placeholder={searchPlaceholder ?? t("search")} />
      </div> : null}
      {/* SYS-01: варианты прокручиваются отдельно от заголовка, поиска и подвала «Сбросить / Готово». */}
      <div className="max-h-60 overflow-y-auto thin-scroll p-1.5 space-y-0.5" data-pop-scroll="">
        {matches.length ? (
          matches.map((option) => {
            const checked = value.includes(option.value);
            return (
              <label
                key={option.value}
                className={`flex items-center gap-2 px-2.5 py-2 rounded-[7px] text-xs cursor-pointer ${checked ? "bg-primary-soft text-primary" : "text-slate-700 hover:bg-slate-50"}`}
                style={option.disabled && !checked ? {opacity:0.55,cursor:"not-allowed"} : undefined}
                data-facet-option={String(option.value)}
              >
                <input
                  type="checkbox"
                  aria-label={option.disabled===undefined?undefined:option.label}
                  aria-describedby={option.disabled===undefined?undefined:`${id}-count-${option.value}`}
                  disabled={option.disabled && !checked}
                  checked={checked}
                  onChange={(event) =>
                    onChange(
                      event.target.checked
                        ? [...new Set([...value, option.value])]
                        : value.filter((v) => v !== option.value),
                    )
                  }
                  className="w-3.5 h-3.5 shrink-0 accent-blue-600 rounded border-slate-300"
                />
                {option.color ? <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: option.color }} aria-hidden="true" /> : null}
                {option.hint ? (
                  <span className="min-w-0 flex-1 text-left">
                    <span className="block font-medium text-slate-900 leading-tight">{option.label}</span>
                    <span className="block text-[11px] text-slate-500 truncate">{option.hint}</span>
                  </span>
                ) : (
                  <span className={option.count === undefined ? undefined : "min-w-0 flex-1 truncate"}>{option.label}</span>
                )}
                {/* `renderOp01RegionOptions`: число вариантов справа, табличными цифрами. */}
                {option.count === undefined ? null : (
                  <span className="ml-auto pl-2 tabular-nums text-[11px] text-slate-400 shrink-0" data-facet-count="" id={option.disabled===undefined?undefined:`${id}-count-${option.value}`}>{fmt.number(option.count)}</span>
                )}
              </label>
            );
          })
        ) : (
          <p className="px-3 py-5 text-center text-xs text-slate-500" role="status">
            {status ?? t("noResults")}
          </p>
        )}
        {status && matches.length ? (
          <p className="px-3 py-2 text-center text-xs text-slate-500" role="status">
            {status}
          </p>
        ) : null}
      </div>
      {paging}
      {selectAll ? (
        <div className="px-2.5 py-2 border-t border-slate-100 bg-slate-50/80 flex items-center justify-between text-xs">
          <button type="button" data-fa="select-all-facet" data-fv={id} className="font-medium text-primary hover:text-primary-dark cursor-pointer"
            onClick={() => onChange([...new Set([...value, ...options.filter((option) => !option.disabled).map((option) => option.value)])])}>{t("selectAll")}</button>
          <button type="button" data-fa="clear-facet" data-fv={id} className="font-medium text-slate-500 hover:text-slate-800 cursor-pointer"
            onClick={() => onChange([])}>{t("reset")}</button>
          {selectAll === "with-done" && <Button label={t("done")} small primary data-fa="close-menu" onClick={onDone ?? onClose} />}
        </div>
      ) : (
        <div className="px-2.5 py-2 border-t border-slate-100 bg-slate-50/80 flex items-center justify-between">
          <Button label={t("reset")} small data-fa="clear-facet" data-fv={id} onClick={() => onChange([])} />
          <Button label={t("done")} small primary data-fa="close-menu" data-fv="" onClick={onDone ?? onClose} />
        </div>
      )}
    </PopoverPanel>
  );
}
