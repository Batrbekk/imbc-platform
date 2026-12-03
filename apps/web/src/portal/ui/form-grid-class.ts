import type { WheelEvent } from "react";
import { cn } from "cn";
// Стили — в src/components/app: в src/portal лежат только копии прототипа и код (test/portal-styles.test.ts).
import "@/components/app/form-grid.css";

/** Классы сетки (`FormGrid`, form-grid.tsx) для элемента, который сам должен быть `<form>` или `<fieldset>`. */
export function formGridClass(cols: 1 | 2 | 3 = 2, narrow = false): string {
  return cn("form-grid", cols > 1 && `form-grid--${cols}`, narrow && "form-grid--narrow");
}

/** Класс ячейки сетки на всю ширину (`grid-column: 1 / -1`): мультиселекты, адреса, описания, загрузка файлов. */
export const formGridFull = "form-grid__full";

/**
 * Правило 6: колесо мыши над числовым полем в фокусе не меняет значение — поле теряет фокус, страница
 * прокручивается дальше. Для `NumberInput` и для нативных `input[type=number]` портала (`onWheel={blurOnWheel}`).
 */
export function blurOnWheel(event: WheelEvent<HTMLInputElement>): void {
  if (event.currentTarget === document.activeElement) event.currentTarget.blur();
}
