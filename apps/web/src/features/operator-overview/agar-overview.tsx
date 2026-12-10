import { AGAR_PROGRAM_STATUSES, type CatalogOverview } from "@imbc/contracts";
import { Fragment } from "react";
import { Link } from "react-router";
import { useTranslations } from "use-intl";

import { useFormat } from "@/i18n/format";
import { serializeCatalog } from "@/lib/catalog-params";
import { Icon } from "@/portal/ui/icon";

import { AGAR_STATUS_ORDER, AGAR_STATUS_TONE } from "./agar-status";

type Roster = NonNullable<CatalogOverview["agar"]>;
type Status = (typeof AGAR_PROGRAM_STATUSES)[number];
// Порядок и тон статусов — общие с реестром участников AGAR/CDP (agar-status.ts).
const ORDER = AGAR_STATUS_ORDER, TONE = AGAR_STATUS_TONE;

export function AgarOverview({ data, highlightScope = false, publishedRegister = false, publishedOnly = false }: { data: Roster; highlightScope?: boolean; publishedRegister?: boolean; publishedOnly?: boolean }) {
  const t = useTranslations("portal.overview.agar");
  const format = useFormat();
  const drilldown = (status?: Status) => `/catalog${serializeCatalog({ agarYear: data.year, agarStatus: status, ...(publishedRegister ? {register:"published" as const} : {}) })}`;
  // QA-10: keep the visible shares in the same order as the chart and allocate whole percent points once.
  const total = ORDER.reduce((sum, status) => sum + data.counts[status], 0);
  const shares = ORDER.map((status) => {
    const numerator = data.counts[status] * 100;
    return { status, points: total ? Math.floor(numerator / total) : 0, remainder: total ? numerator % total : 0 };
  });
  if (total) {
    const remaining = 100 - shares.reduce((sum, share) => sum + share.points, 0);
    // Stable sort breaks exact ties by the approved status order.
    for (const share of [...shares].sort((a, b) => b.remainder - a.remainder).slice(0, remaining)) share.points++;
  }
  const percentages = new Map(shares.map(({ status, points }) => [status, format.percent(points / 100)]));
  const active = ORDER.filter((status) => data.counts[status] > 0);
  return (
    <section id="op01-agar" className="imbc-card agar-dashboard" aria-labelledby="op01-agar-title" data-i18n-ignore>
      <header>
        <h2 className="section-title" id="op01-agar-title">{t("title")}</h2>
        <p className={highlightScope && data.total > 0 ? "section-subtitle agar-national-scope" : "section-subtitle"} role={data.total === 0 ? "status" : undefined}>
          {data.total === 0 ? t("empty", { year: String(data.year) }) : t.rich("subtitle", {
            year: String(data.year),
            scope: words => highlightScope ? <strong className="font-bold text-foreground">{words}</strong> : <>{words}</>,
          })} {t("purpose")}
        </p>
      </header>
      {publishedOnly ? <p className="section-subtitle">{t("publishedDrilldown")}</p> : null}
      {/* OP-01: the guide is static. Withhold unmeasured counts and drilldowns until the roster arrives. */}
      {data.total>0 && <div className="agar-kpis">
        <Link className="agar-kpi agar-tone-all" data-agar-kpi="all" to={drilldown()}>
          <span className="agar-kpi-label">{t("total")}</span>
          <strong className="kpi-number tabular-nums">{format.number(data.total)}</strong>
        </Link>
      </div>}
      <div className="agar-details">
        <section className="agar-distribution" aria-labelledby="agar-distribution-title">
          <h3 id="agar-distribution-title">{t("distribution")}</h3>
            {data.total===0 ? <p className="section-subtitle">{t("distributionUnavailable")}</p> : <><div className="agar-stack" role="group" aria-labelledby="agar-distribution-title">
              {active.map((status) => (
                <span key={status} className={`agar-slice agar-tone-${TONE[status]}`} style={{ flex: data.counts[status] }}>
                  <Link className="agar-segment" data-agar-segment={status} to={drilldown(status)} aria-label={t(`status.${status}`)} aria-describedby={`agar-tip-${status}`} />
                  <span className="agar-segment-tooltip" id={`agar-tip-${status}`} role="tooltip">
                    {format.number(data.counts[status])} ({percentages.get(status)})
                  </span>
                </span>
              ))}
            </div>
            <div className="agar-breakdown">
              {active.map((status) => (
                <Link key={status} className={`agar-breakdown-row agar-tone-${TONE[status]}`} to={drilldown(status)}>
                  <span className="agar-dot" aria-hidden="true" /><span>{t(`status.${status}`)}</span>
                  <strong className="tabular-nums">{format.number(data.counts[status])}</strong>
                  <span className="tabular-nums">{percentages.get(status)}</span><Icon name="caret-right" />
                </Link>
              ))}
            </div>
          </>}
        </section>
        <section id="agar-status-guide">
          <h3>{t("guide")}</h3>
          <dl className="agar-guide">
            {ORDER.map((status) => <Fragment key={status}>
              <dt className={`agar-badge agar-tone-${TONE[status]}`}>{t(`status.${status}`)}</dt>
              <dd>{t(`hint.${status}`)}</dd>
            </Fragment>)}
          </dl>
        </section>
      </div>
    </section>
  );
}
