import { useTranslations } from "use-intl";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api";
export function VisitFailure({ error, retry }: { error: unknown; retry?: () => void }) {
  const t = useTranslations("operatorVisits");
  const code = error instanceof ApiError ? error.code : typeof error === "string" ? error : "internal";
  const known = [
    "forbidden",
    "not_found",
    "conflict",
    "validation",
    "validation_failed",
    "file_content_unavailable",
    "file_content_corrupt",
    "storage_unavailable",
    "file_too_large",
    "file_type_not_allowed",
    "file_type_mismatch",
    "file_structure_unsupported",
    "file_encrypted",
    "file_empty",
    "busy",
    "internal",
  ];
  return (
    <Alert variant="destructive">
      <AlertDescription>{t(`errors.${known.includes(code) ? code : "internal"}`)}</AlertDescription>
      {retry && (
        <Button variant="outline" className="mt-2" onClick={retry}>
          {t("reload")}
        </Button>
      )}
    </Alert>
  );
}
