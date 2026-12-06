import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { useTranslations } from "use-intl";
import { Button, buttonClass } from "@/portal/ui/button";
import { Icon } from "@/portal/ui/icon";
import { Panel } from "@/portal/ui/panel";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { useFormat } from "@/i18n/format";
import { SurveyPaging } from "@/features/site-survey/paging";
import { SurveyReport } from "@/features/site-survey/report";
import { Property } from "@/portal/ui/property";
import { WORKFLOW_REFRESH_MS } from "@/lib/live-refresh";
import type { Me } from "@/lib/session";
import { useSmeClient } from "./client";

export function InspectionHistory({ me, profileId, active }: { me: Me; profileId: string; active: boolean }) {
  const t = useTranslations("smeField"),
    common = useTranslations("common"),
    f = useFormat(),
    small = useSmallScreen(),
    c = useSmeClient(me);
  const [offset, page] = useState(0),
    [selected, inspect] = useState<string | null>(null);
  const limit = 10;
  const rows = useQuery({
    queryKey: [...c.key, "field-history", profileId, offset],
    queryFn: async ({ signal }) => {
      const v = await c.inspectionHistory(profileId, offset, limit, signal);
      if (v.profileId !== profileId || v.offset !== offset || v.limit !== limit)
        throw Error("Wrong inspection history");
      return v;
    },
    enabled: active,
    retry: false,
    gcTime: 0,
    refetchInterval: WORKFLOW_REFRESH_MS,
  });
  const listing = rows.isError ? undefined : rows.data;
  const row = listing?.items.find((r) => r.id === selected);
  const record = useQuery({
    queryKey: [...c.key, "inspection-record", profileId, selected],
    queryFn: async ({ signal }) => {
      const v = await c.inspectionRecord(profileId, selected!, signal);
      if (v.profileId !== profileId || v.id !== selected) throw Error("Wrong inspection");
      return v;
    },
    enabled: active && !!row,
    retry: false,
    gcTime: 0,
    refetchInterval: WORKFLOW_REFRESH_MS,
  });
  return (
    <section className="imbc-card sme-block" data-module="inspection-history">
      <header>
        <h2 className="section-title">{t("inspectionHistory")}</h2>
        {!small && (
          <Link className={buttonClass({ small: true })} to={"/imbc/profiles/" + profileId + "/inspections/new"}>
            <Icon name="plus" />
            {t("recordAction")}
          </Link>
        )}
      </header>
      {rows.isError ? (
        <p role="alert" className="sme-empty">{t("historyError")}</p>
      ) : !listing ? (
        <p role="status" className="sme-empty">{common("loading")}</p>
      ) : (
        <>
          {listing.items.length ? (
            <ul className="sme-list">
              {listing.items.map((v) => (
                <li key={v.id}>
                  <div className="sme-cell">
                    <strong>
                      {t(
                        v.origin === "planned"
                          ? "plannedOrigin"
                          : v.origin === "requested"
                            ? "requestOrigin"
                            : "unspecifiedOrigin",
                      )}
                    </strong>
                    <small>
                      {[
                        v.visitStartedOn ? f.dateNumeric(v.visitStartedOn) : t("unknown"),
                        v.site
                          ? [v.site.address, v.site.city].filter(Boolean).join(", ") || t("unknown")
                          : t("unknown"),
                      ].join(" · ")}
                    </small>
                  </div>
                  <Button label={t("details")} icon="eye" small onClick={() => inspect(v.id)} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="sme-empty">{t("historyEmpty")}</p>
          )}
          {(listing.total > limit || offset > 0) && (
            <SurveyPaging
              offset={offset}
              limit={limit}
              total={listing.total}
              disabled={rows.isFetching}
              change={(n) => {
                inspect(null);
                page(n);
              }}
            />
          )}
        </>
      )}
      {/* js/sme-field-review.js `showRecord`: окно «Обследование площадки» (`field-review-detail`) с «Закрыть». */}
      <Panel
        open={active && !!row}
        title={t("inspection")}
        icon="clipboard-text"
        kind="field-review-detail"
        onClose={() => inspect(null)}
      >
        {record.isError ? (
          <p role="alert">{t("historyError")}</p>
        ) : record.data ? (
          // `recordDetails`: дата визита, результат, площадка, срок действия, комментарий, отчёт; «Оценка IMBC, %» — B12.
          <div className="field-review-properties">
            <Property label={t("visit")}>
              {record.data.visitStartedOn ? f.dateNumeric(record.data.visitStartedOn) : null}
            </Property>
            <Property label={t("outcome")}>{t(record.data.result === "yes" ? "positive" : "negative")}</Property>
            <Property label={t("site")}>
              {row?.site ? [row.site.address, row.site.city].filter(Boolean).join(", ") || t("unknown") : t("unknown")}
            </Property>
            <Property label={t("validity")}>
              {record.data.expiresOn ? f.dateNumeric(record.data.expiresOn) : t("indefinite")}
            </Property>
            {record.data.comment && <Property label={t("comment")}>{record.data.comment}</Property>}
            {record.data.assessmentPercent != null && (
              <Property label={t("assessment")}>
                <span className="tabular-nums" data-survey-assessment="">
                  {t("assessmentValue", { value: f.decimal(String(record.data.assessmentPercent)) })}
                </span>
              </Property>
            )}
            {record.data.report && <SurveyReport file={record.data.report} label={t("report")} />}
          </div>
        ) : (
          <p role="status">{common("loading")}</p>
        )}
      </Panel>
    </section>
  );
}
