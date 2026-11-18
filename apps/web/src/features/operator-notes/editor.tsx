import { operatorNoteBodySchema, type OperatorNoteRead } from "@imbc/contracts";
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
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { UnsavedDialog } from "@/features/profile/unsaved-dialog";
import { ApiError } from "@/lib/api";
import { NotesFailure } from "./feedback";
import { NoteSnapshot } from "./snapshot";
export function NoteEditor({
  note,
  blocked,
  blockError,
  reload,
  save,
  close,
  focus,
}: {
  note: OperatorNoteRead | null;
  blocked: boolean;
  blockError?: unknown;
  reload: () => Promise<void>;
  save: (body: string, key: string) => Promise<void>;
  close: () => void;
  focus: RefObject<HTMLButtonElement | null>;
}) {
  const t = useTranslations("operatorNotes"),
    [body, setBody] = useState(""),
    [pending, setPending] = useState(false),
    [failure, setFailure] = useState<unknown>(null),
    [uncertain, setUncertain] = useState(false),
    [changed, setChanged] = useState(false),
    [confirm, setConfirm] = useState(false);
  const intent = useRef<{ body: string; key: string } | null>(null),
    busy = useRef(false),
    mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const dirty = body !== "" || pending || uncertain,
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
  function requestClose() {
    if (busy.current) return;
    if (dirty) setConfirm(true);
    else close();
  }
  async function submit() {
    if (busy.current || blocked || changed) return;
    const parsed = operatorNoteBodySchema.safeParse(intent.current?.body ?? (note ? note.body : body));
    if (!parsed.success) {
      setFailure("validation");
      return;
    }
    intent.current ??= { body: parsed.data, key: crypto.randomUUID() };
    busy.current = true;
    setPending(true);
    setFailure(null);
    try {
      await save(intent.current.body, intent.current.key);
    } catch (error) {
      if (!mounted.current) return;
      setFailure(error);
      if (error instanceof ApiError && error.status < 500) {
        setUncertain(false);
        if (error.code === "conflict") setChanged(true);
        else intent.current = null;
      } else setUncertain(true);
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
      if (mounted.current) setFailure(null);
    } catch (error) {
      if (mounted.current) setFailure(error);
    } finally {
      busy.current = false;
      if (mounted.current) setPending(false);
    }
  }
  async function restart() {
    await recover();
    if (mounted.current && !blocked) {
      intent.current = null;
      setUncertain(false);
      setChanged(false);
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
            <DialogTitle>{t(note ? "deleteTitle" : "createTitle")}</DialogTitle>
            <DialogDescription>{t(note ? "deleteHint" : "immutableHint")}</DialogDescription>
          </DialogHeader>
          {blocked ? (
            <NotesFailure error={blockError ?? new ApiError(503, "busy", "")} retry={() => void recover()} />
          ) : (
            <div className="min-w-0 space-y-4">
              {note ? (
                <NoteSnapshot note={note} />
              ) : (
                <div className="min-w-0 space-y-2">
                  <Label htmlFor="operator-note-body">{t("body")}</Label>
                  <Textarea
                    id="operator-note-body"
                    className="min-w-0 w-full min-h-32"
                    value={body}
                    disabled={pending || uncertain}
                    onChange={(e) => setBody(e.target.value)}
                  />
                </div>
              )}
              {failure !== null && <NotesFailure error={failure} />}{" "}
              {uncertain && (
                <p role="status" className="text-sm">
                  {t("uncertain")}
                </p>
              )}
              {changed && <p role="status">{t("changedHint")}</p>}
            </div>
          )}
          <DialogFooter className="flex-wrap">
            <Button type="button" variant="outline" disabled={pending} onClick={requestClose}>
              {t("cancel")}
            </Button>
            {changed && (
              <Button type="button" variant="outline" disabled={pending || blocked} onClick={() => void restart()}>
                {t("newIntent")}
              </Button>
            )}
            {!blocked && !changed && (
              <Button type="button" disabled={pending || (!note && body.trim() === "")} onClick={() => void submit()}>
                {t(pending ? "saving" : uncertain ? "retryIntent" : note ? "delete" : "save")}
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
          setConfirm(false);
          close();
          if (blocker.state === "blocked") blocker.proceed();
        }}
      />
    </>
  );
}
