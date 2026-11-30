import type { ProfileFile } from "@imbc/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { DownloadIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";
import { Button as PortalButton } from "@/portal/ui/button";
import { useFormat } from "@/i18n/format";
import { archiveParts, makeArchive, type Available } from "./document-archive-data";
import { isOwnProfileScopeCurrent, useOwnProfileScope } from "./scope";

/** `label` — подпись кнопки прототипа («Скачать все (ZIP)», PP:528) в просмотре раздела. */
export function DocumentArchive({ files, label }: { files: readonly ProfileFile[]; label?: string }) {
  const scope=useOwnProfileScope(), parts=archiveParts(files);
  const key=JSON.stringify([scope.identity,parts.map((part)=>part.map((file)=>file.versionId))]);
  return <ArchiveDownload key={key} parts={parts} label={label}/>;
}
function ArchiveDownload({parts,label}:{parts:Available[][];label?:string}) {
  const t=useTranslations("profileDocuments"),format=useFormat(), scope=useOwnProfileScope(),client=useQueryClient();
  const job = useRef<AbortController | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(false);
  useLayoutEffect(() => {
    return () => {
      job.current?.abort();
      job.current = null;
    };
  }, []);
  async function download(part: Available[], index: number) {
    if (job.current || !scope.allowed) return;
    const controller = new AbortController();
    job.current = controller;
    setBusy(true);
    setError(false);
    const current = () => job.current === controller && isOwnProfileScopeCurrent(client, scope.identity);
    try {
      const blob = await makeArchive(part, controller.signal, current);
      if (!current()) return;
      const url = URL.createObjectURL(blob),
        anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = parts.length === 1 ? "IMBC-documents.zip" : `IMBC-documents-${index + 1}.zip`;
      document.body.append(anchor);
      try {
        anchor.click();
      } finally {
        anchor.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch {
      if (current()) setError(true);
    } finally {
      if (job.current === controller) {
        job.current = null;
        setBusy(false);
      }
    }
  }
  return (
    <div className="space-y-2">
      {(parts.length ? parts : [[]]).map((part, index) => {
        const caption = busy
          ? t("archiveBusy")
          : parts.length > 1
            ? t("archivePart", { part: format.number(index + 1), total: format.number(parts.length) })
            : (label ?? t("archive"));
        const disabled = !part.length || !scope.allowed || busy;
        return label ? (
          <PortalButton key={index} icon="download-simple" label={caption} disabled={disabled} onClick={() => void download(part, index)} />
        ) : (
          <Button key={index} type="button" variant="outline" disabled={disabled} onClick={() => void download(part, index)}>
            <DownloadIcon />
            {caption}
          </Button>
        );
      })}
      {error && (
        <p className="text-sm text-destructive" role="alert">
          {t("archiveFailed")}
        </p>
      )}
    </div>
  );
}
