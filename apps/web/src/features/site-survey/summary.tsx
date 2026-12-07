import type { SiteSurveySummary } from "@imbc/contracts";
import { useTranslations } from "use-intl";
import { Kv, ProfileCard } from "@/features/company-profile/profile-card";
import { useFormat } from "@/i18n/format";
import { Badge } from "@/portal/ui/badge";

/**
 * The server selects across all records; a paged browser list cannot derive the current mark.
 * Замечания владельца 06.12.2026: карточка статуса — признак обследования и Tier бейджами, дата действующего визита строкой.
 */
export function SurveySummary({ summary, tier }: { summary: SiteSurveySummary; tier: 1 | 2 | 3 | null }) {
  const t = useTranslations("siteSurvey"),
    catalog = useTranslations("catalog"),
    format = useFormat();
  return (
    <ProfileCard
      title={t("statusTitle")}
      sectionKind="survey-status"
      action={
        <span className="survey-record-badges">
          <Badge label={t(summary.siteSurveyed ? "surveyed" : "notSurveyed")} tone={summary.siteSurveyed ? "success" : "neutral"} />
          {tier !== null && <Badge label={catalog(`tierValue.tier_${tier}`)} tone="info" />}
        </span>
      }
    >
      <Kv label={t("currentVisit")}>{summary.siteSurveyed ? format.dateNumeric(summary.siteSurveyedOn) : null}</Kv>
      <p className="survey-status-hint">{t("summaryHint")}</p>
    </ProfileCard>
  );
}
