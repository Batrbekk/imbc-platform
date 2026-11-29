// «Документы» (`profileDocuments`): сетка файлов профиля и действие `companyDocumentAction` (OPR-09, OPR-13, GEN-08).
import type { Locale } from "@imbc/contracts";
import type { ReactNode } from "react";
import { useLocale, useTranslations } from "use-intl";

import { useFormat } from "@/i18n/format";
import { buttonClass } from "@/portal/ui/button";
import { EmptyState } from "@/portal/ui/empty-state";
import { Icon } from "@/portal/ui/icon";
import { usePortalFormat } from "@/portal/ui/use-portal-format";

import { ProfileCard } from "./profile-card";
import { ClarifySection } from "./profile-header";
import { useFileSize } from "./use-file-size";
import {
  type DocumentItem,
  type FileRef,
  fileFormat,
  fileUrl,
  joinParts,
  refLabel,
} from "./profile-data";

/**
 * `companyDocumentAction`: ссылка «Скачать» — только для файла, который ответ отмечает скачиваемым и доступным
 * (обычная `<a href>`, не кнопка: ссылка на `/api/*`); иначе метка «Файл недоступен». Права решает сервер (GEN-08).
 */
export function ProfileFile({ file, name }: { file: FileRef | null; name: string }) {
  const t = useTranslations("portal.company");
  const attachments = useTranslations("profileAttachments");
  const format = useFormat();
  const url = fileUrl(file);
  if (!file || !url)
    return (
      <span className="profile-file-unavailable" title={t("fileUnavailableHint")}>
        <Icon name="file-x" />
        <span>{t("fileUnavailable")}</span>
      </span>
    );
  return (
    <a
      className={buttonClass({ small: true })}
      href={url}
      data-fa="profile-document-download"
      data-fv={file.fileId}
      aria-label={`${attachments("download", { version: format.number(file.versionNumber!) })}: ${name}`}
      title={attachments("download", { version: format.number(file.versionNumber!) })}
    >
      <Icon name="download-simple" />
      <span>{t("download")}</span>
    </a>
  );
}

/** Карточка файла: заголовок, подпись (первая строка — в `p`, остальные — `span.block`) и действие. */
function DocumentCard({ title, lines, file }: { title: string; lines: ReactNode[]; file: FileRef | null }) {
  const [first, ...rest] = lines.filter(Boolean);
  return (
    <article className="profile-document-item">
      <span className="profile-document-icon">
        <Icon name="file-pdf" />
      </span>
      <div className="min-w-0 flex-1">
        <h3>{title}</h3>
        <p>
          {first}
          {rest.map((line, index) => (
            <span key={index} className="block">
              {line}
            </span>
          ))}
        </p>
      </div>
      <ProfileFile file={file} name={title} />
    </article>
  );
}

function Item({ item }: { item: DocumentItem }) {
  const t = useTranslations("portal.company");
  const card = useTranslations("catalogCompany");
  const certificates = useTranslations("profileCertificates");
  const personnel = useTranslations("profilePersonnel");
  const production = useTranslations("profileProduction");
  const attachments = useTranslations("profileAttachments");
  const survey = useTranslations("siteSurvey");
  const common = useTranslations("common");
  const locale = useLocale() as Locale;
  const format = useFormat();
  const portal = usePortalFormat();
  const size = useFileSize();
  const yesNo = (value: boolean) => (value ? common("yes") : common("no"));
  const fileLines = (file: FileRef) => [<span key="name">{file.originalName ?? attachments("unnamed")}</span>, size(file)];

  switch (item.kind) {
    case "certificate": {
      const { certificate: c } = item;
      const title = joinParts([refLabel(c.certificateType, locale) ?? c.customTypeName, c.number]) ?? certificates("type");
      const validity =
        c.validity === "valid"
          ? c.expiresOn
            ? t("validUntil", { date: portal.date(c.expiresOn) })
            : joinParts([card("certificateValidity.valid"), t("validityNone")])
          : card(`certificateValidity.${c.validity}`);
      return (
        <DocumentCard
          title={title}
          file={c.file}
          lines={[
            validity,
            joinParts([c.issuingBody ? `${certificates("issuer")}: ${c.issuingBody}` : null, c.issuedOn ? `${certificates("issuedOn")}: ${portal.date(c.issuedOn)}` : null], " · "),
            c.validity !== "valid" && c.expiresOn ? `${certificates("expiresOn")}: ${portal.date(c.expiresOn)}` : null,
            c.group ? `${certificates("groupLabel")}: ${certificates(`group.${c.group}`)}` : null,
            `${card("verified")}: ${yesNo(c.verified)}`,
            ...(c.file ? [<span key="name">{c.file.originalName ?? attachments("unnamed")}</span>, joinParts([fileFormat(c.file), size(c.file)])] : []),
          ]}
        />
      );
    }
    case "document": {
      const { document: d } = item;
      const title = (d.documentType ? refLabel(d.documentType, locale) : null) ?? d.customName ?? "—";
      return (
        <DocumentCard
          title={title}
          file={d.file}
          lines={[
            ...(d.file ? [<span key="name">{d.file.originalName ?? attachments("unnamed")}</span>, fileFormat(d.file)] : []),
            `${card("verified")}: ${yesNo(d.verified)}`,
            d.file ? size(d.file) : null,
          ]}
        />
      );
    }
    case "chart":
    case "cv":
      return <DocumentCard title={item.kind === "chart" ? personnel("organisationCharts") : personnel("cvs")} file={item.file} lines={fileLines(item.file)} />;
    case "photo":
      return <DocumentCard title={production("photos")} file={item.file} lines={fileLines(item.file)} />;
    case "equipmentPhoto":
      return (
        <DocumentCard
          title={production("equipmentPhoto")}
          file={item.file}
          lines={[item.name, ...fileLines(item.file)]}
        />
      );
    case "survey": {
      const { survey: s } = item;
      return (
        <DocumentCard
          title={survey("report")}
          file={s.report}
          lines={[
            `${portal.date(s.visitStartedOn)}${s.visitEndedOn ? ` — ${portal.date(s.visitEndedOn)}` : ""}`,
            ...fileLines(s.report),
            s.report.uploadedAt ? format.dateTime(s.report.uploadedAt) : null,
          ]}
        />
      );
    }
    case "legacy":
      return (
        <DocumentCard
          title={item.type}
          file={null}
          lines={[item.validUntil ? t("validUntil", { date: portal.date(item.validUntil) }) : t("validityNone")]}
        />
      );
  }
}

/** Файл позиции, который ответ отмечает доступным для скачивания (`downloadFilesFor` прототипа). */
function downloadable(item: DocumentItem) {
  const file =
    item.kind === "certificate" ? item.certificate.file
    : item.kind === "document" ? item.document.file
    : item.kind === "survey" ? item.survey.report
    : item.kind === "legacy" ? null
    : item.file;
  return !!fileUrl(file);
}

export function ProfileDocuments({ items, profileId }: { items: DocumentItem[]; profileId: string }) {
  const t = useTranslations("portal.company");
  const format = useFormat();
  const available = items.filter(downloadable).length;
  // «Скачать все (ZIP)» прототипа не перенесена: архива документов профиля в API нет (вопрос OPR-09/12).
  const toolbar = (
    <div className="profile-documents-toolbar">
      <span className="text-xs text-slate-500 tabular-nums">
        {available === items.length
          ? t("documentCount", { count: items.length, total: format.number(items.length) })
          : t("documentsAvailable", { count: format.number(available), total: format.number(items.length) })}
      </span>
      <ClarifySection profileId={profileId} section="documents" />
    </div>
  );
  return (
    <ProfileCard title={t("card.documents")} action={toolbar}>
      {items.length ? (
        <div className="profile-documents-grid">
          {items.map((item) => (
            <Item key={item.key} item={item} />
          ))}
        </div>
      ) : (
        <div className="profile-documents-empty">
          <EmptyState title={t("documentsEmpty")} />
        </div>
      )}
    </ProfileCard>
  );
}
