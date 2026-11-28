export type ToastType = "success" | "info" | "warning" | "error";

/** Параметры `F.toast`: тип, письмо-дубль, срок показа, кнопка «Открыть». */
export type ToastOptions = {
  type?: ToastType;
  /** Значок «Email» рядом с текстом (`PortalNotices.emailBadge`). */
  email?: boolean;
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
export function toast(message: string, options: ToastOptions = {}): void {
  const type = Object.hasOwn(TOAST_ICONS, options.type ?? "") ? options.type! : "success";
  items = [...items.slice(-(MAX_TOASTS - 1)), { ...options, id: nextId++, message, type }];
  emit();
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
