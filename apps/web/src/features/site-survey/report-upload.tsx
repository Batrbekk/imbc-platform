import {
  CATALOG_DOWNLOAD_CONTEXT_HEADER,
  ALLOWED_FILE_TYPES,
  MAX_FILE_BYTES,
  profileUploadSchema,
  type ProfileFile,
} from "@imbc/contracts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";
import { Icon } from "@/portal/ui/icon";
import { useFormat } from "@/i18n/format";
import { api, ApiError } from "@/lib/api";
import { surveyPath } from "./api";
import { SurveyFailure } from "./feedback";
import { SurveyReport } from "./report";
import { hasFileContent } from "@/features/profile/file-capabilities";
import { surveyAuthorityLost } from "./scope";

/** Completed candidates are usable immediately; retained historical pins never follow a latest upload. */
export function SurveyReportUpload({
  profileId,
  actorId,
  value,
  retained,
  required,
  allowRemove,
  disabled,
  onChange,
  onBlocked,
  onWorking,
  authorityLost,
  pdfOnly = false,
  context,
  domain = "survey",
}: {
  context?: string;
  domain?: "survey" | "agar";
  pdfOnly?: boolean;
  profileId: string;
  actorId: string;
  value: string | null;
  retained: ProfileFile | null;
  required: boolean;
  allowRemove: boolean;
  disabled: boolean;
  onChange: (id: string | null) => void;
  onBlocked: (blocked: boolean) => void;
  onWorking: (working: boolean) => void;
  authorityLost: (error: unknown) => void;
}) {
  const t = useTranslations("siteSurvey"),
    formats = useTranslations("smeField"),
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
  const selectedCandidate = candidate?.fileId === value;
  const file = selectedCandidate ? candidate : retained?.fileId === value ? retained : null;
  const clean = hasFileContent(file);
  const blocked = uploading || (required && value === null) || (value !== null && !clean);
  useEffect(() => {
    onBlocked(blocked);
  }, [blocked, onBlocked]);
  useEffect(() => {
    onWorking(uploading);
  }, [uploading, onWorking]);
  async function upload(selected: File | undefined) {
    if (!selected || disabled || uploading) return;
    if (selected.size > MAX_FILE_BYTES) {
      setFailure(new ApiError(413, "file_too_large", ""));
      return;
    }
    const extension = selected.name.split(".").at(-1)?.toLowerCase();
    if (
      pdfOnly
        ? extension !== "pdf" || (!!selected.type && selected.type !== "application/pdf")
        : ![...Object.values(ALLOWED_FILE_TYPES), "jpeg"].includes(extension ?? "")
    ) {
      setFailure(new ApiError(415, "file_type_not_allowed", ""));
      return;
    }
    setUploading(true);
    setFailure(null);
    try {
      const body = new FormData();
      body.append("file", selected);
      const response = profileUploadSchema.parse(
        await api(domain === "survey" ? `${surveyPath(profileId)}/files` : `/v1/profiles/${profileId}/agar-cdp/files`, {
          method: "POST",
          body,
          headers: context ? { [CATALOG_DOWNLOAD_CONTEXT_HEADER]: context } : undefined,
        }),
      );
      if (
        mounted.current &&
        !current.current.disabled &&
        current.current.profileId === profileId &&
        current.current.actorId === actorId
      ) {
        setCandidate(response.upload);
        current.current.onChange(response.upload.fileId);
      }
    } catch (error) {
      if (mounted.current && current.current.profileId === profileId && current.current.actorId === actorId) {
        setFailure(error);
        if (surveyAuthorityLost(error)) current.current.authorityLost(error);
      }
    } finally {
      if (mounted.current) setUploading(false);
      if (input.current) input.current.value = "";
    }
  }
  if (pdfOnly)
    return (
      <div className="field-review-upload">
        {candidate && value === candidate.fileId ? (
          <div className="field-review-file">
            <span>{candidate.originalName ?? formats("report")}</span>
            <Button
              type="button" variant="destructive" size="icon"
              aria-label={formats("remove")} title={formats("remove")}
              disabled={disabled || uploading}
              onClick={() => {
                setCandidate(null);
                onChange(null);
              }}
            >
              <Icon name="trash" />
            </Button>
          </div>
        ) : (
          <label className="field-review-upload-box" title={formats("pdfLimit", { size: format.number(25) })}>
            <Icon name="upload-simple" />
            <span>{uploading ? t("uploading") : formats("attach")}</span>
            <input
              id="fr-report"
              type="file"
              aria-label={formats("report")}
              accept=".pdf,application/pdf"
              disabled={disabled || uploading}
              onChange={(e) => void upload(e.currentTarget.files?.[0])}
            />
          </label>
        )}
        {failure !== null && <SurveyFailure error={failure} />}
      </div>
    );
  return (
    <section className="min-w-0 space-y-3" aria-label={t("uploadReport")}>
      <SurveyReport file={file} label={t("report")} />
      <p className="text-xs text-muted-foreground">{t("uploadHint", { size: format.number(25) })}</p>
      <input
        ref={input}
        type="file"
        className="sr-only"
        aria-label={t("chooseReport")}
        disabled={disabled || uploading}
        accept={[...Object.values(ALLOWED_FILE_TYPES).map((extension) => `.${extension}`), ".jpeg"].join(",")}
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
          {uploading ? t("uploading") : value ? t("replaceReport") : t("uploadReport")}
        </Button>
        {candidate && retained && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled || uploading}
            onClick={() => {
              setCandidate(null);
              setFailure(null);
              onChange(retained.fileId);
            }}
          >
            {t("keepSavedReport")}
          </Button>
        )}
        {allowRemove && value && (
          <Button
            type="button"
            variant="destructive"
            size="sm"
            disabled={disabled || uploading}
            onClick={() => {
              setCandidate(null);
              setFailure(null);
              onChange(null);
            }}
          >
            <Icon name="trash" /> {t("removeReport")}
          </Button>
        )}
      </div>
      {required && value === null && (
        <p role="status" className="text-sm text-muted-foreground">
          {t("reportRequired")}
        </p>
      )}
      {value !== null && !clean && !uploading && (
        <p role="status" className="text-sm text-muted-foreground">
          {t("fileUnavailable")}
        </p>
      )}
      {failure !== null && <SurveyFailure error={failure} />}
    </section>
  );
}
