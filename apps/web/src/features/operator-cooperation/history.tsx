import type { CooperationHistory } from "@imbc/contracts";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useState, type RefObject } from "react";
import { useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { useFormat } from "@/i18n/format";
import { CooperationRecord } from "./record";
import { CooperationFailure } from "./feedback";
export function CooperationHistory({
  profileId,
  id,
  blocked,
  error,
  reload,
  close,
  focus,
  read,
}: {
  profileId: string;
  id: string;
  blocked: boolean;
  error: unknown;
  reload: () => Promise<void>;
  close: () => void;
  focus: RefObject<HTMLButtonElement | null>;
  read: (beforeId: string | null, signal: AbortSignal) => Promise<CooperationHistory>;
}) {
  const t = useTranslations("operatorCooperation"),
    format = useFormat(),
    [lifetime] = useState(() => crypto.randomUUID());
  const history = useInfiniteQuery({
    queryKey: ["operator-cooperation-history", profileId, id, lifetime],
    enabled: !blocked,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => read(pageParam, signal),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <DialogContent
        showCloseButton={false}
        finalFocus={focus}
        className="max-h-[90dvh] min-w-0 grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-2xl"
      >
        <DialogHeader>
          <DialogTitle>{t("history")}</DialogTitle>
          <DialogDescription>{t("historyHint")}</DialogDescription>
        </DialogHeader>
        {blocked ? (
          <CooperationFailure error={error} retry={() => void reload().catch(() => {})} />
        ) : history.isError ? (
          <CooperationFailure error={history.error} retry={() => void reload().catch(() => {})} />
        ) : (
          <div className="min-w-0 space-y-4">
            {history.isPending && <p role="status">{t("loading")}</p>}
            {history.data?.pages
              .flatMap((page) => page.items)
              .map((entry) => (
                <article className="min-w-0 space-y-3 rounded-lg border p-3" key={entry.id}>
                  <h3 className="font-medium">
                    {t(entry.action === "works_with.requested" ? "created" : "decided")} · {format.dateTime(entry.at)}{" "}
                    · {entry.actorName ?? t("unknownAuthor")}
                  </h3>
                  {entry.before && (
                    <details>
                      <summary>{t("before")}</summary>
                      <CooperationRecord row={entry.before} />
                    </details>
                  )}
                  <details open>
                    <summary>{t("after")}</summary>
                    <CooperationRecord row={entry.after} />
                  </details>
                </article>
              ))}
            {history.hasNextPage && (
              <Button
                variant="outline"
                disabled={history.isFetchingNextPage}
                onClick={() => void history.fetchNextPage()}
              >
                {t("more")}
              </Button>
            )}
          </div>
        )}
        <DialogFooter>
          <Button onClick={close}>{t("close")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
