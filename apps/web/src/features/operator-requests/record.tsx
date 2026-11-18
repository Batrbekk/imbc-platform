import { useTranslations } from "use-intl";
import { useFormat } from "@/i18n/format";
import { Badge } from "@/components/ui/badge";
import type { RequestRow } from "./api";
export function RequestRecord({ row }: { row: RequestRow }) {
  const t = useTranslations("operatorRequests"),
    f = useFormat();
  return (
    <div className="min-w-0 space-y-3 wrap-anywhere">
      <Badge variant="outline">{t(row.status)}</Badge>
      {"operatorOrganizationName" in row && (
        <p>
          {row.operatorOrganizationName}
          {row.senderName ? " — " + row.senderName : ""}
        </p>
      )}
      {"organizationName" in row && <h2 className="font-semibold">{row.organizationName}</h2>}
      {"subject" in row ? (
        <>
          <h2 className="font-semibold">{row.subject}</h2>
          <p className="whitespace-pre-wrap">{row.message}</p>
          {row.profile && <p>{row.profile.organizationName}</p>}
        </>
      ) : (
        <>
          {row.sectionKind && (
            <p>
              {t("section")}: {t("sections." + row.sectionKind)}
            </p>
          )}
          {row.freeText && <p className="whitespace-pre-wrap">{row.freeText}</p>}
        </>
      )}
      <p className="text-sm text-muted-foreground">{t("sentAt", { at: f.dateTime(row.createdAt) })}</p>
      {row.reply !== null && (
        <div className="rounded-md bg-muted p-3">
          <h3 className="font-medium">{t("reply")}</h3>
          <p className="whitespace-pre-wrap">{row.reply}</p>
          <p className="text-sm">{f.dateTime(row.repliedAt)}</p>
        </div>
      )}
    </div>
  );
}
