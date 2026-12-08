import type { ReactNode } from "react";

export type ToastType = "success" | "info" | "warning" | "error";

/** Параметры `F.toast`: тип, письмо-дубль, срок показа, кнопка «Открыть». */
export type ToastOptions = {
  type?: ToastType;
  /** Значок «Email» рядом с текстом (`PortalNotices.emailBadge`). */
  email?: boolean;
  description?: string;
  /** Optional disclosure for actionable validation. It stays until dismissed or the form changes. */
  details?: { label: string; content: ReactNode };
  /** Важное остаётся 10 с вместо 6. */
  important?: boolean;
  /** Кнопка действия: закрывает уведомление и вызывает обработчик. */
  open?: () => void;
  openLabel?: string;
};

export type ToastItem = { id: number; message: string; type: ToastType } & Omit<ToastOptions, "type">;

/** Значки типов — как `icons` в `F.toast`. */
export const TOAST_ICONS: Record<ToastType, string> = {
  success: "check-circle",
  info: "info",
  warning: "warning",
  error: "warning-circle",
};
/** Одновременно не больше трёх карточек: старейшая закрывается. */
const MAX_TOASTS = 3;

let items: ToastItem[] = [];
let nextId = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());

export function subscribeToasts(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
export const getToasts = () => items;

/** `F.toast`: можно вызывать из любого кода, не только из компонентов. Текст приходит уже переведённым. */
export function toast(message: string, options: ToastOptions = {}): number {
  const type = Object.hasOwn(TOAST_ICONS, options.type ?? "") ? options.type! : "success";
  const id = nextId++;
  items = [...items.slice(-(MAX_TOASTS - 1)), { ...options, id, message, type }];
  emit();
  return id;
}

export function dismissToast(id: number) {
  if (!items.some((item) => item.id === id)) return;
  items = items.filter((item) => item.id !== id);
  emit();
}

export function dismissAllToasts() {
  items = [];
  emit();
}

/** Элементы, которые уведомление не закрывает: управление пагинацией реестров и явно помеченные зоны (SYS-03). */
const KEEP_CLEAR = '.pagination :is(button, select, input, a, [role="combobox"]), [data-toast-avoid]';
const CLEARANCE = 8;

/**
 * SYS-03 (замечание владельца 06.12.2026): стопка уступает только активной пагинации — нажимаемой и видимой. Выключенная
 * стрелка («Предыдущая» на первой странице), элемент под модальным окном (`inert`) или скрытый не поднимают стопку.
 */
function activeControl(element: Element) {
  if (element.matches(':disabled, [aria-disabled="true"]') || element.closest('[inert], [aria-hidden="true"], [hidden]')) return false;
  return typeof element.checkVisibility !== "function" || element.checkVisibility({ visibilityProperty: true, opacityProperty: true });
}

/**
 * SYS-03 (A-08): на сколько поднять стопку над её местом по CSS (внизу справа), чтобы ни карточка, ни её кнопки не
 * закрывали видимую активную пагинацию у правого нижнего угла. Без пересечения подъёма нет; с пересечением — ровно до
 * верхнего края пересечённой кнопки плюс зазор. `lift` — текущий подъём (прямоугольник стопки уже сдвинут на него).
 */
export function toastLift(stack: HTMLElement, lift: number): number {
  const rect = stack.getBoundingClientRect();
  if (!rect.height) return 0;
  const base = { top: rect.top + lift, bottom: rect.bottom + lift, left: rect.left, right: rect.right };
  const boxes = [...document.querySelectorAll(KEEP_CLEAR)]
    .filter(activeControl)
    .map((element) => element.getBoundingClientRect())
    .filter((box) => box.width && box.height && box.bottom > 0 && box.top < window.innerHeight && box.right > base.left && box.left < base.right);
  // Подъём над одним элементом может упереть стопку в другой (стрелки над селектором размера): до устойчивого значения.
  let next = 0;
  for (let changed = true, round = 0; changed && round < 5; round += 1) {
    changed = false;
    for (const box of boxes) {
      if (box.bottom <= base.top - next || box.top >= base.bottom - next) continue;
      next = base.bottom - box.top + CLEARANCE;
      changed = true;
    }
  }
  // Не выше верхнего края окна.
  return Math.max(0, Math.min(next, base.top - CLEARANCE));
}
