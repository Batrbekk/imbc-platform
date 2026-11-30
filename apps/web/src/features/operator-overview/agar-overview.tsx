import { AGAR_PROGRAM_STATUSES, type CatalogOverview } from "@imbc/contracts";
import { Fragment } from "react";
import { Link } from "react-router";
import { useTranslations } from "use-intl";

import { useFormat } from "@/i18n/format";
import { serializeCatalog } from "@/lib/catalog-params";
import { Icon } from "@/portal/ui/icon";

type Roster = NonNullable<CatalogOverview["agar"]>;
type Status = (typeof AGAR_PROGRAM_STATUSES)[number];
// `IMBC_DATA.agarStatuses` прототипа: рекомендации, реализация, оценка, приостановлены (KPI, полоса, легенда, расшифровка).
const ORDER: readonly Status[] = ["recommendations_issued", "in_implementation", "under_assessment", "ceased"];
const TONE: Record<Status, string> = { under_assessment: "assessment", recommendations_issued: "recommended", in_implementation: "implementation", ceased: "ceased" };

export function AgarOverview({ data, publishedRegister = false, publishedOnly = false }: { data: Roster; publishedRegister?: boolean; publishedOnly?: boolean }) {
  const t = useTranslations("portal.overview.agar");
  const format = useFormat();
  const drilldown = (status?: Status) => `/catalog${serializeCatalog({ agarYear: data.year, agarStatus: status, ...(publishedRegister ? {register:"published" as const} : {}) })}`;
  const pct = (count: number) => format.percent(count / data.total);
  const active = ORDER.filter((status) => data.counts[status] > 0);
  return (
    <section id="op01-agar" className="imbc-card agar-dashboard" aria-labelledby="op01-agar-title" data-i18n-ignore>
      <header>
        <h2 className="section-title" id="op01-agar-title">{t("title")}</h2>
        <p className="section-subtitle" role={data.total === 0 ? "status" : undefined}>
          {t(data.total === 0 ? "empty" : "subtitle", { year: String(data.year) })} {t("purpose")}
        </p>
      </header>
      {publishedOnly ? <p className="section-subtitle">{t("publishedDrilldown")}</p> : null}
      {/* OP-01: the guide is static. Withhold unmeasured counts and drilldowns until the roster arrives. */}
      {data.total>0 && <div className="agar-kpis">
        {(["all", ...ORDER] as const).map((status) => {
          const count = status === "all" ? data.total : data.counts[status];
          const label = status === "all" ? t("total") : t(`status.${status}`);
          const body = <>
            <span className="agar-kpi-label">{status !== "all" && <span className="agar-dot" aria-hidden="true" />}{label}</span>
            <strong className="kpi-number tabular-nums">{format.number(count)}</strong>
            <span className="agar-kpi-caption">{pct(count)}</span>
          </>;
          const cls = `agar-kpi agar-tone-${status === "all" ? "all" : TONE[status]}`;
          return count > 0
            ? <Link key={status} className={cls} data-agar-kpi={status} to={drilldown(status === "all" ? undefined : status)}>{body}</Link>
            : <div key={status} className={cls} data-agar-kpi={status}>{body}</div>;
        })}
      </div>}
      <div className="agar-details">
        <section className="agar-distribution" aria-labelledby="agar-distribution-title">
          <h3 id="agar-distribution-title">{t("distribution")}</h3>
            {data.total===0 ? <p className="section-subtitle">{t("distributionUnavailable")}</p> : <><div className="agar-stack" role="group" aria-labelledby="agar-distribution-title">
              {active.map((status) => (
                <span key={status} className={`agar-slice agar-tone-${TONE[status]}`} style={{ flex: data.counts[status] }}>
                  <Link className="agar-segment" data-agar-segment={status} to={drilldown(status)} aria-label={t(`status.${status}`)} aria-describedby={`agar-tip-${status}`} />
                  <span className="agar-segment-tooltip" id={`agar-tip-${status}`} role="tooltip">
                    {format.number(data.counts[status])} ({pct(data.counts[status])})
                  </span>
                </span>
              ))}
            </div>
            <div className="agar-breakdown">
              {active.map((status) => (
                <Link key={status} className={`agar-breakdown-row agar-tone-${TONE[status]}`} to={drilldown(status)}>
                  <span className="agar-dot" aria-hidden="true" /><span>{t(`status.${status}`)}</span>
                  <strong className="tabular-nums">{format.number(data.counts[status])}</strong>
                  <span className="tabular-nums">{pct(data.counts[status])}</span><Icon name="caret-right" />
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
