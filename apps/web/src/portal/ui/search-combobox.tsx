import type { ReactNode } from "react";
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
  placeholder,
  empty,
  disabled,
  invalid,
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
  placeholder: string;
  empty?: ReactNode;
  disabled?: boolean;
  invalid?: boolean;
  maxLength?: number;
}) {
  return (
    <Combobox<T>
      items={items}
      filter={null}
      value={value}
      inputValue={inputValue}
      disabled={disabled}
      itemToStringLabel={itemLabel}
      isItemEqualToValue={(a, b) => itemKey(a) === itemKey(b)}
      onInputValueChange={(next) => onInputValueChange(next)}
      onValueChange={(next) => onValueChange(next)}
    >
      <ComboboxInput
        id={id}
        placeholder={placeholder}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        maxLength={maxLength}
        className="portal-combobox-input w-full"
      />
      <ComboboxContent className="portal-combobox-content">
        {empty ? <ComboboxEmpty>{empty}</ComboboxEmpty> : null}
        <ComboboxList>
          {(item: T) => {
            const description = itemDescription?.(item);
            return (
              <ComboboxItem key={itemKey(item)} value={item} className="portal-combobox-item">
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
