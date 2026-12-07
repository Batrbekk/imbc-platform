import { useTranslations } from "use-intl";
import { ApiError } from "@/lib/api";
import { EmptyState } from "@/portal/ui/empty-state";
import { ErrorState } from "@/portal/ui/error-state";
export function RecordsFailure({ error, retry }: { error: unknown; retry?: () => void }) {
  const t = useTranslations("imbcRecords");
  const known = {
    forbidden: "forbidden",
    bad_origin: "forbidden",
    not_found: "notFound",
    conflict: "changed",
    busy: "busy",
    reference_invalid: "reference",
    history_retained: "historyRetained",
    validation: "validation",
  } as const;
  const key =
    error instanceof ApiError
      ? (known[error.code as keyof typeof known] ?? "internal")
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
