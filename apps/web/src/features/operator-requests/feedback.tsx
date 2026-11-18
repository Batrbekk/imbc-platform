import { useTranslations } from "use-intl";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api";

export function RequestsFailure({ error, retry }: { error: unknown; retry?: () => void }) {
  const t = useTranslations("operatorRequests"),
    code = error instanceof ApiError ? (error.status === 401 ? "forbidden" : error.code) : "internal";
  return (
    <Alert variant="destructive">
      <AlertDescription>
        {t(
          "errors." +
            (["forbidden", "not_found", "conflict", "validation", "busy", "internal"].includes(code)
              ? code
              : "internal"),
        )}
      </AlertDescription>
      {retry && (
        <Button className="mt-2" variant="outline" onClick={retry}>
          {t("reload")}
        </Button>
      )}
    </Alert>
  );
}
