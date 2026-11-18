import { useTranslations } from "use-intl";
import { Badge } from "@/components/ui/badge";
import { useFormat } from "@/i18n/format";
import { SurveyReport } from "@/features/site-survey/report";
import type { VisitRow } from "./api";
export function VisitRecord({ row }: { row: VisitRow }) {
  const t = useTranslations("operatorVisits"),
    format = useFormat();
  return (
    <div className="min-w-0 space-y-3">
      <dl className="grid min-w-0 gap-3 text-sm">
        {"operatorOrganizationName" in row && (
          <div>
            <dt className="text-muted-foreground">{t("operator")}</dt>
            <dd className="wrap-anywhere">{row.operatorOrganizationName}</dd>
          </div>
        )}
        <div>
          <dt className="text-muted-foreground">{t("visitedOn")}</dt>
          <dd>{format.date(row.visitedOn)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">{t("recordedBy")}</dt>
          <dd className="wrap-anywhere">{row.recordedByName ?? t("unknownAuthor")}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">{t("recordedAt")}</dt>
          <dd>{format.dateTime(row.recordedAt)}</dd>
        </div>
        {"decision" in row && (
          <>
            <div>
              <dt className="text-muted-foreground">{t("decision")}</dt>
              <dd>
                <Badge variant="outline">{t(`states.${row.decision}`)}</Badge>
              </dd>
            </div>
            {row.decidedAt && (
              <div>
                <dt className="text-muted-foreground">{t("decidedAt")}</dt>
                <dd>
                  {format.dateTime(row.decidedAt)} · {row.decidedByName ?? t("unknownAuthor")}
                </dd>
              </div>
            )}
          </>
        )}
      </dl>
      <SurveyReport file={row.file} label={t("file")} />
    </div>
  );
}
