import { type OperatorNoteRead } from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { useState, type RefObject } from "react";
import { useTranslations } from "use-intl";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useFormat } from "@/i18n/format";
import { readHistory, notesKey, type Actor } from "./api";
import { NoteSnapshot } from "./snapshot";
import { NotesFailure } from "./feedback";
export function NotesHistory({
  profileId,
  note,
  actor,
  lost,
  close,
  focus,
}: {
  profileId: string;
  note: OperatorNoteRead;
  actor: Actor;
  lost: (error: unknown) => void;
  close: () => void;
  focus: RefObject<HTMLButtonElement | null>;
}) {
  const t = useTranslations("operatorNotes"),
    format = useFormat(),
    [cursor, setCursor] = useState<string | undefined>(),
    [previous, setPrevious] = useState<(string | undefined)[]>([]);
  const data = useQuery({
    queryKey: [...notesKey(profileId, actor), "history", note.id, cursor],
    gcTime: 0,
    staleTime: 0,
    retry: false,
    queryFn: async () => {
      try {
        return await readHistory(profileId, note.id, cursor);
      } catch (e) {
        lost(e);
        throw e;
      }
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        showCloseButton={false}
        finalFocus={focus}
        className="grid max-h-[90dvh] min-w-0 grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-2xl"
      >
        <DialogHeader>
          <DialogTitle>{t("history")}</DialogTitle>
          <DialogDescription>{t("historyHint")}</DialogDescription>
        </DialogHeader>
        {data.isPending ? (
          <p role="status">{t("loading")}</p>
        ) : data.isError ? (
          <NotesFailure error={data.error} retry={() => void data.refetch()} />
        ) : (
          data.data && (
            <>
              <div className="min-w-0 space-y-5">
                {data.data.items.map((entry) => (
                  <section key={entry.id} className="min-w-0 space-y-2 rounded border p-3">
                    <p>
                      {t(entry.action === "operator_note.created" ? "created" : "deleted")} ·{" "}
                      {format.dateTime(entry.at)}
                    </p>
                    {entry.before && (
                      <details>
                        <summary>{t("before")}</summary>
                        <NoteSnapshot note={entry.before} />
                      </details>
                    )}
                    <p className="font-medium">{t("after")}</p>
                    <NoteSnapshot note={entry.after} />
                  </section>
                ))}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  disabled={previous.length === 0 || data.isFetching}
                  onClick={() => {
                    setCursor(previous.at(-1));
                    setPrevious(previous.slice(0, -1));
                  }}
                >
                  {t("previous")}
                </Button>
                <Button
                  variant="outline"
                  disabled={!data.data.nextCursor || data.isFetching}
                  onClick={() => {
                    setPrevious([...previous, cursor]);
                    setCursor(data.data!.nextCursor!);
                  }}
                >
                  {t("next")}
                </Button>
              </div>
            </>
          )
        )}
        <Button type="button" variant="outline" className="w-fit" onClick={close}>
          {t("close")}
        </Button>
      </DialogContent>
    </Dialog>
  );
}
