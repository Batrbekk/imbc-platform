import { DatePicker } from "@/portal/ui/date-picker";
import { useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { engagementStages, recordedEngagement, type RecordedStage, type EngagementStage, type WorkCreate, type WorkFile } from "@imbc/contracts";
import { almatyIsoDate } from "@/i18n/format";
import { ApiError } from "@/lib/api";
import { Uploads } from "@/features/portal-inquiries/files";
import { Button } from "@/portal/ui/button";
import { Field, FieldErrorText, RequiredMark } from "@/portal/ui/field";
import { fieldInvalidProps, useFocusFirstInvalid } from "@/portal/ui/field-a11y";
import { Panel } from "@/portal/ui/panel";
import { Icon } from "@/portal/ui/icon";
import type { WorkSelection } from "./private-work-context";
import type { WorkClient } from "./private-work-client";
export function WorkEditor({
  profile,
  name,
  bin,
  current,
  selected,
  client,
  close,
  changed,
}: {
  profile: string;
  name: string;
  bin: string | null;
  current: RecordedStage;
  selected: WorkSelection;
  client: WorkClient;
  close: () => void;
  changed: () => Promise<void>;
}) {
  const t = useTranslations("privateWork"),
    { kind, row, remove } = selected;
  const [today] = useState(() => almatyIsoDate(Date.now()));
  const [text, setText] = useState(row?.text ?? ""),
    [date, setDate] = useState(row?.date ?? ""),
    [value, setValue] = useState<EngagementStage | null>(() => {
      const stage = row ? recordedEngagement(row.engagementStage, row.cooperation) : current;
      return stage === "legacy_engaged" ? null : stage;
    }),
    [files, setFiles] = useState<WorkFile[]>(row?.attachments ?? []);
  const [uploading, setUploading] = useState(false),
    [busy, setBusy] = useState(false),
    [showRequired, setShowRequired] = useState(false),
    [error, setError] = useState(""),
    [stale, setStale] = useState(false);
  const [formRef, focusInvalid] = useFocusFirstInvalid();
  const missingDate = kind === "visit" && !date;
  const missingNote = kind === "note" && !text.trim();
  const missingStatus = kind === "cooperation" && value === null;
  const dateError = showRequired && missingDate ? t("visitDateRequired") : undefined;
  const noteError = showRequired && missingNote ? t("noteRequired") : undefined;
  const statusError = showRequired && missingStatus ? t("cooperationRequired") : undefined;
  const cursor = useRef({ fingerprint: "", key: "" }),
    lock = useRef(false);
  const locked = busy || uploading || stale;
  async function save() {
    if (lock.current || locked) return;
    const body = {
      kind,
      text: text.trim(),
      attachmentIds: files.map((f) => f.id),
      ...(kind === "visit" ? { date } : {}),
      ...(kind === "cooperation" ? { cooperation: value } : {}),
      ...(row ? { expectedVersion: row.version } : {}),
    };
    if (!remove && (missingDate || missingNote || missingStatus)) {
      setError("");
      setShowRequired(true);
      focusInvalid();
      return;
    }
    const fingerprint = JSON.stringify([remove, body]);
    if (cursor.current.fingerprint !== fingerprint) cursor.current = { fingerprint, key: crypto.randomUUID() };
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      if (remove && row) await client.remove(row.id, row.version, cursor.current.key);
      else await client.save(row?.id ?? null, body as WorkCreate, cursor.current.key);
      await changed();
    } catch (err) {
      const conflict = err instanceof ApiError && [404, 409].includes(err.status);
      setStale(conflict);
      setError(conflict ? "conflict" : "failed");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const title = t((remove ? "del." : row ? "editTitle." : "formTitle.") + kind);
  return (
    <Panel
      open
      title={title}
      profile
      alert={remove}
      kind={remove ? "company-work-delete" : "company-form"}
      icon={
        remove ? "trash" : kind === "cooperation" ? "handshake" : kind === "visit" ? "calendar-blank" : "note-pencil"
      }
      onClose={busy ? () => {} : close}
      dirty={remove || stale ? false : undefined}
      footer={
        <>
          <Button label={t("cancel")} data-fa="panel-close" disabled={busy} />
          {stale ? (
            <Button primary label={t("reload")} onClick={() => void changed()} />
          ) : remove ? (
            <Button
              danger
              data-fa="company-work-delete-confirm"
              label={t("confirmDelete")}
              disabled={locked}
              onClick={() => void save()}
            />
          ) : (
            <button type="submit" form="final-company-form" className="profile-primary" disabled={locked}>
              {t("save")}
            </button>
          )}
        </>
      }
    >
      {remove ? (
        <div className="space-y-3">
          <p className="text-[13px] font-medium text-slate-900" translate="no">
            {name}
          </p>
          <p className="text-[13px] text-slate-600">{t(kind === "cooperation" ? "deleteStatusHint" : "deleteHint")}</p>
          <p className="text-xs text-slate-500">{t("irreversible")}</p>
        </div>
      ) : (
        <>
          <div className="profile-recipient text-[13px] font-medium text-slate-900 mb-4">
            <span translate="no">{name}</span>
            <div className="text-xs text-slate-500 mt-1 tabular-nums">
              {t("bin")} {bin ?? "—"}
            </div>
          </div>
          <form
            ref={formRef}
            id="final-company-form"
            data-kind={kind}
            data-company={profile}
            data-edit={row?.id ?? ""}
            className="space-y-4"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            {kind === "cooperation" ? (
              <div className="form-field" data-invalid={statusError ? "" : undefined}>
                <span id="company-coop-label" className="block text-[13px] font-medium text-slate-800 mb-2">
                  {t("title.cooperation")}<RequiredMark />
                </span>
                <div className="engagement-options" role="radiogroup" aria-labelledby="company-coop-label"
                  {...fieldInvalidProps("final-company-cooperation", statusError, true)}>
                  {engagementStages.map((v) => (
                    <label
                      key={String(v)}
                      className="flex-1 inline-flex items-center gap-2 px-3.5 py-2.5 rounded-[8px] border border-border bg-white text-[13px] cursor-pointer"
                    >
                      <input
                        type="radio"
                        name="cooperation"
                        value={v}
                        className="accent-primary"
                        required
                        disabled={locked}
                        aria-label={t("stage." + v)}
                        aria-describedby={v === "none" ? undefined : "engagement-hint-" + v}
                        checked={v === value}
                        onChange={() => setValue(v)}
                      />
                      <span>{t("stage." + v)}{v !== "none" && <small className="block text-xs text-slate-500" id={"engagement-hint-" + v}>{t("stageDetail." + v)}</small>}</span>
                    </label>
                  ))}
                </div>
                <FieldErrorText id="final-company-cooperation">{statusError}</FieldErrorText>
              </div>
            ) : null}
            {kind === "visit" ? (
              <Field id="final-company-date" label={t("visitDate")} required error={dateError}>
                <DatePicker
                  id="final-company-date"
                  name="date"
                  {...fieldInvalidProps("final-company-date", dateError, true)}
                  max={today}
                  rangeError={t("visitDateFuture")}
                  value={date}
                  onValueChange={(next) => {
                    setDate(next);
                    setShowRequired(false);
                  }}
                  required
                  disabled={locked}
                />
              </Field>
            ) : null}
            {kind === "note" ? (
              <Field id="final-company-note" label={t("short.note")} required error={noteError} hint={noteError ? undefined : t("noteHint")}>
                <textarea
                  id="final-company-note"
                  {...fieldInvalidProps("final-company-note", noteError, true)}
                  name="note"
                  className="profile-textarea"
                  rows={5}
                  maxLength={2000}
                  required
                  disabled={locked}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                />
              </Field>
            ) : (
              <Field id="final-company-comment" label={t("comment")}>
                <textarea
                  id="final-company-comment"
                  name="comment"
                  className="profile-textarea"
                  rows={4}
                  maxLength={1000}
                  disabled={locked}
                  placeholder={t(kind === "visit" ? "visitPlaceholder" : "coopPlaceholder")}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                />
              </Field>
            )}
            {/* OPR-19, прототип 06.12.2026 (`F.attachmentControl` в `final-company-form`): «Добавить вложение» со скрепкой,
                файлы — плашками, подсказка «… до 25 МБ». */}
            <Uploads
              variant="chips"
              client={client}
              id="company"
              files={files}
              change={setFiles}
              busy={uploading}
              onBusy={setUploading}
              locked={busy || stale}
            />
            {error ? <p id="final-company-error" className="text-xs text-red-700" role="alert">{t(error)}</p> : null}
          </form>
        </>
      )}
      {remove && error ? (
        <p role="alert">
          <Icon name="warning" /> {t(error)}
        </p>
      ) : null}
    </Panel>
  );
}
