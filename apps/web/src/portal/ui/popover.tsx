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
import { useTranslations } from "use-intl";

import { anchorVisible, OVERLAY_GAP, overlayBounds, placeOverlay, roomyBounds } from "@/lib/overlay-geometry";
import { GhostButton } from "./button";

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

/** На телефоне меню строки и панели в мобильной шторке фильтров стоят по CSS (`mobile.css`), не у кнопки. */
function placedByCss(pop: HTMLElement): boolean {
  if (!window.matchMedia?.("(max-width: 768px)").matches) return false;
  return Boolean(pop.querySelector("[data-row-actions]")) || document.body.classList.contains("mobile-filter-open");
}

/**
 * SYS-01: позиция панели у кнопки по общей геометрии (`overlay-geometry.ts`) — граница окна, прокручиваемых предков
 * и подвала диалога; вверх, если снизу тесно; высота по свободному месту с прокруткой внутри. false — кнопка ушла из вида.
 */
function place(pop: HTMLElement, anchor: HTMLElement, width: number, minHeightBelow?: number): boolean {
  const bounds = overlayBounds(anchor);
  if (!anchorVisible(anchor, bounds)) return false;
  if (placedByCss(pop)) {
    pop.style.maxHeight = "";
    return true;
  }
  if (anchor.closest(".subscription-draft-facet")) width = Math.max(1,Math.round(anchor.getBoundingClientRect().width));
  pop.style.width = `${width}px`;
  pop.style.maxHeight = "";
  // Естественная высота с дробной частью вверх: иначе список на 1 px ниже содержимого и прокручивается.
  const natural = Math.ceil(pop.getBoundingClientRect().height) || pop.offsetHeight;
  const spot = placeOverlay(anchor, natural, width, roomyBounds(anchor, bounds, natural), minHeightBelow);
  pop.style.width = `${spot.width}px`;
  pop.style.maxHeight = `${spot.maxHeight}px`;
  pop.style.left = `${spot.left}px`;
  // Сверху нижний край панели — над кнопкой с зазором, по высоте после ограничения.
  pop.style.top = `${spot.side === "top" ? anchor.getBoundingClientRect().top - OVERLAY_GAP - pop.offsetHeight : spot.top}px`;
  pop.dataset.side = spot.side;
  return true;
}

/** Открытая панель одна (SYS-01): новая закрывает прежнюю. */
let active: { close: () => void } | null = null;

/** Элементы панели, которые сами отвечают на нажатие. */
const INTERACTIVE = 'button, a[href], input, select, textarea, label, summary, [role="option"], [role="menuitem"], [tabindex]';

/**
 * Кнопка другого всплывающего списка, которую панель закрывает в точке нажатия. Нажатие по неактивной части
 * панели (заголовок, сводка, поля) над такой кнопкой адресовано ей: панель не должна «съедать» этот клик.
 */
function coveredTrigger(pop: HTMLElement, anchor: HTMLElement | null, x: number, y: number): HTMLElement | null {
  if (typeof document.elementsFromPoint !== "function") return null;
  const root = pop.parentElement;
  for (const element of document.elementsFromPoint(x, y)) {
    if (root?.contains(element)) continue;
    const trigger = element.closest<HTMLElement>('[aria-haspopup]:not([disabled])');
    return trigger && trigger !== anchor && !trigger.closest("[inert]") ? trigger : null;
  }
  return null;
}

/**
 * Панель из `popAt` (js/ui.js): `.popover.faceted-popover.fixed` в `#final-popover`. Закрывается по Escape
 * (фокус возвращается на кнопку), по нажатию вне панели и кнопки; `closeOnTab` — как у выбора значения.
 * Позиция — общая для всех панелей (SYS-01): пересчитывается при прокрутке, изменении окна, сдвиге кнопки
 * и изменении содержимого; панель закрывается, когда кнопка уходит из вида. Открыта всегда одна панель.
 * Базовый поповер shadcn здесь не подходит: Portal + Positioner Base UI оборачивают панель своими
 * элементами и задают позицию сами, а CSS прототипа ждёт `#final-popover > [data-final-pop]` с `position: fixed`.
 */
type PopoverPanelProps = {
  /** Кнопка, под которой открывается панель. */
  anchor: HTMLElement | null;
  onClose: () => void;
  width?: number;
  /** Prefer opening below once this much room remains, scrolling any extra content inside. */
  minHeightBelow?: number;
  /** Прежний признак `positionFieldChoice`: теперь так размещаются все панели. */
  fit?: boolean;
  closeOnTab?: boolean;
  panelProps?: HTMLAttributes<HTMLDivElement> & Record<`data-${string}`, string>;
  panelRef?: RefObject<HTMLDivElement | null>;
  onKeyDown?: HTMLAttributes<HTMLDivElement>["onKeyDown"];
  children: ReactNode;
};

export function PopoverPanel(props: PopoverPanelProps) {
  const sheet = props.anchor?.closest<HTMLElement>("[data-filter-detail-pages]");
  return sheet
    ? <MobileFilterDetail {...props} sheet={sheet} />
    : <FloatingPopoverPanel {...props} />;
}

function MobileFilterDetail({ sheet, anchor, panelProps, panelRef, children, onClose, onKeyDown }: PopoverPanelProps & { sheet: HTMLElement }) {
  const t = useTranslations("common");
  useLayoutEffect(() => {
    sheet.querySelector<HTMLButtonElement>(":scope > .mobile-filter-detail > button")?.focus({ preventScroll: true });
    return () => {
      // Restore focus after the picker disappears and its filter button is visible again.
      requestAnimationFrame(() => {
        if (anchor?.isConnected && sheet.hasAttribute("data-filter-detail-pages")) anchor.focus({ preventScroll: true });
      });
    };
  }, [anchor, sheet]);
  return createPortal(
    <div {...panelProps} ref={panelRef} className="mobile-filter-detail" onKeyDown={event => {
      if (event.key === "Escape" && !document.querySelector(".portal-date-popup")) {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      } else onKeyDown?.(event);
    }}>
      <GhostButton icon="arrow-left" label={t("back")} onClick={onClose} />
      {children}
    </div>, sheet);
}

function FloatingPopoverPanel({ anchor, onClose, width = 288, minHeightBelow, closeOnTab = false, panelProps, panelRef, onKeyDown, children }: PopoverPanelProps) {
  const own = useRef<HTMLDivElement>(null);
  const panel = panelRef ?? own;
  const [root] = useState(popoverRoot);

  const close = useEffectEvent(onClose);
  const reposition = useEffectEvent(() => {
    const pop = panel.current;
    if (!pop || !anchor) return;
    if (!place(pop, anchor, width, minHeightBelow)) close();
  });
  // Содержимое меняется с каждым рендером (поиск, подгрузка вариантов): размер и сторона — заново.
  useLayoutEffect(() => reposition());

  useEffect(() => {
    const me = { close: () => close() };
    active?.close();
    active = me;
    return () => {
      if (active === me) active = null;
    };
  }, []);

  useEffect(() => {
    const dismiss = (restoreFocus: boolean) => {
      close();
      if (restoreFocus) anchor?.focus({ preventScroll: true });
    };
    const keydown = (event: KeyboardEvent) => {
      if (document.querySelector(".portal-date-popup")) return;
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
      if ((target instanceof Element && target.closest(".portal-date-popup")) || panel.current?.contains(target) || anchor?.contains(target)) return;
      dismiss(false);
    };
    const click = (event: MouseEvent) => {
      const pop = panel.current;
      const target = event.target;
      if (!pop || !(target instanceof Element) || !pop.contains(target) || target.closest(INTERACTIVE)) return;
      const trigger = coveredTrigger(pop, anchor, event.clientX, event.clientY);
      if (!trigger) return;
      event.preventDefault();
      event.stopPropagation();
      close();
      trigger.focus({ preventScroll: true });
      trigger.click();
    };
    const onScroll = (event: Event) => {
      // Прокрутка списка внутри панели оставляет её на месте (A-07).
      if (!(event.target instanceof Node && panel.current?.contains(event.target))) reposition();
    };
    // Сдвиг кнопки без прокрутки и изменения окна (подгрузка дайджеста над фильтром, A-07): сверка раз в кадр.
    let frame = 0;
    let last = "";
    const watch = () => {
      const rect = anchor?.getBoundingClientRect();
      const key = rect ? `${rect.top}|${rect.left}|${rect.width}|${rect.height}|${window.innerWidth}|${window.innerHeight}` : "";
      if (key !== last) {
        last = key;
        reposition();
      }
      frame = requestAnimationFrame(watch);
    };
    frame = requestAnimationFrame(watch);
    const resized = typeof ResizeObserver === "function" ? new ResizeObserver(() => reposition()) : null;
    if (panel.current) resized?.observe(panel.current);
    if (anchor) resized?.observe(anchor);
    document.addEventListener("keydown", keydown, true);
    document.addEventListener("mousedown", mousedown);
    document.addEventListener("click", click, true);
    window.addEventListener("resize", reposition);
    document.addEventListener("scroll", onScroll, true);
    return () => {
      cancelAnimationFrame(frame);
      resized?.disconnect();
      document.removeEventListener("keydown", keydown, true);
      document.removeEventListener("mousedown", mousedown);
      document.removeEventListener("click", click, true);
      window.removeEventListener("resize", reposition);
      document.removeEventListener("scroll", onScroll, true);
    };
  }, [anchor, closeOnTab, panel]);

  return createPortal(
    <div
      {...panelProps}
      ref={panel}
      className="popover faceted-popover fixed z-[80] animate-pop overflow-hidden"
      data-final-pop=""
      onKeyDown={onKeyDown}
    >
      {children}
    </div>,
    root,
  );
}
