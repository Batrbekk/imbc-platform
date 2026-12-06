import type { SiteSurveyRecordView, SurveySiteOption } from "@imbc/contracts";
import type { ReactNode } from "react";
import { useTranslations } from "use-intl";
import { useFormat } from "@/i18n/format";
import { Property } from "@/portal/ui/property";
import { SurveyReport } from "@/features/site-survey/report";

/**
 * js/sme-field-review.js `recordDetails`: дата визита, результат, площадка, срок действия, комментарий, подписанный
 * отчёт — свойствами `field-review-properties`. «Оценка IMBC, %» (B12 от 03.12.2026) — когда указана.
 */
export function InspectionDetails({
  record,
  site,
  assessment = record.assessmentPercent,
  children,
}: {
  record: SiteSurveyRecordView;
  site: Pick<SurveySiteOption, "address" | "city"> | null | undefined;
  assessment?: number | null;
  /** Например, бейдж «Режим просмотра» — в конце списка свойств, как в прототипе. */
  children?: ReactNode;
}) {
  const t = useTranslations("smeField"),
    f = useFormat();
  return (
    <div className="field-review-properties">
      <Property label={t("visit")}>{record.visitStartedOn ? f.dateNumeric(record.visitStartedOn) : null}</Property>
      <Property label={t("outcome")}>{t(record.result === "yes" ? "positive" : "negative")}</Property>
      <Property label={t("site")}>
        {site ? [site.address, site.city].filter(Boolean).join(", ") || t("unknown") : t("unknown")}
      </Property>
      <Property label={t("validity")}>{record.expiresOn ? f.dateNumeric(record.expiresOn) : t("indefinite")}</Property>
      {record.comment && <Property label={t("comment")}>{record.comment}</Property>}
      {assessment != null && (
        <Property label={t("assessment")}>
          <span className="tabular-nums" data-survey-assessment="">
            {t("assessmentValue", { value: f.decimal(String(assessment)) })}
          </span>
        </Property>
      )}
      {record.report && <SurveyReport file={record.report} label={t("report")} />}
      {children}
    </div>
  );
}
