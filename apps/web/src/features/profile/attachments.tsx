import { StaffFilePreview } from "./staff-file-preview";
import { ProfileEntryFiles } from "./entry-activity";
import { ProfileFieldRemark, ProfileReviewNote, useRejectedItem } from "./review-notes";
import { ALLOWED_FILE_TYPES, profileUploadSchema, type ProfileFile, type ProfileUploadTarget } from "@imbc/contracts";
import { useContext, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { useFormat } from "@/i18n/format";
import { api, ApiError } from "@/lib/api";
import { useQueryClient } from "@tanstack/react-query";
import { isOwnProfileScopeCurrent, useOwnProfileScope } from "./scope";
import { cn } from "@/lib/utils";
import { ProfileUnsavedUploads, ProfileUploadActivity } from "./upload-activity";
import { canDownloadFile, hasFileContent } from "./file-capabilities";
import { useProfileFieldId, useFieldMessage } from "./form-data";
import { SMALL_SCREEN_QUERY } from "@/portal/ui/use-small-screen";
import { Badge } from "@/portal/ui/badge";
import { FilePicker } from "@/portal/ui/file-picker";
import { FieldErrorText } from "@/portal/ui/field";
import { Icon } from "@/portal/ui/icon";
import { FileActions, ProfileFileLine, useFileMeta } from "./file-line";
import { Note } from "./profile-card";
import type { SectionFieldErrors } from "./section-draft";

const FAILURES = [
  "gallery_limit",
  "file_too_large",
  "file_type_not_allowed",
  "file_type_mismatch",
  "file_structure_unsupported",
  "file_encrypted",
  "file_too_complex",
  "file_has_attachments",
  "upload_parallel_limit",
  "upload_busy",
  "storage_unavailable",
  "file_content_unavailable",
  "file_content_corrupt",
  "profile_locked",
  "validation",
];

// eslint-disable-next-line react-refresh/only-export-components -- помощник рядом с компонентами, которым он служит
export const profileUploadAccept = (purpose: ProfileUploadTarget["purpose"]) =>
  purpose === "company_logo" || purpose === "production_photo"
    ? ".png,.jpg,.jpeg"
    : [...Object.values(ALLOWED_FILE_TYPES).map((extension) => `.${extension}`), ".jpeg"].join(",");

/**
 * Загрузка файла раздела (MAN-40): файл уходит на сервер сразу, а к разделу привязывается только «Сохранить черновик».
 * Общая для поля файлов и строк документов: состояние загрузки, ошибки, известные файлы и несохранённые загрузки.
 */
// eslint-disable-next-line react-refresh/only-export-components -- помощник рядом с компонентами, которым он служит
export function useProfileUpload({
  target,
  ids,
  files,
  onChange,
  disabled,
  multiple = true,
  maxFiles,
}: {
  target: ProfileUploadTarget;
  ids: readonly string[];
  files: readonly ProfileFile[];
  onChange: (ids: string[]) => void;
  disabled: boolean;
  multiple?: boolean;
  maxFiles?: number;
}) {
  const t = useTranslations("profileAttachments");
  const scope = useOwnProfileScope();
  const cache = useQueryClient();
  const reportActivity = useContext(ProfileUploadActivity),
    reportUnsaved = useContext(ProfileUnsavedUploads),
    activityId = useId();
  const [uploads, setUploads] = useState<Record<string, ProfileFile>>({});
  const [uploading, setUploading] = useState(false);
  useLayoutEffect(() => {
    reportActivity(activityId, uploading);
    return () => reportActivity(activityId, false);
  }, [reportActivity, activityId, uploading]);
  const [failure, setFailure] = useState<string | null>(null);
  const current = useRef({ ids, onChange, disabled });
  const mounted = useRef(false);
  useLayoutEffect(() => {
    current.current = { ids, onChange, disabled };
  });
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const entries = useContext(ProfileEntryFiles);
  const localFiles = { ...entries?.files, ...uploads };
  const known = new Map(Object.values(localFiles).map((file) => [file.fileId, file]));
  for (const file of files) known.set(file.fileId, file);
  // MAN-40: a file uploaded here is bound to the section only by "Save draft"; until then it is marked.
  const saved = new Set(files.map((file) => file.fileId));
  const unsaved = ids.filter((id) => id in localFiles && !saved.has(id));
  const hasUnsaved = !disabled && unsaved.length > 0;
  useLayoutEffect(() => {
    reportUnsaved(activityId, hasUnsaved);
    return () => reportUnsaved(activityId, false);
  }, [reportUnsaved, activityId, hasUnsaved]);
  async function upload(selected: readonly File[], replacing: string | null = null, bind?: (file: ProfileFile) => void) {
    if (!selected.length || disabled || uploading || !scope.allowed || window.matchMedia(SMALL_SCREEN_QUERY).matches)
      return;
    if (maxFiles && !replacing && current.current.ids.length + selected.length > maxFiles) {
      setFailure("gallery_limit");
      return;
    }
    setUploading(true);
    setFailure(null);
    try {
      for (const file of selected) {
        if (window.matchMedia(SMALL_SCREEN_QUERY).matches || !isOwnProfileScopeCurrent(cache, scope.identity)) break;
        const form = new FormData();
        form.append("file", file);
        const result = profileUploadSchema.parse(
          await api(`/v1/profiles/own/sections/${target.kind}/files/${target.purpose}`, { method: "POST", body: form }),
        );
        if (!mounted.current || current.current.disabled || !isOwnProfileScopeCurrent(cache, scope.identity)) break;
        entries?.added(result.upload);
        setUploads((previous) => ({ ...previous, [result.upload.fileId]: result.upload }));
        if (replacing && !current.current.ids.includes(replacing)) break;
        const next = replacing
          ? current.current.ids.map((id) => (id === replacing ? result.upload.fileId : id))
          : multiple
            ? [...current.current.ids, result.upload.fileId]
            : [result.upload.fileId];
        // Keep edits made during the request; an unmounted or locked row never receives the result.
        current.current.ids = next;
        if (bind) bind(result.upload);
        else current.current.onChange(next);
        if (!multiple || replacing) break;
      }
    } catch (cause) {
      if (mounted.current && isOwnProfileScopeCurrent(cache, scope.identity))
        setFailure(cause instanceof ApiError ? cause.code : "internal");
    } finally {
      if (mounted.current) setUploading(false);
    }
  }
  const failureText = failure ? t(`error.${FAILURES.includes(failure) ? failure : "internal"}`) : null;
  return {
    upload,
    uploading,
    failure,
    failureText,
    known,
    isUnsaved: (id: string) => hasUnsaved && unsaved.includes(id),
    accept: profileUploadAccept(target.purpose),
  };
}

/** New uploads stay in the local draft until Save; frozen attachments always use the captured section DTO. */
export function ProfileAttachments({
  target,
  path,
  label,
  ids,
  files,
  onChange,
  disabled,
  errors,
  multiple = true,
  maxFiles,
  renderRows,
  renderPicker,
  renderFile,
  staff,
  uploadLabel,
  card = false,
  className,
  nameInFile = false,
  required = false,
  description,
}: {
  /** Описание под заголовком карточки (`card(title, body, action, description)`, PP:351). */
  description?: string;
  target: ProfileUploadTarget;
  path: string;
  label: string;
  ids: readonly string[];
  files: readonly ProfileFile[];
  onChange: (ids: string[]) => void;
  disabled: boolean;
  errors: SectionFieldErrors;
  multiple?: boolean;
  maxFiles?: number;
  renderPicker?: (picker: {
    accept: string;
    busy: boolean;
    failure: string | null;
    submit: (file: File, bind: (stored: ProfileFile) => void) => Promise<void>;
  }) => ReactNode;
  renderRows?: (rows: { id: string; item: ReactNode }[]) => ReactNode;
  renderFile?: (id: string, file: ProfileFile | undefined) => ReactNode;
  staff?: boolean;
  uploadLabel?: string;
  card?: boolean;
  /** Ячейка сетки формы, например `formGridFull` (зона загрузки — на всю ширину). */
  className?: string;
  /** Имя файла уже показано в `renderFile` (плитка снимка): строка не повторяет его (A-30). */
  nameInFile?: boolean;
  /** SYS-06: маркер `*` у подписи. */
  required?: boolean;
}) {
  const fieldId = useProfileFieldId();
  const t = useTranslations("profileAttachments");
  const workspace = useTranslations("manufacturerProfileWorkspace");
  const view = useTranslations("profileView");
  const editor = useTranslations("profileEditor");
  const format = useFormat();
  const meta = useFileMeta();
  const [previewId, setPreviewId] = useState<string | null>(null);
  const files$ = useProfileUpload({ target, ids, files, onChange, disabled, multiple, maxFiles });
  const { known, uploading } = files$;
  const error = useFieldMessage(errors[path]);
  const rejected = useRejectedItem();
  const list = ids.map((id) => {
    const file = known.get(id);
    const name = file?.originalName ?? t("unnamed");
    const unsaved = files$.isUnsaved(id);
    const flagged = rejected("file", file?.versionId, id);
    // Порядок действий прототипа (PP:507): «Просмотреть», «Заменить», корзина.
    const actions = (
      <>
        <FileActions view={canDownloadFile(file) ? () => setPreviewId(id) : undefined} name={name} disabled={uploading} />
        {!disabled && (staff || !multiple) ? (
          <FilePicker
            id={`${fieldId(path)}-replace-${id}`}
            label={view("replace")}
            icon="upload-simple"
            inputLabel={t("choose", { label: `${label}: ${name}` })}
            accept={files$.accept}
            busy={uploading}
            onFiles={(selected) => void files$.upload(selected, id)}
          />
        ) : null}
        <FileActions name={name} remove={disabled ? undefined : () => onChange(ids.filter((value) => value !== id))} disabled={uploading} />
      </>
    );
    const extra = (
      <>
        <ProfileReviewNote kind="file" id={file?.versionId} objectId={id} />
        {unsaved && <Note>{t("unsavedHint", { save: editor("save") })}</Note>}
      </>
    );
    const badges = (
      <>
        {unsaved ? <Badge tone="warning" label={t("unsaved")} /> : null}
        {/* «Файл недоступен» — только когда содержимого нет; свежая загрузка до «Сохранить» скачать нельзя, но она есть. */}
        {file && !hasFileContent(file) ? <Badge label={t("state.unavailable")} /> : null}
      </>
    );
    return {
      id,
      item: staff ? (
        // PP:503 `staffDocuments`: имя файла слева, действия справа.
        <li key={id} className={cn("mfr-staff-file flex-wrap", flagged && "mfr-row-flagged")} data-profile-item={id}>
          {renderFile?.(id, file)}
          <span className="mfr-file-name">
            <Icon name="file-text" />
            <span>{name}</span>
          </span>
          <div className="mfr-action-row">
            {badges}
            {actions}
          </div>
          <div className="mfr-file-extra">
            <Note>{meta(file)}</Note>
            {extra}
          </div>
        </li>
      ) : (
        <li key={id}>
          {renderFile?.(id, file)}
          <ProfileFileLine
            id={id}
            title={nameInFile ? undefined : name}
            details={[meta(file)]}
            badge={badges}
            actions={actions}
            flagged={flagged}
          >
            {extra}
          </ProfileFileLine>
        </li>
      ),
    };
  });
  const canAdd = !disabled && (multiple || ids.length === 0) && !(maxFiles !== undefined && ids.length >= maxFiles);
  const picker = canAdd && renderPicker ? renderPicker({
    accept: files$.accept,
    busy: uploading,
    failure: files$.failureText,
    submit: (file, bind) => files$.upload([file], null, bind),
  }) : canAdd ? (
    <FilePicker
      id={`${fieldId(path)}-input`}
      label={uploadLabel ?? t("upload")}
      icon="upload-simple"
      inputLabel={t("choose", { label })}
      accept={files$.accept}
      multiple={multiple}
      busy={uploading}
      invalid={Boolean(error)}
      describedBy={error ? `${fieldId(path)}-error` : undefined}
      onFiles={(selected) => void files$.upload(selected)}
    />
  ) : null;
  const hint = disabled
    ? null
    : target.purpose === "production_photo"
      ? t("imageHint")
      : target.purpose === "company_logo"
        ? workspace("logoHint")
        : <>
            {t("hint", { size: format.number(25) })}
            <strong className="mt-1 block font-bold text-slate-800">{t("saveAfterUpload", { save: editor("save") })}</strong>
          </>;
  const body = (
    <>
      {hint ? <Note>{hint}</Note> : null}
      <ProfileFieldRemark path={path} />
      {!ids.length && !renderRows && <Note>{t("empty")}</Note>}
      {renderRows ? renderRows(list) : list.length ? <ul className="mfr-file-list">{list.map(({ item }) => item)}</ul> : null}
      {previewId && ids.includes(previewId) && known.has(previewId) && (
        <StaffFilePreview file={known.get(previewId)!} onClose={() => setPreviewId(null)} />
      )}
      <FieldErrorText id={fieldId(path)}>
        {error ? (errors[path] === "gallery_limit" ? t("error.gallery_limit") : error) : null}
      </FieldErrorText>
      {files$.failureText && (
        <p role="alert" className="field-error-text text-xs text-red-700">
          {files$.failureText}
        </p>
      )}
    </>
  );
  const title = (
    <>
      {label}
      {required && !disabled ? (
        <span className="field-required-mark" aria-hidden="true">
          {" *"}
        </span>
      ) : null}
    </>
  );
  if (card)
    return (
      <section id={fieldId(path)} aria-label={label} className={cn("profile-card mfr-card", className)}>
        <header className="profile-card-header">
          <div>
            <h3>{title}</h3>
            {description ? <Note>{description}</Note> : null}
          </div>
          {picker}
        </header>
        <div className="profile-card-body">{body}</div>
      </section>
    );
  if (staff)
    return (
      <section id={fieldId(path)} aria-label={label} className={cn("mfr-staff-upload", className)}>
        <header>
          <h4>{title}</h4>
        </header>
        {body}
        {picker}
      </section>
    );
  // В окне записи поле файла — `F.field(label, input)` прототипа: подпись, кнопка выбора, строки файлов.
  return (
    <div id={fieldId(path)} role="group" aria-label={label} className={cn("form-field space-y-2", className)}>
      <span className="block text-[13px] font-medium text-slate-800">{title}</span>
      {picker}
      {body}
    </div>
  );
}
