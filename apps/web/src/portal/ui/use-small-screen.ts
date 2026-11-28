import { useSyncExternalStore } from "react";

/** `smallScreen` прототипа (js/mobile.js): телефон — до 768 px включительно (не `useIsMobile`, у него 767 px). NFR-14. */
export const SMALL_SCREEN_QUERY = "(max-width: 768px)";

function subscribe(onChange: () => void) {
  const query = window.matchMedia(SMALL_SCREEN_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/** Узкий экран по `matchMedia`; на сервере и до подписки — `false`. */
export function useSmallScreen(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(SMALL_SCREEN_QUERY).matches,
    () => false,
  );
}
