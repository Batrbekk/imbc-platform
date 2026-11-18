import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { useBeforeUnload, useBlocker } from "react-router";
import { useTranslations } from "use-intl";
import {
  SECTION_KINDS,
  imbcRequestCreateSchema,
  operatorRequestCreateSchema,
  imbcRequestAnswerSchema,
  operatorRequestReplySchema,
} from "@imbc/contracts";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { UnsavedDialog } from "@/features/profile/unsaved-dialog";
import { ApiError } from "@/lib/api";
import { RequestRecord } from "./record";
import { RequestsFailure } from "./feedback";
import type { RequestRow, RequestAudience, RequestFamily } from "./api";
export function RequestEditor({
  family,
  audience,
  row,
  profileId,
  canWrite,
  canReplay,
  blocked,
  error,
  save,
  reload,
  close,
  focus,
}: {
  family: RequestFamily;
  audience: RequestAudience;
  row: RequestRow | null;
  profileId: string | null;
  canWrite: boolean;
  canReplay:boolean;
  blocked: boolean;
  error: unknown;
  save: (body: unknown, key: string, replay?:boolean) => Promise<void>;
  reload: (replaceBaseline?: boolean,replay?:boolean) => Promise<void>;
  close: () => void;
  focus: RefObject<HTMLButtonElement | null>;
}) {
  const t = useTranslations("operatorRequests"),
    [subject, setSubject] = useState(""),
    [text, setText] = useState(""),
    [section, setSection] = useState<string | null>(null),
    [silent, setSilent] = useState(false),
    [pending, setPending] = useState(false),
    [failure, setFailure] = useState<unknown>(null),
    [confirm, setConfirm] = useState(false),
    [needsReload, setNeedsReload] = useState(false),
    [unknownOutcome,setUnknownOutcome]=useState(false),
    [intent, setIntent] = useState<{ body: unknown; key: string } | null>(null);
  const mounted = useRef(true),
    busy = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const dirty = !!(subject || text || section || silent || intent || pending),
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
  function discard() {
    mounted.current = false;
    close();
  }
  function requestClose() {
    if (busy.current) return;
    if (dirty) setConfirm(true);
    else discard();
  }
  async function submit() {
    if (!(canWrite||(intent&&unknownOutcome&&canReplay)) || blocked || busy.current || needsReload) return;
    let op = intent;
    if (!op) {
      const body = row
        ? { reply: silent ? null : text, expectedUpdatedAt: row.updatedAt }
        : family === "imbc"
          ? { subject, message: text, profileId }
          : { sectionKind: section, freeText: text.trim() ? text : null };
      const schema = row
        ? audience === "manufacturer"
          ? operatorRequestReplySchema
          : imbcRequestAnswerSchema
        : family === "imbc"
          ? imbcRequestCreateSchema
          : operatorRequestCreateSchema;
      const parsed = schema.safeParse(body);
      if (!parsed.success) {
        setFailure(new ApiError(400, "validation", ""));
        return;
      }
      op = { body: parsed.data, key: crypto.randomUUID() };
      setIntent(op);
    }
    busy.current = true;
    setPending(true);
    setFailure(null);
    try {
      await save(op.body, op.key,!!(intent&&unknownOutcome));
    } catch (e) {
      if (mounted.current) {
        setFailure(e);
        setUnknownOutcome(!(e instanceof ApiError)||e.status>=500);
        if (e instanceof ApiError && e.status === 409) setNeedsReload(true);
        else if (e instanceof ApiError && e.status === 400) setIntent(null);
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
      await reload(needsReload,!!(intent&&unknownOutcome));
      if (mounted.current) {
        setFailure(null);
        if (needsReload) {
          setNeedsReload(false);
          setIntent(null);
          setUnknownOutcome(false);
        }
      }
    } catch (e) {
      if (mounted.current) setFailure(e);
    } finally {
      busy.current = false;
      if (mounted.current) setPending(false);
    }
  }
  const items = [
    { value: null, label: t("noSection") },
    ...SECTION_KINDS.map((value) => ({ value, label: t("sections." + value) })),
  ];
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
            <DialogTitle>{t(row ? "details" : "create")}</DialogTitle>
            <DialogDescription>
              {t(audience === "manufacturer" ? "anonymousHint" : row ? "oneReplyHint" : "createHint")}
            </DialogDescription>
          </DialogHeader>
          {blocked ? (
            <RequestsFailure error={error} retry={() => void recover()} />
          ) : (
            <div className="min-w-0 space-y-4">
              {row && <RequestRecord row={row} />}
              <fieldset disabled={pending || intent !== null || needsReload} className="min-w-0 space-y-4">
                {(canWrite||(intent&&unknownOutcome&&canReplay)) && (
                  <>
                    {!row && family === "imbc" && (
                      <label className="block space-y-1">
                        {t("subject")}
                        <Input
                          className="min-w-0"
                          value={subject}
                          onChange={(e) => setSubject(e.target.value)}
                          maxLength={256}
                        />
                      </label>
                    )}
                    {!row && family === "manufacturer" && (
                      <label className="block space-y-1">
                        {t("section")}
                        <Select items={items} value={section} onValueChange={(value) => setSection(value)}>
                          <SelectTrigger className="w-full min-w-0">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {items.map((item) => (
                              <SelectItem key={item.value ?? "none"} value={item.value}>
                                {item.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </label>
                    )}
                    {row && audience === "staff" && (
                      <Button variant="outline" aria-pressed={silent} onClick={() => setSilent((v) => !v)}>
                        {t("closeWithoutReply")}
                      </Button>
                    )}
                    {!silent && (
                      <label className="block space-y-1">
                        {t(row ? "reply" : "message")}
                        <Textarea
                          className="min-w-0"
                          value={text}
                          onChange={(e) => setText(e.target.value)}
                          rows={6}
                          maxLength={20000}
                        />
                      </label>
                    )}
                  </>
                )}
              </fieldset>
              {intent && !needsReload && <p role="status">{t("intentRetained")}</p>}
              {failure !== null && <RequestsFailure error={failure} />}
              {needsReload && (
                <Button variant="outline" disabled={pending} onClick={() => void recover()}>
                  {t("reloadKeep")}
                </Button>
              )}
            </div>
          )}
          <DialogFooter className="flex flex-wrap gap-2">
            <Button variant="outline" disabled={pending} onClick={requestClose}>
              {t("close")}
            </Button>
            {(canWrite||(intent&&unknownOutcome&&canReplay)) && (
              <Button disabled={blocked || pending || needsReload} onClick={() => void submit()}>
                {t(pending ? "saving" : intent ? "retryIntent" : row ? "sendReply" : "send")}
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
          discard();
          if (blocker.state === "blocked") blocker.proceed();
        }}
      />
    </>
  );
}
