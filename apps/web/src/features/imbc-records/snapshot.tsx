import type { ImbcRecordRead } from "@imbc/contracts";
import { useTranslations } from "use-intl";
import { Kv } from "@/features/company-profile/profile-card";
import { useFormat } from "@/i18n/format";
import { NoteText } from "./migration-text";
import { ReferenceLabels } from "./references";

/** Замечания владельца 06.12.2026: поля записи — строки `profileKv`, как в карточке компании. */
export function RecordSnapshot({
  row,
  profileId,
  actorId,
  lost,
}: {
  row: ImbcRecordRead;
  profileId: string;
  actorId: string;
  lost: (error: unknown) => void;
}) {
  const t = useTranslations("imbcRecords"),
    f = useFormat();
  const pair = (key: string, value: React.ReactNode) => (
    <Kv key={key} label={t(key)}>
      <span className="whitespace-pre-wrap wrap-anywhere">{value}</span>
    </Kv>
  );
  const truth = (value: boolean | null) => t(value === null ? "unknown" : value ? "yes" : "no");
  return (
    <div className="min-w-0 records-snapshot">
      <div className="records-kv">
        {pair("source", t(`sources.${row.source}`))}
        {pair("originalAuthor", ("authorName" in row ? row.authorName : row.recordedByName) ?? t("unknownAuthor"))}
        {pair("createdAt", f.dateTime(row.createdAt))}
        {pair("updatedAt", f.dateTime(row.updatedAt))}
        {"id" in row ? (
          <>
            {pair("noteKind", t(`noteKinds.${row.kind}`))}
            {pair("noteBody", <NoteText body={row.body} migrated={row.source === "migration"} />)}
          </>
        ) : "productLineIdentityId" in row ? (
          <>
            {pair(
              "programme",
              <ReferenceLabels
                profileId={profileId}
                actorId={actorId}
                code="programme"
                ids={row.programmeId ? [row.programmeId] : []}
                lost={lost}
              />,
            )}
            {pair(
              "priority",
              <ReferenceLabels
                profileId={profileId}
                actorId={actorId}
                code="imbc_priority"
                ids={row.priorityId ? [row.priorityId] : []}
                lost={lost}
              />,
            )}
          </>
        ) : (
          <>
            {pair("receiptConfirmed", truth(row.receiptConfirmed))}
            {pair("response", row.response ? t(`responses.${row.response}`) : t("unknown"))}
            {pair("responseSummary", row.responseSummary ?? t("unknown"))}
            {pair("readyForSiteVisit", truth(row.readyForSiteVisit))}
            {pair("addedToImbcYear", row.addedToImbcYear === null ? t("unknown") : f.number(row.addedToImbcYear))}
            {pair(
              "folderUrl",
              row.folderUrl ? (
                <a
                  className="text-primary underline wrap-anywhere"
                  href={row.folderUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {row.folderUrl}
                </a>
              ) : (
                t("unknown")
              ),
            )}
            {pair(
              "acquisitionSources",
              <ReferenceLabels
                profileId={profileId}
                actorId={actorId}
                code="acquisition_source"
                ids={row.sourceEntryIds}
                lost={lost}
              />,
            )}
          </>
        )}
      </div>
      {!("id" in row) && !("productLineIdentityId" in row) && (
        <section className="min-w-0 records-eoi" aria-label={t("historicalEoiDates")}>
          <h3>{t("historicalEoiDates")}</h3>
          {!row.eoiEvents.length ? (
            <p className="sme-empty">{t("noHistoricalDates")}</p>
          ) : (
            <ul className="sme-list">
              {row.eoiEvents.map((event) => (
                <li key={event.id} className="records-eoi-row">
                  <strong className="tabular-nums">{f.dateNumeric(event.sentOn)}</strong>
                  <small>
                    {t("originalAuthor")}: {event.recordedByName ?? t("unknownAuthor")} · {t("createdAt")}:{" "}
                    {f.dateTime(event.createdAt)} · {t("updatedAt")}: {f.dateTime(event.updatedAt)} ·{" "}
                    {t("sources." + event.source)}
                  </small>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
