/**
 * Открытые панели: в прототипе `F.panel` заменяет окно в `#final-overlay`, в React окна накладываются друг на
 * друга — реагирует и держит ловушку фокуса только верхнее. Здесь же блокировка прокрутки страницы:
 * прежнее значение `overflow` сохраняется при первом окне и возвращается при закрытии последнего.
 */
let stack: readonly number[] = [];
let saved = "";
let nextId = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());

export const subscribePanels = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const getPanelStack = () => stack;
export const newPanelId = () => nextId++;
export const isTopPanel = (id: number) => stack.at(-1) === id;

export function pushPanel(id: number) {
  if (stack.includes(id)) return;
  if (!stack.length) {
    saved = document.body.style.overflow;
    document.body.style.overflow = "hidden";
  }
  // Порядок — по id, а не по времени эффекта: id выдаётся при первом рендере, родитель рендерится раньше
  // детей, а эффекты детей срабатывают раньше родительских. Окно в children другого окна — над ним.
  stack = [...stack, id].sort((a, b) => a - b);
  emit();
}

export function removePanel(id: number) {
  if (!stack.includes(id)) return;
  stack = stack.filter((item) => item !== id);
  if (!stack.length) document.body.style.overflow = saved;
  emit();
}

/** Корень `#final-overlay` из прототипа: окна лежат в нём, от него зависит CSS (мобильные таблицы, печать). */
export function overlayRoot(): HTMLElement {
  let root = document.getElementById("final-overlay");
  if (!root) {
    root = document.createElement("div");
    root.id = "final-overlay";
    document.body.appendChild(root);
  }
  return root;
}
