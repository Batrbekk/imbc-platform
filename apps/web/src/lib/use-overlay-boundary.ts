import { useLayoutEffect, useRef, useState } from "react";

import { controllingElement, overlayBounds, placeOverlay, roomyBounds } from "./overlay-geometry";

type Rect = { x: number; y: number; width: number; height: number };
export type OverlayBoundary = { rect: Rect; side: "top" | "bottom" };

/** Предел высоты списка shadcn (`--spacing(72)`). */
const LIST_LIMIT = 288;

/**
 * Высота окна списка без ограничения местом: прокручиваемые области внутри (список Combobox под полем поиска)
 * раскрываются до своего предела из CSS (`max-height` в px), но не выше содержимого.
 */
function naturalHeight(popup: HTMLElement): number {
  let height = Math.max(popup.offsetHeight, popup.scrollHeight);
  for (const inner of popup.querySelectorAll<HTMLElement>("*")) {
    const style = getComputedStyle(inner);
    if (style.overflowY !== "auto" && style.overflowY !== "scroll") continue;
    if (inner.scrollHeight <= inner.clientHeight + 1) continue;
    // Предел из CSS, если он не тот, что уже сжат свободным местом (`--available-height`); иначе — 288 px shadcn.
    const css = style.maxHeight.endsWith("px") ? parseFloat(style.maxHeight) : Infinity;
    const own = css > inner.clientHeight + 1 ? css : Math.max(css, LIST_LIMIT);
    height += Math.max(0, Math.min(inner.scrollHeight, own) - inner.clientHeight);
  }
  return Math.ceil(height);
}

/**
 * SYS-01: граница и сторона для позиционера Base UI (`Select`, `Combobox`) — по той же геометрии, что у панелей
 * портала (`overlayBounds`, `roomyBounds`, `placeOverlay`): окно ∩ прокручиваемые предки кнопки ∩ диалог без шапки
 * и подвала; вверх, если снизу не помещается, а сверху места больше. Сторону выбирает эта геометрия, а не flip
 * Base UI: тот сравнивает уже ограниченную высоту списка и оставался бы снизу.
 *
 * Хук работает только у открытого списка (`data-open` позиционера). Сторона выбирается при открытии и меняется,
 * при изменении границ или содержимого. Расчёт опирается на естественную высоту, а не на уже сжатый список.
 * При закрытии (`data-closed`, анимация выхода) значения не трогаются: смена `side` и границы у закрывающегося
 * списка зацикливала пересчёт позиции floating-ui и вешала страницу («Тип товара» в LPS → Escape).
 */
export function useOverlayBoundary<T extends Element>() {
  const ref = useRef<T>(null);
  const [state, setState] = useState<OverlayBoundary | undefined>(undefined);
  useLayoutEffect(() => {
    let frame = 0;
    let last = "";
    let open = false;
    let side: OverlayBoundary["side"] | undefined;
    let tallest = 0;
    let previousBox = "";
    let previousElement: T | null = null;
    let openedAt = 0;
    const tick = () => {
      frame = requestAnimationFrame(tick);
      const element = ref.current;
      const isOpen = Boolean(element?.hasAttribute("data-open"));
      if (!isOpen && element) element.removeAttribute("data-portal-placed");
      if (isOpen && (!open || previousElement !== element)) {
        previousBox = "";
        previousElement = element;
        openedAt = performance.now();
        side = undefined;
        tallest = 0;
      }
      open = isOpen;
      if (!isOpen || !element) return;
      const control = controllingElement(element);
      const anchor = control?.closest(".portal-combobox-input") ?? control;
      if (!anchor) {
        element.setAttribute("data-portal-placed", "");
        return;
      }
      // Окно списка — самый высокий потомок позиционера (рядом бывают служебные узлы Base UI).
      const popup = [...element.children].reduce<HTMLElement | null>(
        (best, child) =>
          child instanceof HTMLElement && child.offsetHeight > (best?.offsetHeight ?? -1) ? child : best,
        null,
      );
      const natural = popup ? naturalHeight(popup) : 0;
      const bounds = overlayBounds(anchor);
      tallest = Math.max(tallest, natural);
      // По наибольшей высоте за время открытия: граница и сторона не зависят от уже ограниченного списка.
      const roomy = tallest ? roomyBounds(anchor, bounds, tallest) : bounds;
      side = placeOverlay(anchor, tallest, anchor.getBoundingClientRect().width, roomy, Math.min(tallest, 160)).side;
      if (!side) return;
      // Floating UI can publish provisional coordinates before the collision boundary settles.
      // Keep the list measurable; reveal after two matching layout samples on the chosen side.
      if (popup && !element.hasAttribute("data-portal-placed")) {
        const rect = popup.getBoundingClientRect(),
          at = anchor.getBoundingClientRect();
        const box = [rect.x, rect.y, rect.width, rect.height, at.top, at.bottom, side].join("|");
        const aligned = side === "bottom" ? rect.top >= at.bottom - 1 : rect.bottom <= at.top + 1;
        if (
          !at.width ||
          (box === previousBox &&
            (aligned || popup.dataset.alignTrigger === "true" || performance.now() - openedAt > 180))
        )
          element.setAttribute("data-portal-placed", "");
        previousBox = box;
      }
      const next = {
        side,
        rect: {
          x: roomy.left,
          y: roomy.top,
          width: Math.max(0, roomy.right - roomy.left),
          height: Math.max(0, roomy.bottom - roomy.top),
        },
      };
      const key = `${next.side}|${next.rect.x}|${next.rect.y}|${next.rect.width}|${next.rect.height}`;
      if (key !== last) {
        last = key;
        setState(next);
      }
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, []);
  return [ref, state] as const;
}
