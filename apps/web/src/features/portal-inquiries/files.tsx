import { useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import type { PortalInquiryAttachment } from "@imbc/contracts";
import { ApiError } from "@/lib/api";
import { useFormat } from "@/i18n/format";
import { Field } from "@/portal/ui/field";
import { FilePicker } from "@/portal/ui/file-picker";
import { Button } from "@/portal/ui/button";
import { FileViewer, isViewable } from "@/portal/ui/file-viewer";
import { Icon } from "@/portal/ui/icon";
import { Panel } from "@/portal/ui/panel";
import type { Transport } from "./client";
import { discardAll, type Discard } from "./discard";

const ACCEPT = ["pdf", "jpg", "jpeg", "png", "docx", "xlsx", "pptx"];
function useFileSize() {
  const locale = useLocale(),
    format = useFormat();
  return (bytes: number) =>
    format.number(Math.max(0.1, Math.round((bytes / 1024) * 10) / 10)) + " " + (locale === "en" ? "KB" : "КБ");
}
export function Uploads({
  client,
  files,
  change,
  busy,
  onBusy,
  id,
  locked,
  variant,
  maxFiles = 12,
}: {
  client: Pick<Transport, "upload"> & Discard;
  files: PortalInquiryAttachment[];
  change: (files: PortalInquiryAttachment[]) => void;
  busy: boolean;
  onBusy: (busy: boolean, batch: AbortSignal) => void;
  id: string;
  locked: boolean;
  /** `field` — поле файла (производитель); `chips` — `F.attachmentControl` прототипа (новый запрос оператора). */
  variant?: "field" | "chips";
  maxFiles?: number;
}) {
  const t = useTranslations("portalInquiries"),
    size = useFileSize(),
    alive = useRef<AbortController | null>(null),
    [err, setErr] = useState<"fileError" | "fileEncrypted" | null>(null),
    [failures, setFailures] = useState<string[]>([]),
    format = useFormat();
  useEffect(
    () => () => {
      alive.current?.abort();
    },
    [],
  );
  async function upload(selected: File[]) {
    if (!selected.length || alive.current || locked) return;
    const batch = Array.from(selected);
    if (files.length + batch.length > maxFiles || batch.some((f) => !f.size || f.size > 25 * 1024 * 1024)) {
      setErr("fileError");
      return;
    }
    const op = new AbortController();
    alive.current = op;
    setErr(null);
    onBusy(true, op.signal);
    const next = [...files];
    try {
      for (const f of batch) {
        const item = await client.upload(f, op.signal);
        if (op.signal.aborted) return;
        next.push(item);
      }
      change(next);
    } catch (error) {
      if (!op.signal.aborted) {
        change(next);
        setErr(error instanceof ApiError && error.code === "file_encrypted" ? "fileEncrypted" : "fileError");
      }
    } finally {
      if (!op.signal.aborted) {
        onBusy(false, op.signal);
        alive.current = null;
      }
    }
  }
  /**
   * `selectAttachments` прототипа: каждый файл проверяется отдельно; неподходящие не загружаются, ошибка — строкой
   * «имя: причина» по каждому; подходящие загружаются.
   */
  async function uploadEach(selected: File[]) {
    if (!selected.length || alive.current || locked) return;
    const batch = Array.from(selected),
      problems: string[] = [],
      accepted: File[] = [];
    for (const f of batch) {
      const ext = f.name.split(".").at(-1)?.toLowerCase() ?? "";
      if (!ACCEPT.includes(ext)) problems.push(t("fileNotAllowed", { name: f.name }));
      else if (!f.size || f.size > 25 * 1024 * 1024) problems.push(t("fileTooLarge", { name: f.name }));
      else accepted.push(f);
    }
    if (files.length + accepted.length > maxFiles) {
      setFailures([t("fileLimit", { max: format.number(maxFiles) })]);
      return;
    }
    setFailures(problems);
    if (!accepted.length) {
      return;
    }
    const op = new AbortController();
    alive.current = op;
    onBusy(true, op.signal);
    const next = [...files];
    try {
      for (const f of accepted) {
        try {
          const item = await client.upload(f, op.signal);
          if (op.signal.aborted) return;
          next.push(item);
        } catch (error) {
          if (op.signal.aborted) return;
          problems.push(error instanceof ApiError && error.code === "file_encrypted"
            ? t("fileEncryptedNamed", { name: f.name }) : t("fileSaveError", { name: f.name }));
        }
      }
      change(next);
      setFailures([...problems]);
    } finally {
      if (!op.signal.aborted) {
        onBusy(false, op.signal);
        alive.current = null;
      }
    }
  }
  if (variant === "chips")
    return (
      <div className="profile-attachments">
        {/* B-23: общий выбор файла — одна кнопка, состояние загрузки в ней и в подсказке под списком. */}
        <FilePicker
          id={id}
          label={t("addAttachment")}
          inputLabel={t("addAttachment")}
          multiple
          accept={ACCEPT.map((x) => "." + x).join(",")}
          disabled={locked}
          busy={busy}
          onFiles={(selected) => void uploadEach(selected)}
        />
        <div className="profile-file-list" data-attachment-list="">
          {files.map((f) => (
            <span className="profile-file-chip" key={f.id}>
              <Icon name="paperclip" />
              <span className="truncate" title={f.name} translate="no">
                {f.name}
              </span>
              <button
                type="button"
                aria-label={t("removeAttachment", { name: f.name })}
                disabled={busy || locked}
                onClick={() => {
                  change(files.filter((x) => x.id !== f.id));
                  discardAll(client, [f]);
                }}
              >
                <Icon name="x" />
              </button>
            </span>
          ))}
        </div>
        <p className="text-xs text-slate-500 mt-2">{t(busy ? "uploading" : "chooseFileHint")}</p>
        <p className="text-xs text-red-700 mt-1 whitespace-pre-line" role="alert" data-attachment-error="">
          {failures.join("\n")}
        </p>
      </div>
    );
  if (variant === "field")
    return (
      <div className="space-y-2">
        <Field id={id} label={t("attachmentLabel")}>
          {/* B-23: вместо нативного «Выбор файлов | Файлы не выбраны» — общая кнопка «Прикрепить файл». */}
          <FilePicker
            id={id}
            label={t("attach")}
            multiple
            accept=".pdf,.jpg,.jpeg,.png,.docx,.xlsx,.pptx"
            disabled={locked}
            busy={busy}
            describedBy={id + "-error " + id + "-hint"}
            onFiles={(selected) => void upload(selected)}
          />
        </Field>
        <p className="text-xs text-slate-500" id={id + "-hint"}>
          {t(busy ? "uploading" : "chooseFileHint")}
        </p>
        <p role="alert" id={id + "-error"} data-mfr-file-error="" className="text-xs text-red-700">
          {err ? t(err) : ""}
        </p>
        <div className="space-y-2" data-mfr-attachment-list="">
          {files.map((f) => (
            <div className="attachment-row" key={f.id}>
              <span className="min-w-0 break-words" translate="no">
                {f.name}
              </span>
              <button
                type="button"
                aria-label={t("removeFile", { name: f.name })}
                disabled={busy || locked}
                onClick={() => {
                  change(files.filter((x) => x.id !== f.id));
                  discardAll(client, [f]);
                }}
              >
                <Icon name="x" />
              </button>
            </div>
          ))}
        </div>
      </div>
    );
  return (
    <>
      <div className="conversation-upload">
        <FilePicker
          id={id}
          label={t("attach")}
          inputLabel={t("attach")}
          icon="plus"
          multiple
          accept=".pdf,.jpg,.jpeg,.png,.docx,.xlsx,.pptx"
          disabled={locked}
          busy={busy}
          onFiles={(selected) => void upload(selected)}
        />
        <small>{t(busy ? "uploading" : "chooseFileHint")}</small>
      </div>
      <p className="conversation-error" role="alert" data-upload-error="">
        {err ? t(err) : ""}
      </p>
      <div className="conversation-drafts" data-drafts="">
        {files.map((f) => (
          <div className="conversation-file" key={f.id}>
            <Icon name="file" />
            <span className="conversation-file-name">
              <span translate="no">{f.name}</span>
              <small>{size(f.sizeBytes)}</small>
            </span>
            <button
              type="button"
              data-remove-file={f.id}
              className="conversation-file-action"
              aria-label={t("removeFile", { name: f.name })}
              disabled={busy || locked}
              onClick={() => {
                  change(files.filter((x) => x.id !== f.id));
                  discardAll(client, [f]);
                }}
            >
              <Icon name="x" />
            </button>
          </div>
        ))}
      </div>
    </>
  );
}
export function ThreadFile({
  client,
  id,
  file,
  variant = "conversation",
}: {
  client: Pick<Transport, "file">;
  variant?: "conversation" | "profile";
  id: string;
  file: PortalInquiryAttachment;
}) {
  const t = useTranslations("portalInquiries"),
    ui = useTranslations("portal.ui"),
    viewer = useTranslations("portal.viewer"),
    size = useFileSize(),
    [open, setOpen] = useState(false),
    [error, setError] = useState(false),
    [busy, setBusy] = useState(false),
    controller = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      controller.current?.abort();
    },
    [],
  );
  async function download() {
    if (controller.current) return;
    const op = new AbortController();
    controller.current = op;
    setBusy(true);
    setError(false);
    try {
      const blob = await client.file(id, file.id, op.signal);
      if (op.signal.aborted) return;
      const url = URL.createObjectURL(new Blob([blob], { type: "application/octet-stream" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = file.name;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1_000);
    } catch {
      if (!op.signal.aborted) setError(true);
    } finally {
      controller.current = null;
      if (!op.signal.aborted) setBusy(false);
    }
  }
  const viewable = isViewable(file.mimeType);
  const openFile = () => viewable ? setOpen(true) : void download();
  return (
    <>
      {variant === "profile" ? (
        <button type="button" className="profile-file-chip" data-file-preview="" title={file.name}
          onClick={openFile} disabled={busy}>
          <Icon name="paperclip" />
          <span className="truncate" translate="no">{file.name}</span>
        </button>
      ) : (
        <div className="conversation-file">
          <Icon name="file" />
          <button
            type="button"
            className="conversation-file-name"
            data-file-preview=""
            title={t("viewFile")}
            onClick={openFile}
            disabled={busy}
          >
            <span translate="no">{file.name}</span>
            <small>{size(file.sizeBytes)}</small>
          </button>
          <button
            type="button"
            data-file-download=""
            className="conversation-file-action"
            aria-label={t("download", { name: file.name })}
            onClick={() => void download()}
            disabled={busy}
          >
            <Icon name="download-simple" />
          </button>
        </div>
      )}
      {error ? (
        <p className="conversation-error" role="alert">
          {t("unavailable")}
        </p>
      ) : null}
      {open ? (
        // SYS-04, A-04: сохранённый PDF и снимок — в общем просмотрщике (pdf.js и `data:` URL). Прежний iframe с
        // `sandbox` и `blob:` не открывался: Chromium показывал значок ошибки, Safari — пустую рамку, у PNG
        // naturalWidth = 0 (CSP `img-src 'self' data:`). Скачивание вложения разрешено — оно в подвале.
        <Panel
          open
          title={file.name}
          icon={file.mimeType === "application/pdf" ? "file-pdf" : "image"}
          kind="file-viewer"
          dirty={false}
          onClose={() => setOpen(false)}
          footer={
            <>
              <Button
                label={viewer("download")}
                icon="download-simple"
                disabled={busy}
                onClick={() => void download()}
              />
              <Button label={ui("close")} data-fa="close-panel" />
            </>
          }
        >
          <FileViewer
            queryKey={["inquiry-file", id, file.id]}
            read={(signal) => client.file(id, file.id, signal)}
            mediaType={file.mimeType}
            name={file.name}
          />
        </Panel>
      ) : null}
    </>
  );
}
