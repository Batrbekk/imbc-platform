import {
  AGAR_CDP_STATUSES,
  agarCdpExpertCreateSchema,
  agarCdpUpdateSchema,
  type AgarCdpExpertCreate,
  type AgarCdpUpdate,
  type AgarCdpProductOption,
  type AgarCdpRecordView,
} from "@imbc/contracts";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useBeforeUnload, useBlocker } from "react-router";
import { useLocale, useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { UnsavedDialog } from "@/features/profile/unsaved-dialog";
import { useFormat } from "@/i18n/format";
import { ApiError } from "@/lib/api";
import { readOptions, readRecord, saveRecord, type Scope } from "./api";
import { productName, terminal } from "./data";
import { Failure } from "./feedback";
import { RecordDetails } from "./details";
import { ReportUpload, type Authority } from "./report";

type Draft = {
  status: AgarCdpUpdate["status"];
  executionPercent: string;
  comment: string;
  reportFileId: string | null;
};
const fields = (row: AgarCdpRecordView | null): Draft => ({
  status: row?.status ?? "shortlisted",
  executionPercent: row?.executionPercent ?? "",
  comment: row?.comment ?? "",
  reportFileId: row?.reportFileId ?? null,
});
type Intent = { id: string | null; key: string; body: AgarCdpExpertCreate | AgarCdpUpdate };
export function Editor({
  scope,
  product,
  initial,
  blocked,
  authority,
  canEdit,
  close,
  saved,
  activity,
  recover,
}: {
  scope: Scope;
  product: AgarCdpProductOption;
  initial: AgarCdpRecordView | null;
  blocked: boolean;
  authority: Authority;
  canEdit: boolean;
  close: () => void;
  saved: (row: AgarCdpRecordView) => void;
  activity: (value: boolean) => void;
  recover: () => void;
}) {
  const t = useTranslations("agarCdp"),
    locale = useLocale(),
    format = useFormat(),
    id = useId();
  const [base, setBase] = useState(initial),
    [draft, setDraft] = useState(() => fields(initial));
  const [pending, setPending] = useState(false),
    [uploading, setUploading] = useState(false),
    [confirmed, setConfirmed] = useState(false),
    [error, setError] = useState<unknown>(null);
  const [uncertain, setUncertain] = useState(false),
    [conflict, setConflict] = useState(false),
    [confirmClose, setConfirmClose] = useState(false);
  const intent = useRef<Intent | null>(null),
    alive = useRef(true),
    busy = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const dirty = JSON.stringify(draft) !== JSON.stringify(fields(base)),
    navigating = dirty || pending || uploading || uncertain;
  useEffect(() => {
    activity(navigating);
    return () => activity(false);
  }, [activity, navigating]);
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      navigating &&
      (currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search),
  );
  useBeforeUnload(
    useCallback(
      (event) => {
        if (navigating) {
          event.preventDefault();
          event.returnValue = "";
        }
      },
      [navigating],
    ),
  );
  const values = {
    status: draft.status,
    executionPercent: draft.executionPercent === "" ? null : draft.executionPercent,
    comment: draft.comment === "" ? null : draft.comment,
    reportFileId: draft.reportFileId,
  };
  const body = base
    ? { ...values, expectedUpdatedAt: base.updatedAt }
    : { ...values, productLineIdentityId: product.productLineIdentityId };
  const valid = (base ? agarCdpUpdateSchema : agarCdpExpertCreateSchema).safeParse(body).success;
  const frozen = pending || uploading || uncertain || conflict || blocked;
  const statuses = AGAR_CDP_STATUSES.filter((status) => status !== "requested" || base?.requestedByManufacturer);
  const change = (patch: Partial<Draft>) => {
    setDraft((old) => ({ ...old, ...patch }));
    setConfirmed(false);
    setError(null);
    intent.current = null;
  };
  async function submit() {
    if (busy.current || !canEdit || blocked || conflict || uploading || (!uncertain && !valid)) return;
    const ticket = authority.epoch();
    busy.current = true;
    setPending(true);
    setConfirmed(false);
    setError(null);
    let sent = false;
    try {
      await authority.checkpoint();
      if (!alive.current || !authority.current(ticket)) return;
      if (!intent.current)
        intent.current = {
          id: base?.id ?? null,
          key: crypto.randomUUID(),
          body: base ? agarCdpUpdateSchema.parse(body) : agarCdpExpertCreateSchema.parse(body),
        };
      const captured = intent.current;
      sent = true;
      const result = await saveRecord(scope, captured.id, captured.body, captured.key);
      if (!alive.current) return;
      if (!authority.current(ticket)) {
        setUncertain(true);
        return;
      }
      setConfirmed(true);
      setBase(result);
      setDraft(fields(result));
      intent.current = null;
      setUncertain(false);
      setConflict(false);
      saved(result);
    } catch (failure) {
      if (alive.current) {
        setError(failure);
        authority.lost(failure);
        if (failure instanceof ApiError && failure.status === 409) {
          setConflict(true);
          setUncertain(false);
        } else if (sent && (!(failure instanceof ApiError) || failure.status >= 500)) setUncertain(true);
        else if (!terminal(failure)) {
          intent.current = null;
          setUncertain(false);
        }
      }
    } finally {
      busy.current = false;
      if (alive.current) setPending(false);
    }
  }
  async function reload() {
    if (busy.current || uploading) return;
    const ticket = authority.epoch();
    busy.current = true;
    setPending(true);
    setError(null);
    try {
      await authority.checkpoint();
      if (!alive.current || !authority.current(ticket)) return;
      const descriptors = await readOptions(scope, { ids: [product.productLineIdentityId] });
      const descriptor = descriptors.items[0];
      const current = descriptor?.recordId ? await readRecord(scope, descriptor.recordId) : null;
      if (current?.productLineIdentityId && current.productLineIdentityId !== product.productLineIdentityId)
        throw new ApiError(404, "not_found", "");
      if (alive.current && authority.current(ticket)) {
        setBase(current);
        intent.current = null;
        setConflict(false);
        setUncertain(false);
      }
    } catch (failure) {
      if (alive.current) {
        setError(failure);
        authority.lost(failure);
      }
    } finally {
      busy.current = false;
      if (alive.current) setPending(false);
    }
  }
  const requestClose = () => {
    if (pending || uploading) return;
    if (navigating) setConfirmClose(true);
    else close();
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) requestClose();
      }}
    >
      <DialogContent showCloseButton={false} className="agar-work-dialog">
        <DialogHeader className="agar-work-header">
          <div>
            <DialogTitle>{t(base ? "openRecord" : "createRecord")}</DialogTitle>
            <DialogDescription>
              {blocked ? t("editor") : (productName(product, locale) ?? t("removedProduct"))}
            </DialogDescription>
          </div>
          <Button type="button" variant="ghost" size="sm" disabled={pending || uploading} onClick={requestClose}>
            {t("close")}
          </Button>
        </DialogHeader>
        <section className="agar-work-body space-y-4" aria-label={t("editor")}>
          {confirmed && !blocked && (
            <p role="status" className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
              {t("recordSaved")}
            </p>
          )}
          {error !== null && <Failure error={error} />}
          {blocked && (
            <div className="space-y-2">
              <p role="status">{t("draftPreserved")}</p>
              <Button variant="outline" size="sm" onClick={recover}>
                {t("retry")}
              </Button>
            </div>
          )}
          {uncertain && (
            <p role="status" className="text-sm">
              {t("uncertain")}
            </p>
          )}
          {conflict && (
            <p role="status" className="text-sm">
              {t("conflictHint")}
            </p>
          )}
          {!blocked && (
            <>
              <p className="text-sm text-muted-foreground">{t(base?.kind === "cdp" ? "cdpRetained" : "agarNew")}</p>
              {base && (
                <details className="rounded-lg border p-3">
                  <summary>{t("savedVersion")}</summary>
                  <div className="mt-3">
                    <RecordDetails row={base} authority={authority} />
                  </div>
                </details>
              )}
              {canEdit ? (
                <form
                  className="space-y-4"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void submit();
                  }}
                >
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-2">
                      <label id={`${id}-status`}>{t("status")}</label>
                      <Select
                        value={draft.status}
                        disabled={frozen}
                        items={statuses.map((value) => ({ value, label: t(`statuses.${value}`) }))}
                        onValueChange={(value) => {
                          if (value) change({ status: value });
                        }}
                      >
                        <SelectTrigger aria-labelledby={`${id}-status`} className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {statuses.map((value) => (
                            <SelectItem key={value} value={value}>
                              {t(`statuses.${value}`)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-2">
                      <label htmlFor={`${id}-progress`}>{t("progress")}</label>
                      <Input
                        id={`${id}-progress`}
                        inputMode="decimal"
                        value={draft.executionPercent}
                        disabled={frozen}
                        aria-invalid={!valid}
                        onChange={(event) => change({ executionPercent: event.target.value })}
                        placeholder="0–100"
                      />
                      <p className="text-xs text-muted-foreground">{t("progressHint")}</p>
                    </div>
                  </div>
                  <div className="space-y-2">
                    <label htmlFor={`${id}-comment`}>{t("comment")}</label>
                    <Textarea
                      id={`${id}-comment`}
                      value={draft.comment}
                      disabled={frozen}
                      className="min-h-28"
                      onChange={(event) => change({ comment: event.target.value })}
                    />
                    <p className="text-xs text-muted-foreground">
                      {t("commentCount", {
                        count: format.number([...draft.comment].length),
                        max: format.number(10000),
                      })}
                    </p>
                  </div>
                  <ReportUpload
                    profileId={scope.profileId}
                    value={draft.reportFileId}
                    retained={base?.report ?? null}
                    disabled={frozen}
                    authority={authority}
                    change={(fileId) => change({ reportFileId: fileId })}
                    working={setUploading}
                  />
                  {!valid && (
                    <p role="status" className="text-sm text-destructive">
                      {t("validation")}
                    </p>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="submit"
                      disabled={
                        blocked ||
                        pending ||
                        uploading ||
                        conflict ||
                        (!uncertain && (!valid || (base !== null && !dirty)))
                      }
                    >
                      {t(pending ? "saving" : uncertain ? "retrySave" : "save")}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={pending || uploading}
                      onClick={() => void reload()}
                    >
                      {t("reloadBaseline")}
                    </Button>
                  </div>
                </form>
              ) : (
                base && <RecordDetails row={base} authority={authority} />
              )}
            </>
          )}
        </section>
        <UnsavedDialog
          open={confirmClose || blocker.state === "blocked"}
          stay={() => {
            setConfirmClose(false);
            if (blocker.state === "blocked") blocker.reset();
          }}
          leave={() => {
            setConfirmClose(false);
            if (blocker.state === "blocked") blocker.proceed();
            else close();
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
