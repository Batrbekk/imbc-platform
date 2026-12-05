import type { ProfileFile } from "@imbc/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useState } from "react";
import { useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";
import { Panel } from "@/portal/ui/panel";
import { FileViewer, readFileBytes } from "@/portal/ui/file-viewer";
import { useFormat } from "@/i18n/format";
import { canDownloadFile } from "./file-capabilities";
import { useFileScope } from "./file-scope";
import type { OfficePart } from "./office-file-preview";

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
  const office =
    file.mediaType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      ? "docx"
      : file.mediaType === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        ? "xlsx"
        : null;
  const [parts, setParts] = useState<OfficePart[] | "failed" | null>(null);
  // Сеанс закреплён ключом `Body`; проверка — по текущему кэшу сеанса в момент ответа.
  const fresh = useEffectEvent(() => isCurrent(client));
  useEffect(() => {
    if (!office) return;
    const abort = new AbortController(),
      current = () => !abort.signal.aborted && fresh();
    void (async () => {
      const bytes = await readFileBytes(url, file.byteSize, abort.signal, fresh);
      const result = (await import("./office-file-preview")).officePreview(bytes, office);
      if (current()) setParts(result);
    })().catch(() => {
      if (current()) setParts("failed");
    });
    return () => abort.abort();
  }, [office, url, file.byteSize]);
  return (
    <Panel
      open
      title={label}
      icon="file-text"
      kind="file-viewer"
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
      {!office ? (
        // SYS-04: PDF и снимок — общий просмотрщик (загрузка, ошибка с «Повторить», страницы над подвалом).
        <FileViewer
          queryKey={["profile-file", file.fileId, file.versionNumber]}
          read={(signal) => readFileBytes(url, file.byteSize, signal, () => isCurrent(client))}
          mediaType={file.mediaType ?? ""}
          name={label}
          unsupported={t("previewUnavailable")}
        />
      ) : parts === null ? (
        <p role="status">{t("previewLoading")}</p>
      ) : parts !== "failed" && parts.some((p) => p.lines.length) ? (
        <>
          <p className="text-sm text-muted-foreground">{t("officeHint")}</p>
          <div className="mfr-office-preview">
            {parts.map((part, i) => (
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
