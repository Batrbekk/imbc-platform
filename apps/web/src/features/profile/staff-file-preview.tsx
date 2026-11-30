import { MAX_FILE_BYTES, type ProfileFile } from "@imbc/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useEffectEvent, useState } from "react";
import { useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";
import { Panel } from "@/portal/ui/panel";
import { useFormat } from "@/i18n/format";
import { canDownloadFile } from "./file-capabilities";
import { useFileScope } from "./file-scope";
import type { OfficePart } from "./office-file-preview";

const PdfPreview = lazy(() => import("./pdf-file-preview"));
type Preview = { kind: "office"; parts: OfficePart[] } | { kind: "pdf"; bytes: Uint8Array } | { kind: "unsupported" };
export function StaffFilePreview({ file, onClose }: { file: ProfileFile; onClose: () => void }) {
  // Сеанс просмотра: владелец профиля или специалист IMBC в проверке анкеты (`StaffFileScope`, REV-05).
  const scope = useFileScope();
  if (!scope.allowed || !canDownloadFile(file)) return null;
  return <Body key={scope.identity + file.versionId} file={file} isCurrent={scope.current} onClose={onClose} />;
}
function Body({
  file,
  isCurrent,
  onClose,
}: {
  file: ProfileFile & { versionNumber: number };
  isCurrent: (client: ReturnType<typeof useQueryClient>) => boolean;
  onClose: () => void;
}) {
  const t = useTranslations("profileAttachments"),
    ui = useTranslations("portal.ui"),
    format = useFormat(),
    client = useQueryClient();
  const url = `/api/v1/files/${file.fileId}/content?version=${file.versionNumber}`,
    label = file.originalName ?? t("unnamed");
  const image = file.mediaType === "image/png" || file.mediaType === "image/jpeg";
  const [preview, setPreview] = useState<Preview | null>(null);
  // Сеанс закреплён ключом `Body`; проверка — по текущему кэшу сеанса в момент ответа.
  const fresh = useEffectEvent(() => isCurrent(client));
  useEffect(() => {
    const abort = new AbortController(),
      current = () => !abort.signal.aborted && fresh();
    if (!image && current()) {
      void (async () => {
        const pdf = file.mediaType === "application/pdf",
          office =
            file.mediaType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
              ? "docx"
              : file.mediaType === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                ? "xlsx"
                : null;
        if (!pdf && !office) {
          if (current()) setPreview({ kind: "unsupported" });
          return;
        }
        const response = await fetch(url, {
          credentials: "same-origin",
          redirect: "error",
          cache: "no-store",
          signal: abort.signal,
        });
        if (!current() || !response.ok || !response.body) throw new Error("Unavailable");
        const chunks: Uint8Array[] = [];
        let size = 0;
        const reader = response.body.getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (!current()) throw new Error("Stopped");
            if (done) break;
            size += value.byteLength;
            if (size > MAX_FILE_BYTES) throw new Error("File too large");
            chunks.push(value);
          }
        } finally {
          await reader.cancel().catch(() => {});
          reader.releaseLock();
        }
        if (!size || (file.byteSize !== null && size !== file.byteSize)) throw new Error("Invalid file");
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.length;
        }
        const result: Preview = pdf
          ? { kind: "pdf", bytes }
          : { kind: "office", parts: (await import("./office-file-preview")).officePreview(bytes, office!) };
        if (current()) setPreview(result);
      })().catch(() => {
        if (current()) setPreview({ kind: "unsupported" });
      });
    }
    return () => abort.abort();
  }, [image, file.mediaType, file.byteSize, url]);
  return (
    <Panel
      open
      title={label}
      icon="file-text"
      onClose={onClose}
      footer={
        <>
          <a className="button button--outline" href={url}>
            {t("download", { version: format.number(file.versionNumber) })}
          </a>
          <Button type="button" variant="outline" data-fa="panel-close">
            {ui("close")}
          </Button>
        </>
      }
    >
      {image ? (
        <img src={url} alt={label} className="max-h-[70vh] max-w-full object-contain" />
      ) : preview === null ? (
        <p role="status">{t("previewLoading")}</p>
      ) : preview.kind === "pdf" ? (
        <Suspense fallback={<p role="status">{t("previewLoading")}</p>}>
          <PdfPreview data={preview.bytes} label={label} />
        </Suspense>
      ) : preview.kind === "office" && preview.parts.some((p) => p.lines.length) ? (
        <>
          <p className="text-sm text-muted-foreground">{t("officeHint")}</p>
          <div className="mfr-office-preview">
            {preview.parts.map((part, i) => (
              <section key={i}>
                {part.heading && <h4>{part.heading}</h4>}
                <p>{part.lines.join("\n")}</p>
              </section>
            ))}
          </div>
        </>
      ) : (
        <p role="status">{t("previewUnavailable")}</p>
      )}
    </Panel>
  );
}
