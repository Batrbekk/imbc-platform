import { useTranslations } from "use-intl";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api";
export function NotesFailure({ error, retry }: { error: unknown; retry?: () => void }) {
  const t = useTranslations("operatorNotes");
  const codes = {
    forbidden: "forbidden",
    bad_origin: "forbidden",
    not_found: "notFound",
    conflict: "changed",
    busy: "busy",
    validation: "validation",
  } as const;
  const key =
    error instanceof ApiError
      ? (codes[error.code as keyof typeof codes] ?? "internal")
      : error === "validation"
        ? "validation"
        : "internal";
  return (
    <Alert variant="destructive">
      <AlertDescription>{t(`errors.${key}`)}</AlertDescription>
      {retry && (
        <Button type="button" variant="outline" className="mt-2" onClick={retry}>
          {t("reload")}
        </Button>
      )}
    </Alert>
  );
}
