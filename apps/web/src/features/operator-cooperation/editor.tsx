import type { CooperationOwnMark, CooperationRequest } from "@imbc/contracts";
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
export function CooperationEditor({
  row,
  canDecide,
  blocked,
  error,
  save,
  reload,
  close,
  focus,
  
}: {
  row: CooperationOwnMark | null;
  canDecide: boolean;
  blocked: boolean;
  error: unknown;
  save: (body: CooperationRequest, key: string) => Promise<void>;
  reload: () => Promise<void>;
  close: () => void;
  focus: RefObject<HTMLButtonElement | null>;
  
}) {
  const t = useTranslations("operatorCooperation"),
    [outcome, setOutcome] = useState<boolean | null>(null),
    [pending, setPending] = useState(false),
    [failure, setFailure] = useState<unknown>(null),
    [needsReload, setNeedsReload] = useState(false),
    [confirm, setConfirm] = useState(false);
  const [intent, setIntent] = useState<{ body: CooperationRequest; key: string } | null>(null);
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
    if (outcome === null || !canDecide || blocked || busy.current || needsReload) return;
    const operation = intent ?? {
      body: { requested: outcome, expectedRequestId: row?.requestId ?? null, expectedUpdatedAt: row?.updatedAt ?? null },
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
            <DialogDescription>{t("operatorHint")}</DialogDescription>
          </DialogHeader>
          {blocked ? (
            <CooperationFailure error={error} retry={() => void recover()} />
          ) : (
            <div className="min-w-0 space-y-4">
              {row && <CooperationRecord row={row} />}
              {canDecide && (
                <fieldset disabled={pending || intent !== null || needsReload} className="space-y-2">
                  <legend className="text-sm font-medium">{t("requested")}</legend>
                  <div className="flex flex-wrap gap-2">
                    {([true, false] as const).map((value) => (
                      <Button
                        type="button"
                        key={String(value)}
                        aria-pressed={outcome === value}
                        variant={outcome === value ? "default" : "outline"}
                        onClick={() => setOutcome(value)}
                      >
                        {t(value ? "yes" : "no")}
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
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={pending} onClick={requestClose}>
              {t("close")}
            </Button>
            {canDecide && !blocked && (
              <Button disabled={outcome === null || pending || needsReload} onClick={() => void submit()}>
                {t(pending ? "saving" : intent ? "retryIntent" : "saveRequest")}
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

export type CooperationDraft = CooperationRequest;
