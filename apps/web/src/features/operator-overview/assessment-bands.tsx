import { IMBC_ASSESSMENT_BANDS, IMBC_ASSESSMENT_BOUNDARY, type ImbcAssessmentBand, type ImbcAssessmentDistribution } from "@imbc/contracts";
import type { ReactNode } from "react";
import { useLocale, useTranslations } from "use-intl";

import { useFormat } from "@/i18n/format";
import { Icon } from "@/portal/ui/icon";

/** Ordered bands: one hue from light to dark, as the bands are ordered (sequential scale). */
const SHADE: Record<ImbcAssessmentBand, string> = {
  "0-20": "#BFDBFE",
  "20-40": "#93C5FD",
  "40-60": "#60A5FA",
  "60-80": "#2563EB",
  "80-100": "#1E40AF",
};

/**
 * «Оценка IMBC» (IMBC Assessment; просьба IMBC 03.12.2026, B12): число заводов текущей выборки «Обзора» в каждом из пяти
 * диапазонов, после типов товаров и в их стиле. Сами проценты не показываются. `toggle` есть только у ролей с
 * `imbc_assessment.filter` (SME, ГД, Администратор IMBC): у остальных диапазоны — не кнопки. Правило границ — подпись
 * по IMBC_ASSESSMENT_BOUNDARY, тому же, по которому считает сервер.
 */
export function AssessmentBands({ data, total, chosen, toggle, preview, error }: {
  data: ImbcAssessmentDistribution;
  /** Заводы выборки без условия по диапазону. */
  total: number;
  chosen: ImbcAssessmentBand[];
  toggle?: (band: ImbcAssessmentBand) => void;
  preview: (band: ImbcAssessmentBand) => void;
  error: ReactNode;
}) {
  const t = useTranslations("portal.overview");
  const fmt = useFormat();
  const locale = useLocale();
  const max = Math.max(1, ...IMBC_ASSESSMENT_BANDS.map(({ key }) => data.bands[key]));
  const label = (from: number, to: number) => t("assessmentBand", { from: fmt.number(from), to: fmt.number(to) });
  return (
    <section className="imbc-card p-5" id="op01-assessment" data-overview-assessment="">
      <div className="flex flex-wrap items-start justify-between gap-2 mb-4">
        <div>
          <h2 className="font-heading text-[15.5px] font-bold text-slate-900 flex flex-wrap items-center gap-2">
            {t("assessmentTitle")}
            {locale !== "en" && (
              <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-slate-100 text-slate-500 text-[11px] font-medium" lang="en">
                {t("assessmentTag")}
              </span>
            )}
          </h2>
          {/* A-25 (OP-05, OBS-S06b): the widget names its source, which differs from «Обследованы IMBC». */}
          <p className="text-xs text-slate-500 mt-0.5 max-w-[640px]" id="op01-assessment-source">{t("assessmentHint")}</p>
          {toggle && <p className="text-xs text-slate-500 mt-0.5">{t("assessmentClickHint")}</p>}
        </div>
        <span id="op01-assessment-assessed" className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-100 text-slate-600 text-[11px] font-medium whitespace-nowrap tabular-nums">
          <Icon name="clipboard-text" className="text-[13px]" />
          {t("assessmentAssessed", { assessed: fmt.number(data.assessed), total: fmt.number(total) })}
        </span>
      </div>
      {error ?? (
        <div id="assessment-bands" className="grid sm:grid-cols-5 gap-2.5" role={toggle ? "group" : "list"} aria-label={t("assessmentTitle")}>
          {IMBC_ASSESSMENT_BANDS.map(({ key, from, to }) => {
            const count = data.bands[key];
            const active = chosen.includes(key);
            const share = data.assessed ? Math.round((1000 * count) / data.assessed) / 10 : 0;
            const aria = t("assessmentBandAria", { band: label(from, to), count, total: fmt.number(count) });
            const body = (
              <>
                <span className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-2 min-w-0">
                    {toggle && (
                      <span aria-hidden="true" className={`w-4 h-4 rounded-[4px] border flex items-center justify-center shrink-0 ${active ? "bg-primary border-primary text-white" : "bg-white border-slate-300"}`}>
                        {active && <Icon name="check" className="text-[10px]" />}
                      </span>
                    )}
                    <span className={`text-[13px] font-semibold tabular-nums ${active ? "text-primary" : "text-slate-800"}`}>{label(from, to)}</span>
                  </span>
                  <span className="kpi-number text-[20px] font-bold text-slate-900 tabular-nums leading-none">{fmt.number(count)}</span>
                </span>
                <span className="block rounded-full h-2 bg-slate-100 overflow-hidden mt-2.5" aria-hidden="true">
                  <span className="block h-full rounded-full" style={{ width: `${(count / max) * 100}%`, backgroundColor: SHADE[key] }} />
                </span>
                <span className="block text-[10.5px] text-slate-400 mt-1.5 tabular-nums">{t("percent", { value: fmt.decimal(share.toFixed(1)) })}</span>
              </>
            );
            const frame = `assessment-band block w-full text-left px-3 py-2.5 rounded-[8px] border transition-all ${active ? "bg-primary-soft border-primary-border shadow-xs" : "bg-white border-slate-200/75"}`;
            return toggle ? (
              <button key={key} type="button" data-assessment-band={key} aria-pressed={active} aria-label={aria}
                className={`${frame} cursor-pointer hover:bg-slate-50 hover:border-slate-300${chosen.length && !active ? " opacity-55 hover:opacity-100" : ""}`}
                onClick={() => toggle(key)} onPointerEnter={() => preview(key)} onFocus={() => preview(key)}>
                {body}
              </button>
            ) : (
              <div key={key} role="listitem" data-assessment-band={key} aria-label={aria} className={frame}>{body}</div>
            );
          })}
        </div>
      )}
      {!error && !data.assessed && <p className="text-xs text-slate-500 mt-3" id="op01-assessment-empty">{t("assessmentEmpty")}</p>}
      <p className="text-[11px] text-slate-500 mt-3" id="op01-assessment-rule">
        {t(IMBC_ASSESSMENT_BOUNDARY === "lower" ? "assessmentRuleLower" : "assessmentRuleUpper")}
      </p>
    </section>
  );
}
