import { useEffect, useState, useSyncExternalStore } from "react";

import { getPanelStack, isTopPanel, newPanelId, pushPanel, removePanel, subscribePanels } from "./panel-stack";

/** Место окна в стеке панелей: `isTop()` — только верхнее слушает Escape и Tab; `covered` — над ним есть другое окно (тогда его заголовок теряет канонический id). */
export function usePanelSlot() {
  const [id] = useState(newPanelId);
  const stack = useSyncExternalStore(subscribePanels, getPanelStack, getPanelStack);
  useEffect(() => {
    pushPanel(id);
    return () => removePanel(id);
  }, [id]);
  return { id, isTop: () => isTopPanel(id), covered: stack.includes(id) && stack.at(-1) !== id };
}
