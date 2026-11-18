import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useFormat } from "@/i18n/format";
import { readHistory, rootKey, type Scope } from "./api";
import { Failure } from "./feedback";
import { RecordDetails } from "./details";
import type { Authority } from "./report";
export function RecordHistory({
  scope,
  id,
  identity,
  authority,
  close,
}: {
  scope: Scope;
  id: string;
  identity: string;
  authority: Authority;
  close: () => void;
}) {
  const t = useTranslations("agarCdp"),
    format = useFormat(),
    [cursors, setCursors] = useState<(string | null)[]>([null]);
  const cursor = cursors.at(-1) ?? null;
  const query = useQuery({
    queryKey: [...rootKey(scope.profileId, identity), "history", id, cursor],
    queryFn: async ({ signal }) => {
      try {
        await authority.checkpoint();
        return await readHistory(scope, id, cursor, signal);
      } catch (error) {
        authority.lost(error);
        throw error;
      }
    },
    staleTime: 0,
    gcTime: 0,
    retry: false,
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
        className="max-h-[90dvh] min-w-0 grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-3xl"
      >
        <DialogHeader>
          <DialogTitle>{t("history")}</DialogTitle>
          <DialogDescription>{t("historyHint")}</DialogDescription>
        </DialogHeader>
        {query.isError ? (
          <Failure error={query.error} retry={() => void query.refetch()} />
        ) : query.isPending ? (
          <p role="status">{t("loading")}</p>
        ) : (
          query.data && (
            <>
              {!query.data.items.length && <p>{t("emptyHistory")}</p>}
              {query.data.items.map((entry) => (
                <article key={entry.id} className="min-w-0 space-y-3 rounded-xl border p-3">
                  <h3 className="font-semibold">{t(entry.action === "agar_cdp.requested" ? "requestedHistory" : entry.action === "agar_cdp.created" ? "created" : "updated")}</h3>
                  <p className="text-sm text-muted-foreground">
                    {entry.actorName ?? t("authorAccount", { account: entry.actorId })} · {format.dateTime(entry.at)}
                  </p>
                  <div className="grid min-w-0 gap-4 sm:grid-cols-2">
                    <section>
                      <h4 className="mb-2 font-medium">{t("before")}</h4>
                      {entry.before ? (
                        <RecordDetails row={entry.before} authority={authority} />
                      ) : (
                        <p>{t("notCreated")}</p>
                      )}
                    </section>
                    <section>
                      <h4 className="mb-2 font-medium">{t("after")}</h4>
                      <RecordDetails row={entry.after} authority={authority} />
                    </section>
                  </div>
                </article>
              ))}
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  disabled={cursors.length === 1 || query.isFetching}
                  onClick={() => setCursors((old) => old.slice(0, -1))}
                >
                  {t("newer")}
                </Button>
                <Button
                  variant="outline"
                  disabled={!query.data.nextCursor || query.isFetching}
                  onClick={() => setCursors((old) => [...old, query.data!.nextCursor])}
                >
                  {t("older")}
                </Button>
              </div>
            </>
          )
        )}
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            {t("close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
