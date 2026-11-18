import { ALLOWED_FILE_TYPES, MAX_FILE_BYTES, profileUploadSchema, type ProfileFile } from "@imbc/contracts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";
import { useFormat } from "@/i18n/format";
import { api, ApiError } from "@/lib/api";
import { diligencePath } from "./api";
import { DiligenceFailure } from "./feedback";
import { DiligenceReport } from "./record";
import { hasFileContent } from "@/features/profile/file-capabilities";
import { diligenceAuthorityLost } from "./scope";

export type DiligencePurpose = "due_diligence_report" | "enhanced_due_diligence_report";
export function DiligenceReportUpload({
  profileId,
  actorId,
  purpose,
  existingId,
  retained,
  disabled,
  onChange,
  onBlocked,
  authorityLost,
}: {
  profileId: string;
  actorId: string;
  purpose: DiligencePurpose;
  existingId: string | null;
  retained: ProfileFile | null;
  disabled: boolean;
  onChange: (fileId: string | null) => void;
  onBlocked: (blocked: boolean) => void;
  authorityLost: (error: unknown) => void;
}) {
  const t = useTranslations("diligence"),
    format = useFormat();
  const [candidate, setCandidate] = useState<ProfileFile | null>(null),
    [uploading, setUploading] = useState(false),
    [failure, setFailure] = useState<unknown>(null);
  const mounted = useRef(true),
    input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const current = useRef({ profileId, actorId, disabled, onChange, authorityLost });
  useLayoutEffect(() => {
    current.current = { profileId, actorId, disabled, onChange, authorityLost };
  });
  const file = candidate?.fileId === existingId ? candidate : retained?.fileId === existingId ? retained : null;
  const blocked = uploading || (existingId !== null && !hasFileContent(file));
  useEffect(() => {
    onBlocked(blocked);
  }, [blocked, onBlocked]);
  async function upload(selected: File | undefined) {
    if (!selected || disabled || uploading) return;
    if (selected.size > MAX_FILE_BYTES) {
      setFailure(new ApiError(413, "file_too_large", ""));
      return;
    }
    const extension = selected.name.split(".").at(-1)?.toLowerCase();
    if (![...Object.values(ALLOWED_FILE_TYPES), "jpeg"].includes(extension ?? "")) {
      setFailure(new ApiError(415, "file_type_not_allowed", ""));
      return;
    }
    setUploading(true);
    setFailure(null);
    try {
      const body = new FormData();
      body.append("file", selected);
      const { upload } = profileUploadSchema.parse(
        await api(`${diligencePath(profileId)}/files/${purpose}`, { method: "POST", body }),
      );
      if (
        mounted.current &&
        !current.current.disabled &&
        current.current.profileId === profileId &&
        current.current.actorId === actorId
      ) {
        setCandidate(upload);
        current.current.onChange(upload.fileId);
      }
    } catch (error) {
      if (mounted.current && current.current.profileId === profileId && current.current.actorId === actorId) {
        setFailure(error);
        if (diligenceAuthorityLost(error)) current.current.authorityLost(error);
      }
    } finally {
      if (mounted.current) setUploading(false);
      if (input.current) input.current.value = "";
    }
  }
  return (
    <section className="min-w-0 space-y-3 rounded-lg border p-3" aria-label={t("report")}>
      <p className="text-xs text-muted-foreground">{t("uploadHint", { size: format.number(25) })}</p>
      {file ? (
        <DiligenceReport file={file} label={t(purpose === "due_diligence_report" ? "report" : "enhancedReport")} />
      ) : (
        <p className="text-sm text-muted-foreground">{existingId ? t("fileUnavailable") : t("noReport")}</p>
      )}
      <input
        ref={input}
        type="file"
        className="sr-only"
        aria-label={t("chooseReport")}
        accept={[...Object.values(ALLOWED_FILE_TYPES).map((extension) => `.${extension}`), ".jpeg"].join(",")}
        disabled={disabled || uploading}
        onChange={(event) => void upload(event.target.files?.[0])}
      />
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled || uploading}
          onClick={() => input.current?.click()}
        >
          {uploading ? t("uploading") : existingId ? t("replaceReport") : t("uploadReport")}
        </Button>
        {existingId && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={disabled || uploading}
            onClick={() => {
              setCandidate(null);
              onChange(null);
              setFailure(null);
            }}
          >
            {t("removeReport")}
          </Button>
        )}
      </div>
      {failure !== null && <DiligenceFailure error={failure} />}
      {blocked && !uploading && (
        <p role="status" className="text-sm text-muted-foreground">
          {t("fileUnavailable")}
        </p>
      )}
    </section>
  );
}
