export type BadgeTone = "neutral" | "success" | "info" | "warning" | "danger";

const TONES: Record<BadgeTone, string> = {
  neutral: "bg-slate-100 text-slate-700 border-slate-200",
  success: "bg-emerald-50 text-emerald-700 border-emerald-200",
  info: "bg-blue-50 text-blue-700 border-blue-200",
  warning: "bg-amber-50 text-amber-800 border-amber-200",
  danger: "bg-red-50 text-red-700 border-red-200",
};

/** `F.badge`: плашка статуса; неизвестный тон окрашивается как neutral, класс `badge--{tone}` сохраняется. */
export function Badge({ label, tone = "neutral" }: { label: string; tone?: BadgeTone | (string & {}) }) {
  const colors = (TONES as Record<string, string>)[tone] ?? TONES.neutral;
  return (
    <span
      title={label}
      className={`badge badge--${tone} inline-flex items-center px-2.5 py-0.5 rounded-full border text-[11.5px] font-medium whitespace-nowrap ${colors}`}
    >
      {label}
    </span>
  );
}
