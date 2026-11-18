import type { CooperationReviewMark, CooperationDecision as DecisionInput } from "@imbc/contracts";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { useBeforeUnload, useBlocker } from "react-router";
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
import { UnsavedDialog } from "@/features/profile/unsaved-dialog";
import { ApiError } from "@/lib/api";
import { CooperationRecord } from "./record";
import { CooperationFailure } from "./feedback";
export function CooperationDecision({
  row,
  canDecide,
  blocked,
  error,
  save,
  reload,
  close,
  focus,
  openHistory,
}: {
  row: CooperationReviewMark;
  canDecide: boolean;
  blocked: boolean;
  error: unknown;
  save: (body: DecisionInput, key: string) => Promise<void>;
  reload: () => Promise<void>;
  close: () => void;
  focus: RefObject<HTMLButtonElement | null>;
  openHistory: () => void;
}) {
  const t = useTranslations("operatorCooperation"),
    [outcome, setOutcome] = useState<"validated" | "rejected" | null>(null),
    [pending, setPending] = useState(false),
    [failure, setFailure] = useState<unknown>(null),
    [needsReload, setNeedsReload] = useState(false),
    [confirm, setConfirm] = useState(false);
  const [intent, setIntent] = useState<{ body: DecisionInput; key: string } | null>(null);
  const busy = useRef(false),
    mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const dirty = outcome !== null || pending || intent !== null,
    blocker = useBlocker(
      ({ currentLocation, nextLocation }) =>
        dirty && (currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search),
    );
  useBeforeUnload(
    useCallback(
      (e) => {
        if (dirty) {
          e.preventDefault();
          e.returnValue = "";
        }
      },
      [dirty],
    ),
  );
  const requestClose = () => {
    if (busy.current) return;
    if (dirty) setConfirm(true);
    else close();
  };
  async function submit() {
    if (!outcome || !canDecide || blocked || busy.current || needsReload) return;
    const operation = intent ?? {
      body: { requestId: row.requestId, decision: outcome, expectedDecision: row.decision, expectedDecidedAt: row.decidedAt },
      key: crypto.randomUUID(),
    };
    setIntent(operation);
    busy.current = true;
    setPending(true);
    setFailure(null);
    try {
      await save(operation.body, operation.key);
      if (mounted.current) {
        setIntent(null);
        setOutcome(null);
      }
    } catch (e) {
      if (mounted.current) {
        setFailure(e);
        if (e instanceof ApiError && e.status < 500) {
          setIntent(null);
          if (e.code === "conflict") setNeedsReload(true);
        }
      }
    } finally {
      busy.current = false;
      if (mounted.current) setPending(false);
    }
  }
  async function recover() {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    try {
      await reload();
      if (mounted.current) {
        setFailure(null);
        setNeedsReload(false);
        if (needsReload) setIntent(null);
      }
    } catch (e) {
      if (mounted.current) setFailure(e);
    } finally {
      busy.current = false;
      if (mounted.current) setPending(false);
    }
  }
  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) requestClose();
        }}
      >
        <DialogContent
          showCloseButton={false}
          finalFocus={focus}
          className="grid max-h-[90dvh] min-w-0 grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-xl"
        >
          <DialogHeader>
            <DialogTitle>{t("details")}</DialogTitle>
            <DialogDescription>{t("staffHint")}</DialogDescription>
          </DialogHeader>
          {blocked ? (
            <CooperationFailure error={error} retry={() => void recover()} />
          ) : (
            <div className="min-w-0 space-y-4">
              <CooperationRecord row={row} />
              {canDecide && (
                <fieldset disabled={pending || intent !== null || needsReload} className="space-y-2">
                  <legend className="text-sm font-medium">{t("decision")}</legend>
                  <div className="flex flex-wrap gap-2">
                    {(["validated", "rejected"] as const).map((value) => (
                      <Button
                        type="button"
                        key={value}
                        aria-pressed={outcome === value}
                        variant={outcome === value ? "default" : "outline"}
                        onClick={() => setOutcome(value)}
                      >
                        {t(`states.${value}`)}
                      </Button>
                    ))}
                  </div>
                </fieldset>
              )}
              {failure !== null && <CooperationFailure error={failure} />}{" "}
              {needsReload && (
                <Button variant="outline" disabled={pending} onClick={() => void recover()}>
                  {t("reloadKeep")}
                </Button>
              )}
              {intent && !pending && <p role="status">{t("retryHint")}</p>}
              <Button variant="outline" disabled={pending || dirty} onClick={openHistory}>
                {t("history")}
              </Button>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={pending} onClick={requestClose}>
              {t("close")}
            </Button>
            {canDecide && !blocked && (
              <Button disabled={!outcome || pending || needsReload} onClick={() => void submit()}>
                {t(pending ? "saving" : intent ? "retryIntent" : "saveDecision")}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <UnsavedDialog
        open={confirm || blocker.state === "blocked"}
        stay={() => {
          setConfirm(false);
          if (blocker.state === "blocked") blocker.reset();
        }}
        leave={() => {
          close();
          if (blocker.state === "blocked") blocker.proceed();
        }}
      />
    </>
  );
}
