import { useTranslations } from "use-intl";
import { ApiError } from "@/lib/api";
import { ErrorState } from "@/portal/ui/error-state";

const problems: Record<string, string> = {
  forbidden: "forbidden",
  not_found: "notFound",
  assignment_changed: "changed",
  review_incomplete: "incomplete",
  review_expert_unavailable: "expertUnavailable",
  section_decision_changed: "changed",
  review_decision_changed: "changed",
  review_section_changed: "changed",
  review_items_incomplete: "itemsIncomplete",
  review_subject_not_found: "subjectInvalid",
  review_section_not_required: "sectionNotRequired",
  review_not_opened: "notOpened",
  submission_file_unavailable: "fileUnavailable",
  submission_graph_invalid: "graphInvalid",
  busy: "busy",
  validation: "validation",
  file_content_unavailable: "fileUnavailable",
  file_content_corrupt: "fileCorrupt",
  storage_unavailable: "storage",
  file_invalid: "fileInvalid",
};
/**
 * Ошибки проверки — элементы кабинета (сверка 06.12.2026): с повтором — `ErrorState` прототипа, без повтора — строка
 * ошибки под действием, как `field-review-error` в js/sme-field-review.js.
 */
export function ReviewFailure({ error, retry }: { error: unknown; retry?: () => void }) {
  const t = useTranslations("reviewWorkflow");
  const key =
    error instanceof ApiError
      ? (problems[error.code] ?? "internal")
      : error === "validation"
        ? "validation"
        : "internal";
  return retry ? (
    <ErrorState title={t(`errors.${key}`)} onRetry={retry} />
  ) : (
    <p className="review-failure" role="alert">
      {t(`errors.${key}`)}
    </p>
  );
}
