import { Icon } from "./icon";

/** `F.search`: поле поиска; `data-final-search` прототипа не нужен (значение и изменения — через props). */
export function SearchInput({
  value,
  onChange,
  placeholder,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  /** Дополнительный класс корня (шторка фильтров добавляет `mobile-filter-search`). */
  className?: string;
}) {
  return (
    <div className={`toolbar-search relative w-full sm:w-[280px]${className ? ` ${className}` : ""}`}>
      <Icon
        name="magnifying-glass"
        className="text-[16px] text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
      />
      <input
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        // Длинная подсказка (kk, ru) не помещается в 280 px: полный текст — во всплывающей подсказке.
        title={placeholder}
        className="w-full h-9 pl-9 pr-3 rounded-[8px] bg-white border border-border text-[13px] text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary/20"
      />
    </div>
  );
}
