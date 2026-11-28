import { act } from "@testing-library/react";
import { onTestFinished } from "vitest";

import { SMALL_SCREEN_QUERY } from "@/portal/ui/use-small-screen";

/**
 * Подменяет `window.matchMedia` для `SMALL_SCREEN_QUERY` (телефон, ≤768 px, NFR-14); прочие запросы — `matches: false`.
 * `set` меняет совпадение и шлёт `change`. Исходная функция возвращается после теста.
 */
export function mockSmallScreen(matches: boolean): { set(matches: boolean): void } {
  const original = window.matchMedia;
  let current = matches;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  window.matchMedia = (query: string): MediaQueryList => {
    const own = query === SMALL_SCREEN_QUERY;
    return {
      get matches() {
        return own && current;
      },
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: (type: string, listener: EventListenerOrEventListenerObject) => {
        if (own && type === "change") listeners.add(listener as (event: MediaQueryListEvent) => void);
      },
      removeEventListener: (type: string, listener: EventListenerOrEventListenerObject) => {
        if (own && type === "change") listeners.delete(listener as (event: MediaQueryListEvent) => void);
      },
      dispatchEvent: () => false,
    } as MediaQueryList;
  };
  onTestFinished(() => {
    window.matchMedia = original;
  });
  return {
    set(next) {
      current = next;
      act(() => {
        for (const listener of [...listeners]) listener({ matches: next, media: SMALL_SCREEN_QUERY } as MediaQueryListEvent);
      });
    },
  };
}
