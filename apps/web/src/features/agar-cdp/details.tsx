import type { AgarCdpRecordView } from "@imbc/contracts";
import { Badge } from "@/components/ui/badge";
import { useTranslations } from "use-intl";
import { useFormat } from "@/i18n/format";
import { Report, type Authority } from "./report";
export function RecordDetails({ row, authority }: { row: AgarCdpRecordView; authority?: Authority }) {
  const t = useTranslations("agarCdp"),
    format = useFormat();
  return (
    <div className="min-w-0 space-y-3">
      <div className="flex flex-wrap gap-2">
        <Badge variant="outline">{t(`kind.${row.kind}`)}</Badge>
        <Badge>{t(`statuses.${row.status}`)}</Badge>
      </div>
      <dl className="grid gap-2 text-sm sm:grid-cols-2">
        <dt className="text-muted-foreground">{t("progress")}</dt>
        <dd>{row.executionPercent === null ? t("notProvided") : `${format.decimal(row.executionPercent)} %`}</dd>
        <dt className="text-muted-foreground">{t("author")}</dt>
        <dd className="break-words">{row.recordedByName ?? (row.recordedBy ? t("authorAccount", { account: row.recordedBy }) : t("unknownAuthor"))}</dd>
        <dt className="text-muted-foreground">{t("createdAt")}</dt>
        <dd>{format.dateTime(row.createdAt)}</dd>
        <dt className="text-muted-foreground">{t("updatedAt")}</dt>
        <dd>{format.dateTime(row.updatedAt)}</dd>
        <dt className="text-muted-foreground">{t("origin")}</dt>
        <dd>{t(`source.${row.source}`)}</dd>
        <dt className="text-muted-foreground">{t("manufacturerRequest")}</dt>
        <dd>{t(row.requestedByManufacturer ? "yes" : "no")}</dd>
      </dl>
      {row.needsReconciliation && <p className="text-sm text-muted-foreground">{t("needsReconciliation")}</p>}
      <div>
        <p className="text-sm font-medium">{t("comment")}</p>
        <p className="whitespace-pre-wrap break-words text-sm">{row.comment ?? t("notProvided")}</p>
      </div>
      <Report file={row.report} authority={authority} />
    </div>
  );
}
