import { operatorVisitCreateSchema, type ProfileFile } from "@imbc/contracts";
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
import { Input } from "@/components/ui/input";
import { UnsavedDialog } from "@/features/profile/unsaved-dialog";
import { SurveyReport } from "@/features/site-survey/report";
import { ApiError } from "@/lib/api";
import { VisitFailure } from "./feedback";
export type VisitDraft = { visitedOn: string; fileId: string | null };
export function VisitEditor({
  blocked,
  error,
  save,
  upload,
  reload,
  close,
  focus,
}: {
  blocked: boolean;
  error: unknown;
  save: (body: VisitDraft, key: string) => Promise<void>;
  upload: (file: File) => Promise<ProfileFile>;
  reload: () => Promise<void>;
  close: () => void;
  focus: RefObject<HTMLButtonElement | null>;
}) {
  const t = useTranslations("operatorVisits"),
    [date, setDate] = useState(""),
    [file, setFile] = useState<ProfileFile | null>(null),
    [pending, setPending] = useState(false),
    [failure, setFailure] = useState<unknown>(null),
    [conflict, setConflict] = useState(false),
    [confirm, setConfirm] = useState(false);
  const [intent, setIntent] = useState<{ body: VisitDraft; key: string } | null>(null);
  const busy = useRef(false),
    mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const dirty = date !== "" || file !== null || pending || intent !== null;
  const blocker = useBlocker(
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
    if (busy.current || blocked || conflict) return;
    const parsed = operatorVisitCreateSchema.safeParse(
      intent?.body ?? { visitedOn: date, fileId: file?.fileId ?? null },
    );
    if (!parsed.success) {
      setFailure("validation");
      return;
    }
    const operation = intent ?? { body: parsed.data, key: crypto.randomUUID() };
    setIntent(operation);
    busy.current = true;
    setPending(true);
    setFailure(null);
    try {
      await save(operation.body, operation.key);
    } catch (e) {
      if (mounted.current) {
        setFailure(e);
        if (e instanceof ApiError && e.code === "conflict") setConflict(true);
        else if (e instanceof ApiError && e.status < 500) setIntent(null);
      }
    } finally {
      busy.current = false;
      if (mounted.current) setPending(false);
    }
  }
  async function choose(f: File) {
    if (busy.current || blocked || intent) return;
    busy.current = true;
    setPending(true);
    setFailure(null);
    try {
      const next = await upload(f);
      if (mounted.current) setFile(next);
    } catch (e) {
      if (mounted.current) setFailure(e);
    } finally {
      busy.current = false;
      if (mounted.current) setPending(false);
    }
  }
  async function recover(reset = false) {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    try {
      await reload();
      if (mounted.current) {
        setFailure(null);
        if (reset) {
          setIntent(null);
          setConflict(false);
        }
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
            <DialogTitle>{t("create")}</DialogTitle>
            <DialogDescription>{t("immutable")}</DialogDescription>
          </DialogHeader>
          {blocked ? (
            <VisitFailure error={error} retry={() => void recover()} />
          ) : (
            <form
              id="operator-visit-form"
              className="min-w-0 space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                void submit();
              }}
            >
              <div className="space-y-2">
                <Label htmlFor="operator-visit-date">{t("visitedOn")}</Label>
                <Input
                  type="date"
                  id="operator-visit-date"
                  value={date}
                  disabled={pending || intent !== null}
                  onChange={(e) => setDate(e.target.value)}
                />
              </div>
              <div className="min-w-0 space-y-2">
                <Label htmlFor="operator-visit-file">{t("optionalFile")}</Label>
                <Input
                  id="operator-visit-file"
                  type="file"
                  accept=".pdf,.jpg,.jpeg,.png,.docx,.xlsx"
                  className="min-w-0 w-full"
                  disabled={pending || intent !== null}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (f) void choose(f);
                  }}
                />
                <p className="text-xs text-muted-foreground">{t("fileHint")}</p>
                {file && (
                  <>
                    <SurveyReport file={file} label={t("file")} />
                    <Button
                      type="button"
                      variant="outline"
                      disabled={pending || intent !== null}
                      onClick={() => setFile(null)}
                    >
                      {t("removeFile")}
                    </Button>
                  </>
                )}
              </div>
              {failure !== null && <VisitFailure error={failure} />}{" "}
              {intent && !pending && !conflict && (
                <p role="status" className="text-sm">
                  {t("retryHint")}
                </p>
              )}
              {conflict && (
                <Button type="button" variant="outline" disabled={pending} onClick={() => void recover(true)}>
                  {t("newIntent")}
                </Button>
              )}
            </form>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={pending} onClick={requestClose}>
              {t("cancel")}
            </Button>
            {!blocked && !conflict && (
              <Button type="submit" form="operator-visit-form" disabled={pending || date === ""}>
                {t(pending ? "saving" : intent ? "retryIntent" : "save")}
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
