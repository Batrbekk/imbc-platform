// «Документы» (`profileDocuments`): сетка файлов профиля и действие `companyDocumentAction` (OPR-09, OPR-13, GEN-08).
import type { Locale } from "@imbc/contracts";
import type { Me } from "@/lib/session";
import { CompanyDocumentArchive } from "./company-document-archive";
import type { ReactNode } from "react";
import { useLocale, useTranslations } from "use-intl";

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { useFormat } from "@/i18n/format";
import { withoutEditorHint } from "@/lib/reference-label";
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
  documentFile,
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

/** Строка подробностей карточки документа: подпись и значение. */
type Detail = readonly [label: string, value: string] | null;

/**
 * Карточка файла `profileDocuments`: заголовок, строка срока или формата и строка размера (две строки, как в
 * прототипе). Подробности Release 2 (выдавшая организация, даты, группа, проверка, имя файла) раскрываются по нажатию
 * на кнопку карточки, чтобы их можно было открыть и на телефоне (NFR-14, OPR-09); в покое карточка не растёт
 * (OPR-10, delta v1.4). Подсказка `title` остаётся для компьютера.
 */
function DocumentCard({ title, lines, file, details, absent = false }: { title: string; lines: ReactNode[]; file: FileRef | null; details?: Detail[]; absent?: boolean }) {
  const t = useTranslations("portal.company");
  const [first, ...rest] = lines.filter(Boolean);
  const rows = (details ?? []).filter((row): row is readonly [string, string] => row !== null);
  const hint = rows.map(([label, value]) => (label ? `${label}: ${value}` : value)).join("\n") || undefined;
  const body = (
    <>
      <span className="profile-document-icon">
        <Icon name={absent ? "file-x" : "file-pdf"} />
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
    </>
  );
  if (!rows.length)
    return (
      <article className="profile-document-item">
        {body}
        {!absent && <ProfileFile file={file} name={title} />}
      </article>
    );
  return (
    <Collapsible render={<article />} className="profile-document-item profile-document-item--details" title={hint}>
      {body}
      <CollapsibleTrigger
        className="profile-document-details-toggle"
        aria-label={t("documentDetails", { name: title })}
        title={t("documentDetails", { name: title })}
      >
        <span className="profile-document-details-label" aria-hidden="true">
          {t("documentDetailsShort")}
        </span>
        <Icon name="caret-down" />
      </CollapsibleTrigger>
      <ProfileFile file={file} name={title} />
      <CollapsibleContent render={<dl />} className="profile-document-details">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </CollapsibleContent>
    </Collapsible>
  );
}

function Item({ item }: { item: DocumentItem }) {
  const t = useTranslations("portal.company");
  const card = useTranslations("catalogCompany");
  const certificates = useTranslations("profileCertificates");
  const editor = useTranslations("profileEditor");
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
  const fileLines = (file: FileRef) => [fileFormat(file), size(file)];
  const fileName = (file: FileRef): Detail[] => [[t("documentFileName"), file.originalName ?? attachments("unnamed")]];

  switch (item.kind) {
    case "certificate": {
      const { certificate: c } = item;
      // B-27: у «Другого» типа — название, которое ввёл производитель; без него — короткая подпись справочника
      // без редакторской подсказки «(укажите название)».
      const typeLabel = refLabel(c.certificateType, locale);
      const typeName =
        c.customTypeName && (!typeLabel || withoutEditorHint(typeLabel) !== typeLabel)
          ? c.customTypeName
          : typeLabel
            ? withoutEditorHint(typeLabel)
            : c.customTypeName;
      const title = joinParts([typeName, c.number]) ?? certificates("type");
      if (c.notHeld) return <DocumentCard title={title} file={null} absent lines={[editor("certificateAbsent")]} />;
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
            c.validity !== "valid" && c.expiresOn ? joinParts([validity, `${certificates("expiresOn")}: ${portal.date(c.expiresOn)}`], " · ") : validity,
            c.file ? joinParts([fileFormat(c.file), size(c.file)], " · ") : null,
          ]}
          details={[
            c.issuingBody ? [certificates("issuer"), c.issuingBody] : null,
            c.issuedOn ? [certificates("issuedOn"), portal.date(c.issuedOn)] : null,
            c.group ? [certificates("groupLabel"), certificates(`group.${c.group}`)] : null,
            [card("verified"), yesNo(c.verified)],
            ...(c.file ? fileName(c.file) : []),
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
          lines={[d.file ? fileFormat(d.file) : null, d.file ? size(d.file) : null]}
          details={[[card("verified"), yesNo(d.verified)], ...(d.file ? fileName(d.file) : [])]}
        />
      );
    }
    case "chart":
    case "cv":
      return <DocumentCard title={item.kind === "chart" ? personnel("organisationCharts") : personnel("cvs")} file={item.file} lines={fileLines(item.file)} details={fileName(item.file)} />;
    case "photo":
      return <DocumentCard title={production("photos")} file={item.file} lines={fileLines(item.file)} details={fileName(item.file)} />;
    case "equipmentPhoto":
      return (
        <DocumentCard
          title={production("equipmentPhoto")}
          file={item.file}
          lines={[item.name, joinParts(fileLines(item.file), " · ")]}
          details={fileName(item.file)}
        />
      );
    case "survey": {
      const { survey: s } = item;
      return (
        <DocumentCard
          title={survey("report")}
          file={s.report}
          // Подписанный отчёт обследования — точная версия файла (OPR-10, GEN-13): имя и время загрузки остаются на виду.
          lines={[
            `${portal.date(s.visitStartedOn)}${s.visitEndedOn ? ` — ${portal.date(s.visitEndedOn)}` : ""}`,
            <span key="name">{s.report.originalName ?? attachments("unnamed")}</span>,
            joinParts(fileLines(s.report), " · "),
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

export function ProfileDocuments({ items, profileId, session, archiveNote, savedPreview = false }: {
  items: DocumentItem[];
  profileId: string;
  session?: Me;
  /** Почему ZIP недоступен в этой проекции (B-03). */
  archiveNote?: ReactNode;
  savedPreview?: boolean;
}) {
  const t = useTranslations("portal.company");
  const format = useFormat();
  const available = items.filter(item => fileUrl(
    savedPreview && item.kind === "document" ? item.document.file :
    savedPreview && item.kind === "certificate" && !item.certificate.notHeld ? item.certificate.file : documentFile(item)
  )).length;
  const toolbar = (
    <div className="profile-documents-toolbar">
      <span className="text-xs text-slate-500 tabular-nums">
        {available === items.length
          ? t("documentCount", { count: items.length, total: format.number(items.length) })
          : t("documentsAvailable", { count: format.number(available), total: format.number(items.length) })}
      </span>
      {(session || archiveNote) && <CompanyDocumentArchive items={items} profileId={profileId} session={session} unavailableNote={archiveNote} />}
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
          <EmptyState icon="files" title={t("documentsEmpty")} />
        </div>
      )}
    </ProfileCard>
  );
}
