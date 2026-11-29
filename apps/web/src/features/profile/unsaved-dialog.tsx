import { useTranslations } from "use-intl";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";

export function UnsavedDialog({
  open,
  stay,
  leave,
  files = false,
}: {
  open: boolean;
  stay: () => void;
  leave: () => void;
  /** MAN-40: the draft holds uploaded files that are not attached to the section yet. */
  files?: boolean;
}) {
  const t = useTranslations("profileEditor");
  return (
    <AlertDialog
      open={open}
      onOpenChange={(value) => {
        if (!value) stay();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("unsavedTitle")}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("unsavedDescription")}
            {files && <> {t("unsavedFiles", { save: t("save") })}</>}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button variant="outline" onClick={stay}>
            {t("stay")}
          </Button>
          <Button variant="destructive" onClick={leave}>
            {t("discard")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
