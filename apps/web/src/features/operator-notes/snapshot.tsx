import type { OperatorNoteRead } from "@imbc/contracts";
import { useTranslations } from "use-intl";
import { useFormat } from "@/i18n/format";
export function NoteSnapshot({ note }: { note: OperatorNoteRead }) {
  const t = useTranslations("operatorNotes"),
    format = useFormat();
  return (
    <div className="min-w-0 space-y-2">
      <p className="whitespace-pre-wrap wrap-anywhere">{note.body}</p>
      <dl className="grid min-w-0 grid-cols-1 gap-2 text-sm text-muted-foreground sm:grid-cols-2">
        <div>
          <dt>{t("author")}</dt>
          <dd className="wrap-anywhere">{note.authorName ?? t("unknownAuthor")}</dd>
        </div>
        <div>
          <dt>{t("organization")}</dt>
          <dd className="wrap-anywhere">{note.operatorOrganizationName}</dd>
        </div>
        <div>
          <dt>{t("createdAt")}</dt>
          <dd>{format.dateTime(note.createdAt)}</dd>
        </div>
        {note.deletedAt && (
          <div>
            <dt>{t("deletedAt")}</dt>
            <dd>{format.dateTime(note.deletedAt)}</dd>
          </div>
        )}
      </dl>
    </div>
  );
}
