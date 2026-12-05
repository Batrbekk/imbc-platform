import { useLayoutEffect, useRef, useState } from "react";

import { boundaryRect, controllingElement } from "./overlay-geometry";

type Rect = { x: number; y: number; width: number; height: number };

/**
 * SYS-01: граница для `collisionBoundary` позиционера Base UI (`Select`, `Combobox`) — та же, что у панелей портала
 * (`overlayBounds`): окно ∩ прокручиваемые предки кнопки ∩ диалог без шапки и подвала. Хук живёт, пока список открыт
 * (позиционер монтируется в портале только открытым), и сверяет границу раз в кадр: прокрутка тела диалога и изменение
 * окна сдвигают подвал, Base UI пересчитывает позицию с новой границей.
 */
export function useOverlayBoundary<T extends Element>() {
  const ref = useRef<T>(null);
  const [rect, setRect] = useState<Rect | undefined>(undefined);
  useLayoutEffect(() => {
    let frame = 0;
    let last = "";
    const tick = () => {
      const element = ref.current;
      const anchor = element ? controllingElement(element) : null;
      const next = anchor ? boundaryRect(anchor) : undefined;
      const key = next ? `${next.x}|${next.y}|${next.width}|${next.height}` : "";
      if (key !== last) {
        last = key;
        setRect(next);
      }
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, []);
  return [ref, rect] as const;
}
