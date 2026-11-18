import { useTranslations } from "use-intl";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api";
export function CooperationFailure({ error, retry }: { error: unknown; retry?: () => void }) {
  const t = useTranslations("operatorCooperation");
  const code = error instanceof ApiError ? error.status === 401 ? "forbidden" : error.code : typeof error === "string" ? error : "internal";
  const known = [
    "forbidden",
    "not_found",
    "conflict",
    "validation",
    "validation_failed",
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
