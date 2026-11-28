import { useEffect, useState, useSyncExternalStore } from "react";

import { getPanelStack, isTopPanel, newPanelId, pushPanel, removePanel, subscribePanels } from "./panel-stack";

/**
 * Место окна в стеке панелей: `isTop()` — только верхнее слушает Escape и Tab; `covered` — над ним есть другое окно
 * (тогда его заголовок теряет канонический id). При закрытии фокус возвращается на открывший окно элемент
 * (`panelOrigin`), но только если окно было верхним: закрытие нижнего не уводит фокус из верхнего.
 */
export function usePanelSlot() {
  const [id] = useState(newPanelId);
  // Элемент, открывший панель: читается при первом рендере, пока фокус ещё на нём.
  const [origin] = useState(() => document.activeElement);
  const stack = useSyncExternalStore(subscribePanels, getPanelStack, getPanelStack);
  useEffect(() => {
    pushPanel(id);
    return () => {
      const top = isTopPanel(id);
      removePanel(id);
      if (top && origin instanceof HTMLElement && origin.isConnected) origin.focus({ preventScroll: true });
    };
  }, [id, origin]);
  return { id, isTop: () => isTopPanel(id), covered: stack.includes(id) && stack.at(-1) !== id };
}
