import type { ProfileFile } from "@imbc/contracts";
import { useTranslations } from "use-intl";
import { useFormat } from "@/i18n/format";
import { buttonClass } from "@/portal/ui/button";
import { Icon } from "@/portal/ui/icon";
import { canDownloadFile, fileAvailabilityKey } from "@/features/profile/file-capabilities";

/** A pure exact-evidence presenter: the caller supplies the selected or historical pin. */
export function SurveyReport({ file, label }: { file: ProfileFile | null; label: string }) {
  const t = useTranslations("profileAttachments"),
    format = useFormat();
  const available = canDownloadFile(file),
    state = fileAvailabilityKey(file);
  // Файл отчёта — строка документа карточки компании прототипа (`profile-document-item`): значок, имя, состояние и размер.
  return (
    <section aria-label={label} className="min-w-0 survey-report">
      <h3 className="survey-report-label">{label}</h3>
      {file ? (
        <article className="profile-document-item">
          <span className="profile-document-icon">
            <Icon name="file-pdf" />
          </span>
          <div className="min-w-0 flex-1">
            <h3>{file.originalName ?? t("unnamed")}</h3>
            <p>
              <span>{t(`state.${state}`)}</span> ·{" "}
              {file.byteSize !== null ? t("size", { size: format.number(file.byteSize / 1024 / 1024) }) : t("sizeUnknown")} ·{" "}
              {format.dateTime(file.uploadedAt)}
            </p>
          </div>
          {available && (
            <a
              className={buttonClass({ small: true })}
              href={`/api/v1/files/${encodeURIComponent(file.fileId)}/content?version=${file.versionNumber}`}
            >
              <Icon name="download-simple" />
              <span>{t("download", { version: format.number(file.versionNumber!) })}</span>
            </a>
          )}
        </article>
      ) : (
        <p className="sme-empty">{t("empty")}</p>
      )}
    </section>
  );

}
