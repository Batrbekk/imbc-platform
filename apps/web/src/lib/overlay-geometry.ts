// SYS-01 (пакет дизайнера №2, 06.12.2026; A-02, A-07, A-29): одна геометрия для всех всплывающих поверхностей портала —
// панелей фильтров и списков (`PopoverPanel`), меню строк и списков shadcn/Base UI (`Select`, `Combobox`).
// Граница поверхности — видимая область окна, пересечённая с прокручиваемыми предками кнопки и с окном диалога;
// закреплённый подвал диалога (ActionFooter) и его шапка в границу не входят, чтобы список не перекрывал их кнопки.

/** Прямоугольник в координатах окна. */
export type Box = { top: number; left: number; right: number; bottom: number };

/** Зазор между кнопкой и поверхностью. */
export const OVERLAY_GAP = 6;
/** Отступ поверхности от границы (края окна, подвала диалога). */
export const OVERLAY_MARGIN = 8;

const DIALOG = '[role="dialog"], [role="alertdialog"]';
/** Закреплённые шапка и подвал: `Panel` (`section > header/footer`) и shadcn `Dialog` (`data-slot`). */
const DIALOG_HEADER = ':scope > header, [data-slot="dialog-header"], [data-slot="alert-dialog-header"]';
const DIALOG_FOOTER = ':scope > footer, .dialog-footer, [data-slot="dialog-footer"], [data-slot="alert-dialog-footer"]';

function intersect(a: Box, b: Box): Box {
  return { top: Math.max(a.top, b.top), left: Math.max(a.left, b.left), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) };
}

function viewport(): Box {
  const root = document.documentElement;
  // Без полосы прокрутки страницы; jsdom отдаёт clientWidth 0 — тогда размеры окна.
  return { top: 0, left: 0, right: root.clientWidth || window.innerWidth, bottom: root.clientHeight || window.innerHeight };
}

/** Предок прокручивает содержимое по вертикали (или это тело диалога, даже когда прокручивать пока нечего). */
function scrollsVertically(element: Element): boolean {
  if (element.matches(".dialog-body")) return true;
  const overflow = getComputedStyle(element).overflowY;
  return (overflow === "auto" || overflow === "scroll") && element.scrollHeight > element.clientHeight + 1;
}

/**
 * Область, внутри которой поверхность у кнопки `anchor` видна и не закрывает закреплённые элементы окна:
 * окно браузера ∩ прокручиваемые предки ∩ окно диалога без его шапки и подвала (если кнопка между ними).
 * Без отступов — их добавляет размещение.
 */
export function overlayBounds(anchor: Element): Box {
  let box = viewport();
  for (let node = anchor.parentElement; node && node !== document.body; node = node.parentElement) {
    if (!scrollsVertically(node)) continue;
    const rect = node.getBoundingClientRect();
    box = { ...box, top: Math.max(box.top, rect.top), bottom: Math.min(box.bottom, rect.bottom) };
  }
  const dialog = anchor.closest(DIALOG);
  if (dialog) {
    box = intersect(box, dialog.getBoundingClientRect());
    const at = anchor.getBoundingClientRect();
    for (const footer of dialog.querySelectorAll(DIALOG_FOOTER)) {
      const rect = footer.getBoundingClientRect();
      if (rect.height && rect.top >= at.bottom - 1) box.bottom = Math.min(box.bottom, rect.top);
    }
    for (const header of dialog.querySelectorAll(DIALOG_HEADER)) {
      const rect = header.getBoundingClientRect();
      if (rect.height && rect.bottom <= at.top + 1) box.top = Math.max(box.top, rect.bottom);
    }
  }
  return box;
}

/** Меньше этой высоты список у кнопки неудобен (2–3 строки). */
const COMFORT_HEIGHT = 160;

/**
 * Небольшой диалог (площадка: регион и адрес) не оставляет у поля места ни снизу до подвала, ни сверху до шапки.
 * Тогда поверхность может подняться над шапкой диалога до края окна: шапка без действий, а подвал и край окна
 * остаются жёсткой границей снизу. Если места хватает в теле диалога — область не меняется.
 */
export function roomyBounds(anchor: Element, bounds: Box, natural: number): Box {
  const rect = anchor.getBoundingClientRect();
  const below = bounds.bottom - OVERLAY_MARGIN - rect.bottom - OVERLAY_GAP;
  const above = rect.top - OVERLAY_GAP - bounds.top - OVERLAY_MARGIN;
  // A compact dialog can still show a scrollable list above its last field without hiding the title.
  if (anchor.closest(DIALOG) && rect.height > 0 && above >= 2 * rect.height) return bounds;
  if (Math.max(below, above) >= Math.min(natural, COMFORT_HEIGHT)) return bounds;
  return { ...bounds, top: viewport().top };
}

/** Кнопка видна в своей области: иначе поверхность закрывается (A-07: «при уходе триггера закрывать»). */
export function anchorVisible(anchor: Element, bounds = overlayBounds(anchor)): boolean {
  if (!anchor.isConnected) return false;
  const rect = anchor.getBoundingClientRect();
  // Без размеров (нет раскладки, как в jsdom) судить не по чему: поверхность остаётся.
  if (!rect.width && !rect.height) return true;
  return rect.bottom > bounds.top && rect.top < bounds.bottom && rect.right > bounds.left && rect.left < bounds.right;
}

export type Placement = { top: number; left: number; width: number; maxHeight: number; side: "bottom" | "top" };

/**
 * Размещение поверхности естественной высоты `natural` и желаемой ширины `width` у кнопки: снизу, если помещается;
 * иначе сверху, если там места больше; высота ограничена свободным местом (содержимое прокручивается внутри);
 * по горизонтали — от левого края кнопки со сдвигом внутрь области.
 */
export function placeOverlay(anchor: Element, natural: number, width: number, bounds = overlayBounds(anchor), minHeightBelow = natural): Placement {
  const rect = anchor.getBoundingClientRect();
  const inner = { top: bounds.top + OVERLAY_MARGIN, bottom: bounds.bottom - OVERLAY_MARGIN, left: bounds.left + OVERLAY_MARGIN, right: bounds.right - OVERLAY_MARGIN };
  const below = Math.max(0, inner.bottom - rect.bottom - OVERLAY_GAP);
  const above = Math.max(0, rect.top - OVERLAY_GAP - inner.top);
  // `positionFieldChoice` прототипа: вверх, только если снизу не помещается, а сверху места больше.
  // A scrollable picker may need only a few visible rows below; its actual height still uses all available room.
  const side = Math.min(natural, minHeightBelow) <= below || below >= above ? "bottom" : "top";
  const room = side === "bottom" ? below : above;
  const height = Math.min(natural, room);
  const fitWidth = Math.max(0, Math.min(width, inner.right - inner.left));
  const left = Math.max(inner.left, Math.min(rect.left, inner.right - fitWidth));
  return {
    side,
    width: fitWidth,
    maxHeight: room,
    left,
    top: side === "bottom" ? rect.bottom + OVERLAY_GAP : rect.top - OVERLAY_GAP - height,
  };
}

/**
 * Кнопка или поле, открывшие список Base UI: элемент с `aria-controls` на список или окно (кнопка `Select`,
 * `Combobox` с полем поиска внутри), иначе раскрытое поле (`role=combobox`, `aria-expanded=true`).
 */
export function controllingElement(popup: Element): Element | null {
  const ids = [popup, ...popup.querySelectorAll("[id]")].map((element) => element.id).filter(Boolean);
  for (const id of ids) {
    const owner = document.querySelector(`[aria-controls~="${id.replace(/["\\]/g, "\\$&")}"]`);
    if (owner && !popup.contains(owner)) return owner;
  }
  const expanded = [...document.querySelectorAll('[aria-expanded="true"]')].filter(
    (element) => !popup.contains(element) && !element.closest("#final-popover"),
  );
  return expanded.at(-1) ?? null;
}
