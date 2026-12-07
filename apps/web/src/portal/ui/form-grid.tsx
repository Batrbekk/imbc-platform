import type { ComponentProps, ReactNode, WheelEvent } from "react";
import { cn } from "cn";

import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { blurOnWheel, formGridClass, formGridFieldFoot, formGridFull } from "./form-grid-class";

/**
 * Сетка полей формы (правило компоновки дизайнера, 02.12.2026): `cols` — 1, 2 или 3 колонки на компьютере,
 * 4 — для ряда коротких полей фильтра (уже 1180 px — две), на ширине ≤ 768 px всегда одна. Поле на всю ширину — `FormGridFull` или класс `formGridFull` у ячейки.
 * `narrow` ограничивает одноколоночную форму 640 px (правило 5).
 * `alignRows` (B-08): у полей одного ряда совпадают верх и низ контролов, даже если одна подпись в две строки;
 * каждое поле — shadcn `Field` из подписи, контрола и `FormGridFieldFoot` (подсказка, замечание, ошибка).
 */
export function FormGrid({
  cols = 2,
  narrow = false,
  alignRows = false,
  className,
  ...props
}: ComponentProps<"div"> & { cols?: 1 | 2 | 3 | 4; narrow?: boolean; alignRows?: boolean }) {
  return (
    <div
      data-form-grid={cols}
      className={cn(formGridClass(cols, narrow, alignRows), className)}
      {...props}
    />
  );
}

/** B-08: нижний слот поля в `FormGrid alignRows` — подсказка, замечание и ошибка под контролом. */
export function FormGridFieldFoot({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn(formGridFieldFoot, className)} {...props} />;
}

export function FormGridFull({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn(formGridFull, className)} {...props} />;
}

/**
 * Числовое поле (правило 6): без стрелок браузера, без случайной прокрутки значения колесом, с единицей (`м²`, `%`)
 * суффиксом внутри поля справа. Для дробных значений, которые форма хранит строкой, передайте `type="text"` и
 * `inputMode="decimal"` — вид и суффикс те же.
 */
export function NumberInput({
  suffix,
  className,
  type = "number",
  onWheel,
  ...props
}: ComponentProps<"input"> & { suffix?: ReactNode }) {
  const wheel = (event: WheelEvent<HTMLInputElement>) => {
    blurOnWheel(event);
    onWheel?.(event);
  };
  if (suffix === undefined || suffix === null || suffix === "")
    return <Input type={type} className={cn("number-input", className)} onWheel={wheel} {...props} />;
  return (
    <InputGroup className={className}>
      <InputGroupInput type={type} className="number-input" onWheel={wheel} {...props} />
      <InputGroupAddon align="inline-end" className="number-input-suffix" aria-hidden="true">
        {suffix}
      </InputGroupAddon>
    </InputGroup>
  );
}
