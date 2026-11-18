import { useTranslations } from "use-intl";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api";
export function Failure({ error, retry }: { error: unknown; retry?: () => void }) {
  const t = useTranslations("agarCdp");
  const code = error instanceof ApiError ? error.code : "loadError";
  const key =
    code === "agar_cdp_request_required"
      ? "requestRequired"
      : code === "agar_cdp_report_unavailable"
        ? "reportUnavailable"
        : code === "agar_cdp_record_exists"
          ? "alreadyExists"
          : error instanceof ApiError && error.status === 409
            ? "conflict"
            : error instanceof ApiError && [401, 403, 404].includes(error.status)
              ? "accessLost"
              : code === "validation"
                ? "validation"
                : "loadError";
  return (
    <Alert variant="destructive">
      <AlertDescription>{t(key)}</AlertDescription>
      {retry && (
        <Button variant="outline" size="sm" onClick={retry}>
          {t("retry")}
        </Button>
      )}
    </Alert>
  );
}
