import { useEffect, useId, useRef } from "react";
import tco from "./assets/partners/tco.png";
import kpo from "./assets/partners/kpo.png";
import ncoc from "./assets/partners/ncoc.svg";
import silleno from "./assets/partners/silleno.png";
import kmg from "./assets/partners/kmg.png";
import kko from "./assets/partners/kko.png";

const members = [[tco, "Tengizchevroil (TCO)"], [kpo, "Karachaganak Petroleum Operating (KPO)"], [ncoc, "North Caspian Operating Company (NCOC)"]] as const;
const associates = [[silleno, "Silleno"], [kmg, "KMG PetroChem"], [kko, "Kalamkas-Khazar Operating"]] as const;

type Labels = { membersLabel: string; associatesLabel: string; title: string; dragHint: string };

export function AuthPartners({ membersLabel, associatesLabel, title, dragHint }: Labels) {
  const ref = useRef<HTMLDivElement>(null);
  const hintId = useId();
  useEffect(() => {
    const track = ref.current;
    if (!track || !window.matchMedia) return;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let drag: { id: number; x: number; start: number } | null = null;
    let frame = 0, last = 0, fraction = 0, resumeAt = 0;

    // The hidden copy makes wrapping visually identical even when dragging back across the first logo.
    const moveTo = (position: number) => {
      const cycle = track.firstElementChild?.getBoundingClientRect().width ?? 0;
      if (cycle) track.scrollLeft = ((position % cycle) + cycle) % cycle;
    };
    const tick = (now: number) => {
      if (last && now >= resumeAt) {
        fraction += Math.min(now - last, 64) * 0.022;
        const step = Math.floor(fraction);
        if (step) {
          moveTo(track.scrollLeft + step);
          fraction -= step;
        }
      }
      last = now;
      frame = requestAnimationFrame(tick);
    };
    const sync = () => {
      cancelAnimationFrame(frame);
      last = 0;
      if (!document.hidden && !motion.matches && !drag && !track.matches(":focus-visible")) {
        frame = requestAnimationFrame(tick);
      }
    };
    const down = (event: PointerEvent) => {
      if (!event.isPrimary || event.button !== 0 || drag) return;
      drag = { id: event.pointerId, x: event.clientX, start: track.scrollLeft };
      track.setPointerCapture(event.pointerId);
      track.dataset.dragging = "";
      sync();
    };
    const move = (event: PointerEvent) => {
      if (drag?.id === event.pointerId) moveTo(drag.start + drag.x - event.clientX);
    };
    const end = (event: PointerEvent) => {
      if (drag?.id !== event.pointerId) return;
      drag = null;
      delete track.dataset.dragging;
      resumeAt = performance.now() + 500;
      sync();
    };
    const wheel = (event: WheelEvent) => {
      if (event.deltaX || event.shiftKey) resumeAt = performance.now() + 500;
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      const step = track.querySelector("img")?.getBoundingClientRect().width ?? 90;
      moveTo(track.scrollLeft + (event.key === "ArrowLeft" ? -step : step));
      sync();
    };

    const subscriptions = new AbortController();
    const options = { signal: subscriptions.signal };
    track.addEventListener("pointerdown", down, options);
    track.addEventListener("pointermove", move, options);
    for (const event of ["pointerup", "pointercancel", "lostpointercapture"] as const) {
      track.addEventListener(event, end, options);
    }
    track.addEventListener("wheel", wheel, { ...options, passive: true });
    track.addEventListener("keydown", key, options);
    track.addEventListener("focus", sync, options);
    track.addEventListener("blur", sync, options);
    motion.addEventListener("change", sync, options);
    document.addEventListener("visibilitychange", sync, options);
    sync();
    return () => {
      subscriptions.abort();
      cancelAnimationFrame(frame);
    };
  }, []);

  return <section className="auth-partners" aria-label={title}>
    <div className="auth-partners-heading">{title}</div>
    <span className="sr-only" id={hintId}>{dragHint}</span>
    <div className="auth-partner-track" tabIndex={0} role="group" aria-label={title} aria-describedby={hintId} ref={ref}>
      {[false, true].map(copy => <div key={String(copy)} className="auth-partner-cycle" aria-hidden={copy || undefined}>
        {([members, associates] as const).map((logos, index) => <figure key={index}>
          <figcaption>{index === 0 ? membersLabel : associatesLabel}</figcaption>
          <div className="auth-partner-logos">
            {logos.map(([src, name]) => <img key={name} src={src} alt={copy ? "" : name} draggable={false} />)}
          </div>
        </figure>)}
      </div>)}
    </div>
  </section>;
}
