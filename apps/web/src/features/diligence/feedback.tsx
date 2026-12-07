import { useTranslations } from "use-intl";
import { EmptyState } from "@/portal/ui/empty-state";
import { ErrorState } from "@/portal/ui/error-state";
import { ApiError } from "@/lib/api";

const problems: Record<string, string> = {
  forbidden: "forbidden",
  not_found: "notFound",
  diligence_changed: "changed",
  diligence_missing: "missing",
  bin_missing: "binMissing",
  adata_scope_conflict: "adataScopeConflict",
  file_invalid: "fileInvalid",
  file_content_unavailable: "fileUnavailable",
  file_content_corrupt: "fileCorrupt",
  validation: "validation",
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
  diligence_report_invalid: "fileInvalid",
};
export function DiligenceFailure({ error, retry }: { error: unknown; retry?: () => void }) {
  const t = useTranslations("diligence");
  const code =
    error instanceof ApiError
      ? (problems[error.code] ?? "internal")
      : error === "validation"
        ? "validation"
        : "internal";
  // Ошибка — `F.errorState` прототипа (ui.js): значок, сообщение и «Повторить», если повтор возможен.
  return retry ? (
    <ErrorState title={t(`errors.${code}`)} onRetry={retry} />
  ) : (
    <div className="error-retry" role="alert">
      <EmptyState icon="warning-circle" title={t(`errors.${code}`)} />
    </div>
  );
}
