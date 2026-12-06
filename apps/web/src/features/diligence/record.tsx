import type { DiligenceRead, ProfileFile } from "@imbc/contracts";
import { cn } from "cn";
import { DownloadIcon } from "lucide-react";
import { useTranslations } from "use-intl";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Badge as PortalBadge } from "@/portal/ui/badge";
import { EmptyState } from "@/portal/ui/empty-state";
import { Icon } from "@/portal/ui/icon";
import { Kv, ProfileCard } from "@/features/company-profile/profile-card";
import { useFormat } from "@/i18n/format";
import { canDownloadFile, fileAvailabilityKey } from "@/features/profile/file-capabilities";
import { diligenceReportUrl } from "./api";

export function DiligenceReport({ file, label }: { file: ProfileFile | null; label: string }) {
  const t = useTranslations("diligence"),
    files = useTranslations("profileAttachments"),
    format = useFormat();
  if (!file) return null;
  return (
    <section aria-label={label} className="min-w-0 space-y-2 rounded-lg border p-3">
      <p className="whitespace-pre-wrap wrap-anywhere text-sm font-medium">{file.originalName ?? label}</p>
      <Badge variant="secondary">{files(`state.${fileAvailabilityKey(file)}`)}</Badge>
      <p className="text-xs text-muted-foreground">
        {file.byteSize !== null
          ? files("size", { size: format.number(file.byteSize / 1024 / 1024) })
          : files("sizeUnknown")}{" "}
        · {format.dateTime(file.uploadedAt)}
      </p>
      {canDownloadFile(file) && (
        <a
          className={cn(buttonVariants({ variant: "outline", size: "sm" }), "h-auto max-w-full whitespace-normal")}
          href={diligenceReportUrl(file.fileId, file.versionNumber!)}
        >
          <DownloadIcon />
          {t("download", { label, version: format.number(file.versionNumber!) })}
        </a>
      )}
    </section>
  );
}
const RESULT_TONE = { green: "success", amber: "warning", red: "danger" } as const;
/**
 * Замечания владельца 06.12.2026: результат и углублённая проверка — карточки портала (`profileCard` + `profileKv`,
 * как «О компании» в карточке компании); состояние запуска Adata — плашка над ними.
 */
export function DiligenceRecord({ data }: { data: DiligenceRead }) {
  const t = useTranslations("diligence"),
    format = useFormat();
  const { record, lastRun } = data;
  const runOk = lastRun ? ["received", "waiting"].includes(lastRun.state) : true;
  return (
    <div className="min-w-0 space-y-4">
      {lastRun && (
        <div className={`dd-run${runOk ? "" : " dd-run--problem"}`} role="alert" data-run-state={lastRun.state}>
          <Icon name={lastRun.state === "waiting" ? "clock" : runOk ? "check-circle" : "warning-circle"} />
          <div className="min-w-0">
            <p className="dd-run-title">{t(`runStates.${lastRun.state}`)}</p>
            <p className="dd-run-meta tabular-nums">
              {t("requestedAt")}: {format.dateTime(lastRun.requestedAt)}
              {lastRun.completedAt && ` · ${t("completedAt")}: ${format.dateTime(lastRun.completedAt)}`}
            </p>
            {lastRun.isTestData && (
              <p className="mt-2">
                <PortalBadge label={t("testRun")} tone="warning" />
              </p>
            )}
          </div>
        </div>
      )}
      {record ? (
        <div className="dd-record-grid">
          <ProfileCard
            title={t("currentResult")}
            action={
              <span className="dd-badges">
                <PortalBadge label={t(`results.${record.result}`)} tone={RESULT_TONE[record.result]} />
                {record.sourceIsTestData && <PortalBadge label={t("testData")} tone="warning" />}
                {record.overriddenAt && <PortalBadge label={t("manualResult")} tone="info" />}
              </span>
            }
          >
            {/* IMBC-08, EXT-03: say whose result this is — Adata's or one an IMBC specialist set by hand. */}
            <div className="dd-source" data-diligence-source={record.overriddenAt ? "specialist" : record.adataResult ? "adata" : "none"}>
              <Kv label={t("resultSource")}>
                <span>
                  {record.overriddenAt
                    ? t("sourceSpecialist", {
                        name: record.overriddenByName ?? t("unknownActor"),
                        date: format.dateTime(record.overriddenAt),
                      })
                    : record.adataResult
                      ? t("sourceAdata", { date: record.checkedAt ? format.dateTime(record.checkedAt) : format.dateNumeric(record.checkedOn) })
                      : t("sourceNone")}
                </span>
              </Kv>
            </div>
            <Kv label={t("checkedAt")}>{record.checkedAt ? format.dateTime(record.checkedAt) : t("noSource")}</Kv>
            <Kv label={t("checkedOn")}>{format.dateNumeric(record.checkedOn)}</Kv>
            <Kv label={t("automaticResult")}>{record.adataResult ? t(`results.${record.adataResult}`) : t("notProvided")}</Kv>
            <Kv label={t("updatedAt")}>{format.dateTime(record.updatedAt)}</Kv>
            {record.overriddenAt && <Kv label={t("overriddenAt")}>{format.dateTime(record.overriddenAt)}</Kv>}
            <Kv label={t("comment")}>
              <span className="whitespace-pre-wrap">{record.comment ?? t("notProvided")}</span>
            </Kv>
            {record.report && (
              <Kv label={t("report")}>
                <DiligenceReport file={record.report} label={t("report")} />
              </Kv>
            )}
          </ProfileCard>
          <ProfileCard title={t("enhancedTitle")} action={<PortalBadge label={t(`enhancedStates.${record.enhanced}`)} tone={record.enhanced === "done" ? "success" : "neutral"} />}>
            <Kv label={t("enhancedComment")}>
              <span className="whitespace-pre-wrap">{record.enhancedComment ?? t("notProvided")}</span>
            </Kv>
            {record.enhancedReport && (
              <Kv label={t("enhancedReport")}>
                <DiligenceReport file={record.enhancedReport} label={t("enhancedReport")} />
              </Kv>
            )}
          </ProfileCard>
        </div>
      ) : (
        <section className="imbc-card">
          <EmptyState icon="shield-check" title={t("noRecordTitle")} subtitle={t("noRecord")} />
        </section>
      )}
    </div>
  );
}
