import { type MouseEvent, useEffect, useRef, useSyncExternalStore } from "react";
import { useTranslations } from "use-intl";

import { AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Disclosure } from "./disclosure";
import { Icon } from "./icon";
import { dismissToast, getToasts, subscribeToasts, TOAST_ICONS, toastLift, type ToastItem } from "./toast-store";

const inside = (rect: DOMRect, x: number, y: number) => x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;

/** Карточка `F.toast`: таймер на паузе, пока на ней указатель или фокус; остаток срока сохраняется. */
function ToastCard({ item, newest }: { item: ToastItem; newest: boolean }) {
  const t = useTranslations("portal.ui");
  const shell = useTranslations("portal.shell");
  const card = useRef<HTMLElement>(null);
  const controls = useRef<{ pause: () => void; resume: () => void; setPointer: (value: boolean) => void }>(null);

  useEffect(() => {
    if (item.details) return;
    const element = card.current!;
    let remaining = item.important ? 10000 : 6000;
    let started = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pointerInside = false;
    const dismiss = () => {
      pause();
      dismissToast(item.id);
    };
    function pause() {
      if (timer === undefined) return;
      clearTimeout(timer);
      timer = undefined;
      remaining = Math.max(0, remaining - (performance.now() - started));
    }
    function resume() {
      if (timer !== undefined || pointerInside || element.matches(":focus-within")) return;
      started = performance.now();
      timer = setTimeout(dismiss, remaining);
    }
    const trackPointer = (event: PointerEvent) => {
      const now = inside(element.getBoundingClientRect(), event.clientX, event.clientY);
      if (now === pointerInside) return;
      pointerInside = now;
      if (now) pause();
      else resume();
    };
    controls.current = { pause, resume, setPointer: (value) => (pointerInside = value) };
    document.addEventListener("pointermove", trackPointer, true);
    resume();
    return () => {
      pause();
      document.removeEventListener("pointermove", trackPointer, true);
    };
  }, [item.id, item.important, item.details]);

  const leave = (event: MouseEvent) => {
    const pointerInside = inside(card.current!.getBoundingClientRect(), event.clientX, event.clientY);
    controls.current?.setPointer(pointerInside);
    if (!pointerInside) controls.current?.resume();
  };

  return (
    <article
      ref={card}
      className="portal-toast"
      data-tone={item.type}
      role={item.details ? "alert" : undefined}
      aria-label={item.details ? item.message : undefined}
      data-alert-toast={item.description ? "" : undefined}
      onMouseEnter={() => controls.current?.pause()}
      onMouseLeave={leave}
      onFocus={() => controls.current?.pause()}
      onBlur={() => queueMicrotask(() => controls.current?.resume())}
    >
      <Icon name={TOAST_ICONS[item.type]} />
      <div className="portal-toast-copy">
        {/* Устаревшие интеграции находят новейшее уведомление по этому id. */}
        {item.description ? <>
          <AlertTitle id={newest ? "sonner-toast-text" : undefined}>{item.message}</AlertTitle>
          <AlertDescription>{item.description}</AlertDescription>
        </> : <strong id={newest ? "sonner-toast-text" : undefined}>{item.message}</strong>}
        {item.email ? (
          <span className="notice-email" title={t("emailCopy")}>
            <Icon name="envelope-simple" />
            Email
          </span>
        ) : null}
        {item.open ? (
          <button
            type="button"
            className="toast-open"
            onClick={() => {
              dismissToast(item.id);
              item.open?.();
            }}
          >
            {item.openLabel || t("open")}
            <Icon name="arrow-right" />
          </button>
        ) : null}
      </div>
      <button
        type="button"
        className="toast-close button--ghost"
        aria-label={shell("close")}
        onClick={() => dismissToast(item.id)}
      >
        <Icon name="x" />
      </button>
      {item.details && (
        <Disclosure className="portal-toast-details" title={item.details.label} defaultOpen>
          {item.details.content}
        </Disclosure>
      )}
    </article>
  );
}

/** Контейнер `#sonner-toast` из index.html прототипа; карточки приходят из `toast()`. */
export function ToastStack() {
  const items = useSyncExternalStore(subscribeToasts, getToasts, getToasts);
  const stack = useRef<HTMLDivElement>(null);
  const shown = items.length > 0;
  // Пагинация двигается вместе с прокруткой и раскладкой: пока уведомление видно, подъём сверяется раз в кадр.
  useEffect(() => {
    const element = stack.current;
    if (!shown || !element) return;
    let frame = 0;
    let lift = 0;
    const tick = () => {
      const next = toastLift(element, lift);
      if (next !== lift) {
        lift = next;
        element.style.transform = lift ? `translateY(${-lift}px)` : "";
      }
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => {
      cancelAnimationFrame(frame);
      element.style.transform = "";
    };
  }, [shown]);
  return (
    <div ref={stack} id="sonner-toast" className="toast-stack" aria-live="polite" aria-relevant="additions">
      {items.map((item, index) => (
        <ToastCard key={item.id} item={item} newest={index === items.length - 1} />
      ))}
    </div>
  );
}
