import { useEffect, useRef, useState } from "react";

// Fixed public figures, excluding QA records; sources and snapshot date are in docs/handoff/2026-12-08-auth-figures.md.
// The identity theme has its own build context. Its copy of this component is checked by auth-frame-parity.test.ts.
const metrics = [["companies", 816], ["operators", 3], ["projects", 57]] as const;
type Labels = Record<(typeof metrics)[number][0], string>;

export function AuthStats({ labels }: { labels: Labels }) {
  const list = useRef<HTMLDListElement>(null);
  const [progress, setProgress] = useState(() =>
    typeof window !== "undefined" && window.IntersectionObserver && window.matchMedia &&
    !window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 1,
  );

  useEffect(() => {
    const element = list.current;
    if (!element || !window.matchMedia || !window.IntersectionObserver) return;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (motion.matches) return;

    let frame = 0;
    let start: number | undefined;
    const finish = () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      setProgress(1);
    };
    const tick = (now: number) => {
      start ??= now;
      const fraction = Math.min(1, (now - start) / 950);
      setProgress(1 - (1 - fraction) ** 3);
      if (fraction < 1) frame = requestAnimationFrame(tick);
    };
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      if (motion.matches) return finish();
      frame = requestAnimationFrame(tick);
    });
    const onMotionChange = () => { if (motion.matches) finish(); };
    observer.observe(element);
    motion.addEventListener("change", onMotionChange);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      motion.removeEventListener("change", onMotionChange);
    };
  }, []);

  return (
    <dl ref={list} className="auth-panel-stats">
      {metrics.map(([key, value]) => (
        <div key={key}>
          <dt>{labels[key]}</dt>
          <dd>
            <span className="auth-stat-accessible">{value}</span>
            <span aria-hidden="true">{Math.floor(value * progress)}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}
