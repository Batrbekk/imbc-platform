import { useEffectEvent, useLayoutEffect, useRef } from "react";

import { useFormat } from "@/i18n/format";

/** One short paint loop for the five operator KPIs. Only the decorative overlay changes. */
export function useOverviewCounters(enabled: boolean, selection: string, locale: string) {
  const grid = useRef<HTMLDivElement>(null);
  const fmt = useFormat();
  const display = useEffectEvent((value: number, percent: boolean) =>
    percent ? fmt.decimal((value / 10).toFixed(1)) + "%" : fmt.number(value));
  useLayoutEffect(() => {
    if (!enabled || !grid.current || !window.matchMedia || !window.requestAnimationFrame) return;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const targets = Array.from(grid.current.querySelectorAll<HTMLElement>("[data-count-to]"))
      .map(node => ({ node, end: Number(node.dataset.countTo), percent: node.hasAttribute("data-count-percent"), last: -1 }))
      .filter(item => item.end > 0);
    if (!targets.length) return;
    let frame = 0;
    const stop = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      for (const target of targets) {
        delete target.node.dataset.display;
        target.last = -1;
      }
    };
    const paint = (progress: number) => {
      for (const target of targets) {
        // Shares are stored as tenths of one percent, so their last digit and decimal separator are preserved.
        const value = Math.round(target.end * progress);
        if (value === target.last) continue;
        target.node.dataset.display = display(value, target.percent);
        target.last = value;
      }
    };
    const restart = () => {
      stop();
      if (document.hidden || motion.matches) return;
      paint(0);
      const start = performance.now();
      let lastPaint = start;
      const tick = (time: number) => {
        frame = 0;
        const fraction = Math.max(0, (time - start) / 360);
        if (fraction >= 1) return stop();
        if (time - lastPaint >= 32) {
          paint(1 - (1 - fraction) ** 3);
          lastPaint = time;
        }
        frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
    };
    restart();
    document.addEventListener("visibilitychange", restart);
    motion.addEventListener?.("change", restart);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", restart);
      motion.removeEventListener?.("change", restart);
    };
  }, [enabled, selection, locale]);
  return grid;
}
