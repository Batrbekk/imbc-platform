import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useRef } from "react";

export const REQUEST_REFRESH_MS = 15_000;
export const WORKFLOW_REFRESH_MS = 30_000;

/** A single outstanding read; a hidden/offline tab has no running timer. */
export function useLiveRefresh(enabled: boolean, intervalMs: number, refresh: () => void | Promise<unknown>) {
  const latest = useEffectEvent(refresh);
  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout> | undefined,
      active = true,
      busy = false,
      failures = 0,
      lastStarted = -Infinity;
    const available = () => active && document.visibilityState === "visible" && navigator.onLine !== false;
    const clear = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    };
    const schedule = () => {
      clear();
      if (available() && !busy) timer = setTimeout(tick, intervalMs * 2 ** Math.min(failures, 3));
    };
    async function tick() {
      clear();
      if (!available() || busy) return;
      busy = true;
      lastStarted = Date.now();
      try {
        await latest();
        failures = 0;
      } catch {
        failures++;
      } finally {
        // Query owns the error; do not hammer an unavailable service.
        busy = false;
        schedule();
      }
    }
    const resume = () => {
      clear();
      if (available() && Date.now() - lastStarted >= 750) void tick();
      else schedule(); // focus, online and visibility often arrive together.
    };
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("focus", resume);
    window.addEventListener("online", resume);
    window.addEventListener("offline", clear);
    schedule();
    return () => {
      active = false;
      clear();
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("focus", resume);
      window.removeEventListener("online", resume);
      window.removeEventListener("offline", clear);
    };
  }, [enabled, intervalMs]);
}

/** Only a scheduled/refocus read omits the BFF inactivity touch; user actions retain their normal behaviour. */
export function useRefreshOrigin() {
  const passive = useRef(false);
  const run = async (read: () => Promise<unknown>) => {
    if (passive.current) return;
    passive.current = true;
    try {
      await read();
    } finally {
      passive.current = false;
    }
  };
  return { passive, run };
}

/** Discard this older read only. Keep the previous result available for the next tick. */
export function discardIfCurrent(client: QueryClient, queryKey: QueryKey, signal: AbortSignal) {
  const cache = client.getQueryCache();
  const read = cache.find({ queryKey, exact: true });
  return () => {
    if (!read || signal.aborted || cache.find({ queryKey, exact: true }) !== read) return;
    void read.cancel({ silent: true, revert: false });
    // During structural sharing the fetch promise may already have settled.
    if (read.state.fetchStatus !== "idle") read.setState({ fetchStatus: "idle" });
  };
}
