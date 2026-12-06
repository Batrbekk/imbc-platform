/**
 * Всплывающая подсказка кнопки фильтра или выбора — только когда её подпись обрезана многоточием (замечание владельца
 * 06.12.2026: «Стадия» под кнопкой «Стадия» повторяет подпись). Доступное имя (`aria-label`) остаётся полным всегда.
 */
export function syncClippedTitle(button: HTMLElement, text: string) {
  const label = button.querySelector<HTMLElement>("[data-choice-label]");
  if (label && label.scrollWidth > label.clientWidth + 1) button.title = text;
  else button.removeAttribute("title");
}
