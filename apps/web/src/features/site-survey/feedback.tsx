import { useTranslations } from "use-intl";
import { EmptyState } from "@/portal/ui/empty-state";
import { ErrorState } from "@/portal/ui/error-state";
import { ApiError } from "@/lib/api";

const problems: Record<string, string> = {
  forbidden: "forbidden",
  not_found: "notFound",
  validation: "validation",
  conflict: "changed",
  validation_failed: "validation",
  busy: "busy",
  site_survey_report_required: "reportRequired",
  site_survey_report_unavailable: "fileInvalid",
  site_survey_request_requires_verified: "verifiedRequired",
  file_invalid: "fileInvalid",
  file_content_unavailable: "fileUnavailable",
  file_content_corrupt: "fileCorrupt",
  file_too_large: "fileTooLarge",
  file_type_not_allowed: "fileType",
  file_type_mismatch: "fileType",
  file_structure_unsupported: "fileStructure",
  file_encrypted: "fileEncrypted",
  file_too_complex: "fileComplex",
  file_has_attachments: "fileAttachments",
  upload_parallel_limit: "uploadBusy",
  upload_busy: "uploadBusy",
  storage_unavailable: "storage",
};
export function SurveyFailure({
  error,
  retry,
  context = "record",
}: {
  error: unknown;
  retry?: () => void;
  context?: "record" | "operation";
}) {
  const t = useTranslations("siteSurvey");
  const key =
    error instanceof ApiError
      ? error.code === "conflict" && context === "operation"
        ? "operationConflict"
        : (problems[error.code] ?? "internal")
      : error === "invalid_filters"
        ? "invalidFilters"
        : error === "validation"
          ? "validation"
          : "internal";
  // Ошибка — `F.errorState` прототипа (ui.js): значок, сообщение и «Повторить», если повтор возможен.
  return retry ? (
    <ErrorState title={t(`errors.${key}`)} onRetry={retry} />
  ) : (
    <div className="error-retry" role="alert">
      <EmptyState icon="warning-circle" title={t(`errors.${key}`)} />
    </div>
  );
}
