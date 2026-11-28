import { createContext, useContext } from "react";

/**
 * `F.markPanelDirty` для элементов, меняющих значение через React, а не через `input`/`change` поля формы:
 * панель передаёт функцию через контекст (он проходит и через порталы, в том числе в `#final-popover`).
 * Вне панели контекста нет, и ничего не происходит. У вложенной панели — свой контекст.
 */
export const PanelDirtyContext = createContext<(() => void) | null>(null);

/**
 * Возвращает `mark(trigger)`: помечает панель изменённой, если элемент управления лежит в `<form>`.
 * Условие как в прототипе: `choice-select` — скрытое поле в `#final-overlay form` (`ui.js`, `F.actions['choice-select']`);
 * фильтры — «черновая» область (`F.isDraftScope`: фильтры подписки и выгрузки, они правятся в форме панели).
 */
export function usePanelDirty() {
  const markDirty = useContext(PanelDirtyContext);
  return (trigger: Element | null | undefined) => {
    if (markDirty && trigger?.closest("form")) markDirty();
  };
}
