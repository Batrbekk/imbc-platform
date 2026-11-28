import {
  type HTMLAttributes,
  type ReactNode,
  type RefObject,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

/** Корень `#final-popover` из прототипа: всплывающие панели фильтров лежат в нём, от него зависит мобильный CSS. */
function popoverRoot(): HTMLElement {
  let root = document.getElementById("final-popover");
  if (!root) {
    root = document.createElement("div");
    root.id = "final-popover";
    document.body.appendChild(root);
  }
  return root;
}

const MARGIN = 12;

/** `popAt`: под кнопкой с зазором 6px, в пределах окна. */
function placeBelow(pop: HTMLElement, anchor: HTMLElement, width: number) {
  const rect = anchor.getBoundingClientRect();
  pop.style.left = `${Math.max(MARGIN, Math.min(rect.left, window.innerWidth - width - MARGIN))}px`;
  pop.style.top = `${rect.bottom + 6}px`;
  const height = pop.getBoundingClientRect().height;
  pop.style.top = `${Math.max(MARGIN, Math.min(rect.bottom + 6, window.innerHeight - height - MARGIN))}px`;
}

/** `positionFieldChoice`: ограничивает высоту и откидывает вверх, если снизу тесно. Возвращает false, если кнопка ушла из окна диалога. */
function placeField(pop: HTMLElement, anchor: HTMLElement): boolean {
  const rect = anchor.getBoundingClientRect();
  const body = anchor.closest(".dialog-body")?.getBoundingClientRect();
  if (body && (rect.bottom <= body.top || rect.top >= body.bottom)) return false;
  const gap = 6;
  const above = rect.top - gap - MARGIN;
  const below = window.innerHeight - rect.bottom - gap - MARGIN;
  pop.style.maxHeight = "";
  const natural = pop.offsetHeight;
  const up = below < natural && above > below;
  pop.style.maxHeight = `${Math.max(40, up ? above : below)}px`;
  pop.style.left = `${Math.max(MARGIN, Math.min(rect.left, window.innerWidth - pop.offsetWidth - MARGIN))}px`;
  pop.style.top = `${up ? rect.top - gap - pop.offsetHeight : rect.bottom + gap}px`;
  return true;
}

/**
 * Панель из `popAt` (js/ui.js): `.popover.faceted-popover.fixed` в `#final-popover`. Закрывается по Escape
 * (фокус возвращается на кнопку), по нажатию вне панели и кнопки; `closeOnTab` — как у выбора значения.
 * `fit` — позиционирование `positionFieldChoice` (высота по окну, откидывание вверх).
 * Базовый поповер shadcn здесь не подходит: Portal + Positioner Base UI оборачивают панель своими
 * элементами и задают позицию сами, а CSS прототипа ждёт `#final-popover > [data-final-pop]` с `position: fixed`.
 */
export function PopoverPanel({
  anchor,
  onClose,
  width = 288,
  fit = false,
  closeOnTab = false,
  panelProps,
  panelRef,
  onKeyDown,
  children,
}: {
  /** Кнопка, под которой открывается панель. */
  anchor: HTMLElement | null;
  onClose: () => void;
  width?: number;
  fit?: boolean;
  closeOnTab?: boolean;
  panelProps?: HTMLAttributes<HTMLDivElement> & Record<`data-${string}`, string>;
  panelRef?: RefObject<HTMLDivElement | null>;
  onKeyDown?: HTMLAttributes<HTMLDivElement>["onKeyDown"];
  children: ReactNode;
}) {
  const own = useRef<HTMLDivElement>(null);
  const panel = panelRef ?? own;
  const [root] = useState(popoverRoot);
  const panelWidth = Math.min(width, window.innerWidth - 24);

  const close = useEffectEvent(onClose);
  const place = useEffectEvent(() => {
    const pop = panel.current;
    if (!pop || !anchor) return;
    placeBelow(pop, anchor, width);
    if (fit && !placeField(pop, anchor)) close();
  });
  useLayoutEffect(() => place());

  useEffect(() => {
    const dismiss = (restoreFocus: boolean) => {
      close();
      if (restoreFocus) anchor?.focus({ preventScroll: true });
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape" || (closeOnTab && event.key === "Tab")) {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
        }
        dismiss(true);
      }
    };
    const mousedown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (panel.current?.contains(target) || anchor?.contains(target)) return;
      dismiss(false);
    };
    const reposition = (event: Event) => {
      if (fit && !(event.target instanceof Node && panel.current?.contains(event.target))) place();
    };
    document.addEventListener("keydown", keydown, true);
    document.addEventListener("mousedown", mousedown);
    window.addEventListener("resize", reposition);
    document.addEventListener("scroll", reposition, true);
    return () => {
      document.removeEventListener("keydown", keydown, true);
      document.removeEventListener("mousedown", mousedown);
      window.removeEventListener("resize", reposition);
      document.removeEventListener("scroll", reposition, true);
    };
  }, [anchor, closeOnTab, fit, panel]);

  return createPortal(
    <div
      {...panelProps}
      ref={panel}
      className="popover faceted-popover fixed z-[80] animate-pop overflow-hidden"
      data-final-pop=""
      style={{ width: panelWidth }}
      onKeyDown={onKeyDown}
    >
      {children}
    </div>,
    root,
  );
}
