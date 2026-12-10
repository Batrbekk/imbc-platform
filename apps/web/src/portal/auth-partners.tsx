import { useEffect, useRef, useState } from "react";
import tco from "./assets/partners/tco.png";
import kpo from "./assets/partners/kpo.png";
import ncoc from "./assets/partners/ncoc.svg";
import silleno from "./assets/partners/silleno.png";
import kmg from "./assets/partners/kmg.png";
import kko from "./assets/partners/kko.png";

const members = [[tco, "Tengizchevroil (TCO)"], [kpo, "Karachaganak Petroleum Operating (KPO)"], [ncoc, "North Caspian Operating Company (NCOC)"]] as const;
const associates = [[silleno, "Silleno"], [kmg, "KMG PetroChem"], [kko, "Kalamkas-Khazar Operating"]] as const;

type Labels = { membersLabel: string; associatesLabel: string; pauseLabel: string; playLabel: string; title: string; previousLabel: string; nextLabel: string };

// One native viewport for both membership groups. The second cycle is decorative and completes the seamless loop.
export function AuthPartners({ membersLabel, associatesLabel, pauseLabel, playLabel, title, previousLabel, nextLabel }: Labels) {
  const ref = useRef<HTMLDivElement>(null);
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    const track = ref.current;
    if (!track || paused || !window.matchMedia) return;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0, last = 0, fraction = 0;
    function tick(now: number) {
      if (!track) return;
      const elapsed = last ? Math.min(now - last, 64) : 0;
      last = now;
      const cycle = track.firstElementChild?.getBoundingClientRect().width ?? 0;
      if (cycle) {
        fraction += elapsed * 0.022;
        const step = Math.floor(fraction);
        if (step) {
          track.scrollLeft = (track.scrollLeft + step) % cycle;
          fraction -= step;
        }
      }
      frame = requestAnimationFrame(tick);
    }
    function sync() {
      cancelAnimationFrame(frame);
      last = 0;
      if (!document.hidden && !motion.matches && !track?.matches(":hover, :focus-within, :active")) frame = requestAnimationFrame(tick);
    }
    const events = ["mouseenter", "mouseleave", "focusin", "focusout", "pointerdown", "pointerup"] as const;
    for (const event of events) track.addEventListener(event, sync);
    motion.addEventListener("change", sync);
    document.addEventListener("visibilitychange", sync);
    sync();
    return () => {
      cancelAnimationFrame(frame);
      for (const event of events) track.removeEventListener(event, sync);
      motion.removeEventListener("change", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [paused]);

  function step(direction: -1 | 1) {
    const track = ref.current;
    if (!track) return;
    setPaused(true);
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const cycle = track.firstElementChild?.getBoundingClientRect().width ?? 0;
    if (!reduced && direction < 0 && track.scrollLeft < 1) track.scrollLeft = cycle;
    if (!reduced && direction > 0 && track.scrollLeft >= cycle) track.scrollLeft -= cycle;
    const logo = track.querySelector("img")?.getBoundingClientRect().width ?? 100;
    track.scrollBy({ left: direction * logo, behavior: reduced ? "instant" : "smooth" });
  }

  return <section className="auth-partners" aria-label={title}>
    <div className="auth-partners-heading">
      <span>{title}</span>
      <div className="auth-partner-controls">
        <button type="button" aria-label={previousLabel} title={previousLabel} onClick={() => step(-1)}>
          <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m12 5-5 5 5 5" /></svg>
        </button>
        <button type="button" className="auth-partner-motion" aria-label={paused ? playLabel : pauseLabel}
          title={paused ? playLabel : pauseLabel} onClick={() => setPaused(!paused)}>
          <svg viewBox="0 0 20 20" aria-hidden="true"><path fill="currentColor" stroke="none" d={paused ? "M6 4v12l9-6z" : "M5.5 4h3v12h-3zm6 0h3v12h-3z"} /></svg>
        </button>
        <button type="button" aria-label={nextLabel} title={nextLabel} onClick={() => step(1)}>
          <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m8 5 5 5-5 5" /></svg>
        </button>
      </div>
    </div>
    <div className="auth-partner-track" tabIndex={0} role="group" aria-label={title} ref={ref}>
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
