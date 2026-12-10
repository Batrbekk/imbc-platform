/**
 * Строка файла профиля — разметка прототипа `.mfr-file` (PP:473 `fileList`, PP:469 `fileActions`):
 * значок, название, примечания (имя файла, размер, дата), плашка и действия «Просмотреть», «Заменить», «Удалить».
 * Замечание владельца 06.12.2026: строка файла — имя, размер, дата, действия; одна строка на файл, без вложенных карточек.
 */
import type { ProfileFile } from "@imbc/contracts";
import type { ReactNode } from "react";
import { useTranslations } from "use-intl";

import { useFormat } from "@/i18n/format";
import { useFileSizeLabel } from "@/lib/file-size";
import { Button, GhostButton } from "@/portal/ui/button";
import { Icon } from "@/portal/ui/icon";

import { Note } from "./profile-card";

export function ProfileFileLine({
  id,
  title,
  details = [],
  badge,
  badgeBesideTitle = false,
  actions,
  children,
  flagged = false,
  icon = true,
}: {
  /** Значок файла: есть в списках (`fileList`), нет в карточке ISO и обязательного документа (PP:517, PP:535). */
  icon?: boolean;
  id?: string;
  title?: ReactNode;
  details?: ReactNode[];
  badge?: ReactNode;
  /** В списке дополнительных документов статус относится к названию, а не к метаданным файла. */
  badgeBesideTitle?: boolean;
  actions?: ReactNode;
  /** Под строкой на всю ширину: замечание SME, ошибка, подсказка о несохранённом файле. */
  children?: ReactNode;
  /** MAN-44: файл или запись возвращены SME на доработку — строка подсвечена, как `mfr-row-flagged`. */
  flagged?: boolean;
}) {
  return (
    <div className={`mfr-file${badgeBesideTitle ? " mfr-document-line" : ""}${flagged ? " mfr-row-flagged" : ""}`} data-profile-item={id}>
      {icon ? (
        <span className="mfr-file-icon">
          <Icon name="file-text" />
        </span>
      ) : null}
      <div className="min-w-0">
        {badgeBesideTitle ? (
          <div className="mfr-document-heading">{title && <b>{title}</b>}{badge}</div>
        ) : title ? <b className="break-words">{title}</b> : null}
        {details.filter(Boolean).map((detail, index) => (
          <Note key={index}>{detail}</Note>
        ))}
        {!badgeBesideTitle && badge}
      </div>
      {actions ? <div className="mfr-action-row">{actions}</div> : null}
      {children ? <div className="mfr-file-extra">{children}</div> : null}
    </div>
  );
}

/** «12 КБ · 05.12.2026»: размер общим форматом и дата загрузки. */
// eslint-disable-next-line react-refresh/only-export-components -- помощник рядом с компонентами, которым он служит
export function useFileMeta() {
  const size = useFileSizeLabel();
  const format = useFormat();
  return (file: Pick<ProfileFile, "byteSize" | "uploadedAt"> | null | undefined) =>
    file ? [size(file.byteSize), format.date(file.uploadedAt)].join(" · ") : null;
}

/** Действия строки файла (`fileActions`, PP:469): «Просмотреть», «Заменить» и значок корзины. */
export function FileActions({
  view,
  replace,
  remove,
  replaceLabel,
  name,
  disabled = false,
}: {
  view?: () => void;
  replace?: () => void;
  remove?: () => void;
  replaceLabel?: string;
  /** Имя строки для доступного названия корзины. */
  name?: string;
  disabled?: boolean;
}) {
  const t = useTranslations("profileView");
  return (
    <>
      {view ? <Button small icon="eye" label={t("view")} onClick={view} /> : null}
      {replace ? (
        <Button small icon="upload-simple" label={replaceLabel ?? t("replace")} disabled={disabled} onClick={replace} />
      ) : null}
      {remove ? (
        <GhostButton
          icon="trash"
          label={name ? t("deleteNamed", { name }) : t("delete")}
          disabled={disabled}
          onClick={remove}
        />
      ) : null}
    </>
  );
}
