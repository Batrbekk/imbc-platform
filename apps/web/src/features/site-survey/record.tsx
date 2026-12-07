import type { SiteSurveyRecordView } from "@imbc/contracts";
import type { ReactNode } from "react";
import { useTranslations } from "use-intl";
import { Kv, ProfileCard } from "@/features/company-profile/profile-card";
import { useFormat } from "@/i18n/format";
import { Badge } from "@/portal/ui/badge";
import { SurveyReport } from "./report";

/**
 * Full Class C record supplied by the guarded record/history API, never the company projection.
 * Замечания владельца 06.12.2026: запись — карточка портала (`profileCard` + `profileKv`, как в карточке компании),
 * результат и признаки — бейджи над полями, действия записи («История», «Изменить обследование») — в шапке карточки (`actions`).
 */
export function SurveyRecord({ record, selected = false, actions }: { record: SiteSurveyRecordView; selected?: boolean; actions?: ReactNode }) {
  const t = useTranslations("siteSurvey"), common = useTranslations("common"), format = useFormat();
  const date = (value: string | null, empty: string) => (value === null ? empty : format.dateNumeric(value));
  return (
    <ProfileCard
      title={record.visitStartedOn === null ? t("unknownVisitDate") : t("visitOn", { date: format.dateNumeric(record.visitStartedOn) })}
      action={actions ? <div className="survey-record-actions">{actions}</div> : undefined}
    >
      <div className="survey-record-badges">
        <Badge label={`${t("result")}: ${common(record.result === "yes" ? "yes" : "no")}`} tone={record.result === "yes" ? "success" : "neutral"} />
        {selected && <Badge label={t("selectedCurrentReport")} tone="info" />}
        {record.needsReconciliation && <Badge label={t("needsReconciliation")} tone="warning" />}
      </div>
      <div className="survey-record-grid">
        <div>
          {/* Неизвестная дата уже названа в заголовке карточки; в строке — прочерк. */}
          <Kv label={t("visitStartedOn")}>{record.visitStartedOn === null ? null : format.dateNumeric(record.visitStartedOn)}</Kv>
          <Kv label={t("visitEndedOn")}>{date(record.visitEndedOn, t("notProvided"))}</Kv>
          <Kv label={t("expiresOn")}>{date(record.expiresOn, t("noExpiry"))}</Kv>
          {record.assessmentPercent !== undefined && (
            <Kv label={t("assessment")}>
              <span className="tabular-nums" data-survey-assessment="">
                {record.assessmentPercent === null ? t("assessmentNone") : t("assessmentValue", { value: format.decimal(String(record.assessmentPercent)) })}
              </span>
            </Kv>
          )}
        </div>
        <div>
          <Kv label={t("source")}>{t(`sources.${record.source}`)}</Kv>
          <Kv label={t("recordedBy")}>{record.recordedByName ?? t("unknownActor")}</Kv>
          <Kv label={t("recordedAt")}>{format.dateTime(record.recordedAt)}</Kv>
          <Kv label={t("updatedAt")}>{format.dateTime(record.updatedAt)}</Kv>
        </div>
      </div>
      <div className="survey-record-extra">
        <Kv label={t("comment")}>
          <span className="whitespace-pre-wrap">{record.comment ?? t("notProvided")}</span>
        </Kv>
        <div className="survey-record-report">
          <SurveyReport file={record.report} label={t("report")} />
        </div>
      </div>
    </ProfileCard>
  );
}
