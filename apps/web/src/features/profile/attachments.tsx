import { StaffFilePreview } from "./staff-file-preview";
import { ProfileEntryFiles } from "./entry-activity";
import { ProfileFieldRemark, ProfileReviewNote } from "./review-notes";
import { ALLOWED_FILE_TYPES, profileUploadSchema, type ProfileFile, type ProfileUploadTarget } from "@imbc/contracts";
import { DownloadIcon, LoaderCircleIcon, UploadIcon } from "lucide-react";
import { useContext, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { Button, buttonVariants } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { FieldError } from "@/components/ui/field";
import { useFormat } from "@/i18n/format";
import { api, ApiError } from "@/lib/api";
import { useQueryClient } from "@tanstack/react-query";
import { isOwnProfileScopeCurrent, useOwnProfileScope } from "./scope";
import { cn } from "@/lib/utils";
import { ProfileUnsavedUploads, ProfileUploadActivity } from "./upload-activity";
import { canDownloadFile, fileAvailabilityKey } from "./file-capabilities";
import { useProfileFieldId, useFieldMessage } from "./form-data";
import { ProfileRowActions } from "./form-fields";
import { SMALL_SCREEN_QUERY } from "@/portal/ui/use-small-screen";
import type { SectionFieldErrors } from "./section-draft";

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
  renderFile,
  staff,
  uploadLabel,
  card = false,
  className,
  nameInFile = false,
}: {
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
  renderRows?: (rows: { id: string; item: ReactNode }[]) => ReactNode;
  renderFile?: (id: string, file: ProfileFile | undefined) => ReactNode;
  staff?: boolean;
  uploadLabel?: string;
  card?: boolean;
  /** Ячейка сетки формы, например `formGridFull` (зона загрузки — на всю ширину). */
  className?: string;
  /** Имя файла уже показано в `renderFile` (плитка снимка): строка не повторяет его (A-30). */
  nameInFile?: boolean;
}) {
  const Header = card ? "header" : "div";
  const fieldId = useProfileFieldId();
  const t = useTranslations("profileAttachments");
  const workspace = useTranslations("manufacturerProfileWorkspace");
  const scope = useOwnProfileScope();
  const cache = useQueryClient();
  const reportActivity = useContext(ProfileUploadActivity),
    reportUnsaved = useContext(ProfileUnsavedUploads),
    activityId = useId();
  const editor = useTranslations("profileEditor");
  const format = useFormat();
  const [previewId, setPreviewId] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const replaceId = useRef<string | null>(null);
  function choose(id: string | null = null) {
    if (!input.current) return;
    replaceId.current = id;
    input.current.multiple = multiple && id === null;
    input.current.click();
  }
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
  const error = useFieldMessage(errors[path]);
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
  async function upload(selected: FileList | null) {
    if (!selected?.length || disabled || uploading || !scope.allowed || window.matchMedia(SMALL_SCREEN_QUERY).matches)
      return;
    const replacing = replaceId.current;
    replaceId.current = null;
    if (maxFiles && !replacing && current.current.ids.length + selected.length > maxFiles) {
      setFailure("gallery_limit");
      if (input.current) input.current.value = "";
      return;
    }
    setUploading(true);
    setFailure(null);
    try {
      for (const file of Array.from(selected)) {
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
        current.current.onChange(next);
        if (!multiple || replacing) break;
      }
    } catch (cause) {
      if (mounted.current && isOwnProfileScopeCurrent(cache, scope.identity))
        setFailure(cause instanceof ApiError ? cause.code : "internal");
    } finally {
      if (mounted.current) setUploading(false);
      if (input.current) input.current.value = "";
    }
  }
  const failureKey =
    failure &&
    [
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
    ].includes(failure)
      ? failure
      : "internal";
  const list = ids.map((id, index) => {
    const file = known.get(id);
    const state = fileAvailabilityKey(file);
    return {
      id,
      item: (
        <li key={id} className={staff ? "mfr-staff-file flex-wrap" : "space-y-2 rounded-md border p-3"}>
          {renderFile?.(id, file)}
          <ProfileReviewNote kind="file" id={file?.versionId} objectId={id} />
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 flex-1 space-y-1">
              {nameInFile ? null : (
                <p className="mfr-file-name break-all text-sm font-medium">{file?.originalName ?? t("unnamed")}</p>
              )}
              <p className="text-xs text-muted-foreground">
                {file?.byteSize != null
                  ? t("size", { size: format.number(file.byteSize / 1024 / 1024) })
                  : t("sizeUnknown")}{" "}
                · {format.dateTime(file?.uploadedAt)}
              </p>
            </div>
            <div className="flex flex-wrap gap-1">
              {hasUnsaved && unsaved.includes(id) && <Badge variant="outline">{t("unsaved")}</Badge>}
              <Badge variant="secondary">{t(`state.${state}`)}</Badge>
            </div>
          </div>
          {hasUnsaved && unsaved.includes(id) && (
            <p className="text-xs text-muted-foreground">{t("unsavedHint", { save: editor("save") })}</p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            {staff && canDownloadFile(file) && (
              <Button type="button" size="sm" variant="outline" onClick={() => setPreviewId(id)}>
                {workspace("rowView")}
              </Button>
            )}
            {canDownloadFile(file) && file && (
              <a
                className={cn(buttonVariants({ variant: "outline", size: "sm" }))}
                href={`/api/v1/files/${id}/content?version=${file.versionNumber}`}
              >
                <DownloadIcon />
                {t("download", { version: format.number(file.versionNumber) })}
              </a>
            )}
            {staff && !disabled && (
              <Button type="button" variant="outline" size="sm" disabled={uploading} onClick={() => choose(id)}>
                {t("replace")}
              </Button>
            )}
            {!disabled && (
              <ProfileRowActions
                index={index}
                count={ids.length}
                disabled={uploading}
                onMove={(to) => {
                  const next = [...ids];
                  next.splice(index, 1);
                  next.splice(to, 0, id);
                  onChange(next);
                }}
                onRemove={() => onChange(ids.filter((value) => value !== id))}
              />
            )}
          </div>
        </li>
      ),
    };
  });
  return (
    <section
      id={fieldId(path)}
      aria-label={label}
      className={cn(card ? "profile-card mfr-card" : staff ? "mfr-staff-upload" : "space-y-3 rounded-lg border p-4", className)}
    >
      <Header className={card ? "profile-card-header" : "flex flex-wrap items-center justify-between gap-3"}>
        <h3 className={card ? undefined : "text-sm font-medium"}>{label}</h3>
        {!disabled && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={uploading || (maxFiles !== undefined && ids.length >= maxFiles)}
            onClick={() => choose()}
          >
            {uploading ? <LoaderCircleIcon className="animate-spin" /> : <UploadIcon />}
            {uploading ? t("uploading") : !multiple && ids.length ? t("replace") : (uploadLabel ?? t("upload"))}
          </Button>
        )}
      </Header>
      <div className={card ? "profile-card-body space-y-3" : "contents"}>
      <input
        ref={input}
        type="file"
        className="sr-only"
        aria-label={t("choose", { label })}
        accept={
          target.purpose === "company_logo" || target.purpose === "production_photo"
            ? ".png,.jpg,.jpeg"
            : [...Object.values(ALLOWED_FILE_TYPES).map((extension) => `.${extension}`), ".jpeg"].join(",")
        }
        multiple={multiple}
        disabled={disabled || uploading}
        onChange={(event) => void upload(event.target.files)}
      />
      {!disabled && (
        <p className="text-xs text-muted-foreground">
          {target.purpose === "production_photo"
            ? t("imageHint")
            : target.purpose === "company_logo"
              ? workspace("logoHint")
              : t("hint", { size: format.number(25) })}
        </p>
      )}
      <ProfileFieldRemark path={path}/>
      {!ids.length && !renderRows && <p className="text-sm text-muted-foreground">{t("empty")}</p>}
      {renderRows ? renderRows(list) : <ul className="space-y-3">{list.map(({ item }) => item)}</ul>}
      {staff && previewId && ids.includes(previewId) && known.has(previewId) && (
        <StaffFilePreview file={known.get(previewId)!} onClose={() => setPreviewId(null)} />
      )}
      {error && <FieldError>{errors[path] === "gallery_limit" ? t("error.gallery_limit") : error}</FieldError>}
      {failure && (
        <p role="alert" className="text-sm text-destructive">
          {t(`error.${failureKey}`)}
        </p>
      )}
      </div>
    </section>
  );
}
