import { ALLOWED_FILE_TYPES, MAX_FILE_BYTES, type ProfileFile } from "@imbc/contracts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";
import { useFormat } from "@/i18n/format";
import { canDownloadFile, hasFileContent } from "@/features/profile/file-capabilities";
import { ApiError } from "@/lib/api";
import { leaveApp } from "@/lib/leave-app";
import { uploadReport } from "./api";
import { Failure } from "./feedback";
export type Authority = {
  checkpoint: () => Promise<unknown>;
  current: (epoch?: number) => boolean;
  epoch: () => number;
  lost: (error: unknown) => void;
};
export function Report({ file, authority }: { file: ProfileFile | null; authority?: Authority }) {
  const t = useTranslations("agarCdp"),
    format = useFormat();
  const [error, setError] = useState<unknown>(null),
    [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  if (!file) return <p className="text-sm text-muted-foreground">{t("noReport")}</p>;
  const href = `/api/v1/files/${file.fileId}/content?version=${file.versionNumber}`;
  async function download(event: React.MouseEvent<HTMLAnchorElement>) {
    if (!authority) return;
    event.preventDefault();
    if (busy) return;
    const ticket = authority.epoch();
    setBusy(true);
    setError(null);
    try {
      await authority.checkpoint();
      if (!alive.current || !authority.current(ticket)) return;
      // The BFF HEAD performs the same exact-version authorization and bounded content check as GET.
      const response = await fetch(href, { method: "HEAD", credentials: "same-origin", cache: "no-store" });
      if (!response.ok)
        throw new ApiError(response.status, response.status === 409 ? "file_content_unavailable" : "forbidden", "");
      if (alive.current && authority.current(ticket)) leaveApp(href);
    } catch (failure) {
      if (alive.current) {
        setError(failure);
        authority.lost(failure);
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  return (
    <section className="min-w-0 space-y-1 text-sm" aria-label={t("report")}>
      <p className="break-words font-medium">{file.originalName ?? t("unknownFile")}</p>
      <p className="text-muted-foreground">
        {file.versionNumber === null
          ? t("unresolvedVersion")
          : t("version", { value: format.number(file.versionNumber) })}
        {file.byteSize !== null && ` · ${format.number(file.byteSize)} ${t("bytes")}`}
        {file.uploadedAt && ` · ${format.dateTime(file.uploadedAt)}`}
      </p>
      {canDownloadFile(file) ? (
        <a
          className="underline underline-offset-4"
          href={href}
          aria-disabled={busy}
          onClick={(event) => void download(event)}
        >
          {t(busy ? "checkingDownload" : "download")}
        </a>
      ) : (
        <p className="text-muted-foreground">{t(file.contentAvailable ? "privateCandidate" : "fileUnavailable")}</p>
      )}
      {error !== null && <Failure error={error} />}
    </section>
  );
}
export function ReportUpload({
  profileId,
  value,
  retained,
  disabled,
  authority,
  change,
  working,
}: {
  profileId: string;
  value: string | null;
  retained: ProfileFile | null;
  disabled: boolean;
  authority: Authority;
  change: (fileId: string | null) => void;
  working: (value: boolean) => void;
}) {
  const t = useTranslations("agarCdp"),
    format = useFormat(),
    input = useRef<HTMLInputElement>(null);
  const [candidate, setCandidate] = useState<ProfileFile | null>(null),
    [uploading, setUploading] = useState(false),
    [failure, setFailure] = useState<unknown>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const file = retained?.fileId === value ? retained : candidate?.fileId === value ? candidate : null;
  const latest = useRef({ disabled, authority, change });
  useLayoutEffect(() => {
    latest.current = { disabled, authority, change };
  });
  async function upload(selected?: File) {
    if (!selected || latest.current.disabled || uploading) return;
    if (!selected.size || selected.size > MAX_FILE_BYTES) {
      setFailure(new ApiError(413, "file_too_large", ""));
      return;
    }
    const extension = selected.name.split(".").at(-1)?.toLowerCase();
    if (![...Object.values(ALLOWED_FILE_TYPES), "jpeg"].includes(extension ?? "")) {
      setFailure(new ApiError(415, "file_type_not_allowed", ""));
      return;
    }
    const ticket = authority.epoch();
    setUploading(true);
    working(true);
    setFailure(null);
    try {
      await authority.checkpoint();
      if (!alive.current || !latest.current.authority.current(ticket)) return;
      const uploaded = await uploadReport(profileId, selected);
      if (alive.current && latest.current.authority.current(ticket)) {
        if (!hasFileContent(uploaded)) throw new ApiError(503, "invalid_response", "");
        setCandidate(uploaded);
        latest.current.change(uploaded.fileId);
      }
    } catch (error) {
      if (alive.current && latest.current.authority.current(ticket)) {
        setFailure(error);
        latest.current.authority.lost(error);
      }
    } finally {
      if (alive.current) {
        setUploading(false);
        working(false);
      }
      if (input.current) input.current.value = "";
    }
  }
  return (
    <section className="min-w-0 space-y-3" aria-label={t("report")}>
      <Report file={file} authority={authority} />
      <p className="text-xs text-muted-foreground">{t("uploadHint", { size: format.number(25) })}</p>
      <input
        type="file"
        ref={input}
        aria-label={t("chooseReport")}
        className="sr-only"
        disabled={disabled || uploading}
        accept={[...Object.values(ALLOWED_FILE_TYPES).map((extension) => `.${extension}`), ".jpeg"].join(",")}
        onChange={(event) => void upload(event.target.files?.[0])}
      />
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" disabled={disabled || uploading} onClick={() => input.current?.click()}>
          {t(uploading ? "uploading" : value ? "replaceReport" : "uploadReport")}
        </Button>
        {retained && value !== retained.fileId && (
          <Button
            type="button"
            variant="outline"
            disabled={disabled || uploading}
            onClick={() => {
              setCandidate(null);
              setFailure(null);
              change(retained.fileId);
            }}
          >
            {t("keepReport")}
          </Button>
        )}
        {value && (
          <Button
            type="button"
            variant="ghost"
            disabled={disabled || uploading}
            onClick={() => {
              setCandidate(null);
              setFailure(null);
              change(null);
            }}
          >
            {t("removeReport")}
          </Button>
        )}
      </div>
      {value === retained?.fileId && !hasFileContent(retained) && (
        <p className="text-sm text-muted-foreground">{t("retainedMissing")}</p>
      )}
      {failure !== null && <Failure error={failure} />}
    </section>
  );
}
