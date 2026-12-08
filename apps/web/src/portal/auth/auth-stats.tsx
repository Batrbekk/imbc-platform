import { useEffect, useRef, useState } from "react";

// Fixed public figures, excluding QA records; sources and snapshot date are in docs/handoff/2026-12-08-auth-figures.md.
// The identity theme has its own build context. Its copy of this component is checked by auth-frame-parity.test.ts.
const metrics = [["companies", 816], ["operators", 3], ["projects", 57]] as const;
type Labels = Record<(typeof metrics)[number][0], string>;
const reducedMotion = "(prefers-reduced-motion: reduce)";

function reel(digit: string, index: number) {
  // A short extra turn keeps a trailing 0 or 1 from crawling for the entire animation.
  const steps = Number(digit) + (index > 0 && Number(digit) < 2 ? 10 : 0);
  return Array.from({ length: steps + 1 }, (_, step) => <span key={step}>{step % 10}</span>);
}

export function AuthStats({ labels }: { labels: Labels }) {
  const list = useRef<HTMLDListElement>(null);
  const [rolling, setRolling] = useState(() => typeof window !== "undefined" &&
    typeof window.IntersectionObserver === "function" && typeof Element.prototype.animate === "function" &&
    typeof window.matchMedia === "function" && !window.matchMedia(reducedMotion).matches);

  useEffect(() => {
    const element = list.current;
    if (!rolling || !element) return;
    const motion = window.matchMedia(reducedMotion);
    const animations: Animation[] = [];
    let disposed = false;
    const finish = () => { if (!disposed) setRolling(false); };
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some(entry => entry.isIntersecting) || disposed) return;
      observer.disconnect();
      if (motion.matches) return finish();
      element.querySelectorAll(".auth-stat-reels").forEach((number, metricIndex) => {
        number.querySelectorAll(".auth-stat-track").forEach((track, digitIndex) => {
          // The strip is one em per glyph. Its last glyph lands exactly in the original text box.
          animations.push(track.animate(
            [{ transform: "translateY(0)" }, { transform: "translateY(calc(1em - 100%))" }],
            {
              duration: (metricIndex === 0 ? 1450 : 1100) + digitIndex * 100,
              delay: metricIndex * 120 + digitIndex * 65,
              easing: "cubic-bezier(0.35, 0, 0.16, 1)",
              fill: "both",
            },
          ));
        });
      });
      // On completion render only the real number. Cleanup cancels any animations still in flight.
      void Promise.all(animations.map(animation => animation.finished)).then(finish, () => {});
    });
    const onMotionChange = () => { if (motion.matches) finish(); };
    motion.addEventListener("change", onMotionChange);
    observer.observe(element);
    return () => {
      disposed = true;
      observer.disconnect();
      motion.removeEventListener("change", onMotionChange);
      animations.forEach(animation => animation.cancel());
    };
  }, [rolling]);

  return (
    <dl ref={list} className="auth-panel-stats">
      {metrics.map(([key, value]) => (
        <div key={key}>
          <dt>{labels[key]}</dt>
          <dd>
            <span className="auth-stat-final">{value}</span>
            {rolling && (
              <span aria-hidden="true" className="auth-stat-reels">
                {String(value).split("").map((digit, index) => (
                  <span key={index} className="auth-stat-window">
                    <span className="auth-stat-track">{reel(digit, index)}</span>
                  </span>
                ))}
              </span>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}
