import { Autocomplete } from "@base-ui/react/autocomplete";
import { type ReactNode, useState, useRef, useEffect } from "react";
import { useLocale, useTranslations } from "use-intl";
import { reserveDialogPickerRoom } from "@/lib/dialog-picker-room";
import { Input } from "@/components/ui/input";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@/components/ui/combobox";

/**
 * Выпадающий список с поиском для всех кабинетов (shadcn `combobox` на Base UI).
 * Список совпадает по ширине с полем и не обрезается диалогом; у варианта —
 * название и вторая строка (БИН, страна), длинные названия переносятся.
 * Поиск ведёт вызывающий код (`filter={null}`): значения приходят с сервера.
 */
export function SearchCombobox<T>({
  id,
  items,
  value,
  inputValue,
  onInputValueChange,
  onValueChange,
  itemKey,
  itemLabel,
  itemDescription,
  itemDisabled,
  placeholder,
  label,
  initiallyOpen = false,
  clearSearchAfterPick = false,
  empty,
  disabled,
  invalid,
  describedBy,
  maxLength,
}: {
  id: string;
  items: T[];
  value: T | null;
  inputValue: string;
  onInputValueChange: (value: string) => void;
  onValueChange: (value: T | null) => void;
  itemKey: (item: T) => string;
  itemLabel: (item: T) => string;
  itemDescription?: (item: T) => ReactNode;
  /** Вариант виден, но недоступен для выбора (вторая строка объясняет почему). */
  itemDisabled?: (item: T) => boolean;
  placeholder: string;
  /** An initially open Base UI popup may hide the external label while the input still has focus. */
  label?: string;
  initiallyOpen?: boolean;
  /** A selection is appended outside the field; do not replace the next search with its label. */
  clearSearchAfterPick?: boolean;
  /** Текст пустой выдачи; по умолчанию общее «Ничего не найдено» (SYS-02). `null` — без текста. */
  empty?: ReactNode;
  disabled?: boolean;
  invalid?: boolean;
  describedBy?: string;
  maxLength?: number;
}) {
  const t = useTranslations("portal.ui");
  const anchor = useRef<HTMLDivElement>(null);
  const releaseRoom = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => releaseRoom.current?.(), []);
  const emptyText = empty === undefined ? t("noResults") : empty;
  return (
    <Combobox<T>
      defaultOpen={initiallyOpen}
      onOpenChange={(open) => {
        releaseRoom.current?.();
        releaseRoom.current = open ? reserveDialogPickerRoom(anchor.current, 260) : undefined;
      }}
      items={items}
      filter={null}
      value={value}
      inputValue={inputValue}
      disabled={disabled}
      itemToStringLabel={itemLabel}
      isItemEqualToValue={(a, b) => itemKey(a) === itemKey(b)}
      onInputValueChange={(next, details) => {
        if (!clearSearchAfterPick || details.reason !== "item-press") onInputValueChange(next);
      }}
      onValueChange={(next) => onValueChange(next)}
    >
      <ComboboxInput
        id={id}
        groupRef={anchor}
        autoFocus={initiallyOpen}
        type={clearSearchAfterPick ? "search" : undefined}
        triggerLabel={label ?? placeholder}
        aria-label={label}
        placeholder={placeholder}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        maxLength={maxLength}
        className="portal-combobox-input w-full"
      />
      <ComboboxContent anchor={anchor} className="portal-combobox-content">
        {/* SYS-02: при пустой выдаче остаётся только эта строка — пустой listbox скрыт (overrides.css). */}
        {emptyText ? <ComboboxEmpty>{emptyText}</ComboboxEmpty> : null}
        <ComboboxList>
          {(item: T) => {
            const description = itemDescription?.(item);
            return (
              <ComboboxItem
                key={itemKey(item)}
                value={item}
                disabled={itemDisabled?.(item)}
                className="portal-combobox-item"
              >
                <span className="grid min-w-0 gap-0.5">
                  <span className="whitespace-normal break-words font-medium text-slate-900">{itemLabel(item)}</span>
                  {description ? <span className="text-xs text-slate-500 tabular-nums">{description}</span> : null}
                </span>
              </ComboboxItem>
            );
          }}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}

/**
 * B-30: текстовое поле с подсказками (должность контакта): варианты появляются при вводе, выбираются мышью и
 * клавиатурой, но можно оставить и своё значение. Список — тот же `ComboboxContent` с общей границей SYS-01; без
 * совпадений списка нет (SYS-02), свободный ввод — не ошибка.
 */
export function SuggestInput({
  id,
  value,
  onChange,
  suggestions,
  invalid,
  describedBy,
  maxLength,
  required,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  suggestions: readonly string[];
  invalid?: boolean;
  describedBy?: string;
  maxLength?: number;
  /** SYS-06: обязательное поле — `aria-required`. */
  required?: boolean;
}) {
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const query = value.trim().toLocaleLowerCase(locale);
  const matches = suggestions.filter((item) => {
    const text = item.toLocaleLowerCase(locale);
    return !query || (text.includes(query) && text !== query);
  });
  return (
    <Autocomplete.Root
      items={suggestions}
      filteredItems={matches}
      value={value}
      onValueChange={(next) => onChange(next)}
      open={open && matches.length > 0}
      onOpenChange={setOpen}
    >
      <Autocomplete.Input
        id={id}
        render={<Input />}
        maxLength={maxLength}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        aria-required={required || undefined}
      />
      <ComboboxContent className="portal-combobox-content">
        <ComboboxList>
          {(item: string) => (
            <Autocomplete.Item key={item} value={item} className="portal-combobox-item">
              {item}
            </Autocomplete.Item>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Autocomplete.Root>
  );
}
