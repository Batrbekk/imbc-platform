import { DatePicker } from "@/portal/ui/date-picker";
import { useRef, useState } from "react";
import { useTranslations } from "use-intl";
import type { WorkCreate, WorkFile } from "@imbc/contracts";
import { almatyIsoDate } from "@/i18n/format";
import { ApiError } from "@/lib/api";
import { Uploads } from "@/features/portal-inquiries/files";
import { Button } from "@/portal/ui/button";
import { Field } from "@/portal/ui/field";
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
  current: boolean | null;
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
    [value, setValue] = useState<boolean | null>(row?.cooperation ?? current),
    [files, setFiles] = useState<WorkFile[]>(row?.attachments ?? []);
  const [uploading, setUploading] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [stale, setStale] = useState(false);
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
    if (
      !remove &&
      ((kind === "note" && !body.text) ||
        (kind === "visit" && (!/^\d{4}-\d\d-\d\d$/.test(date) || date > today)) ||
        (kind === "cooperation" && value === null))
    ) {
      setError("validation");
      if (kind === "visit") document.getElementById("final-company-date")?.focus();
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
              <div>
                <span id="company-coop-label" className="block text-[13px] font-medium text-slate-800 mb-2">
                  {t("title.cooperation")} *
                </span>
                <div className="flex gap-2" role="radiogroup" aria-labelledby="company-coop-label">
                  {[true, false].map((v) => (
                    <label
                      key={String(v)}
                      className="flex-1 inline-flex items-center gap-2 px-3.5 py-2.5 rounded-[8px] border border-border bg-white text-[13px] cursor-pointer"
                    >
                      <input
                        type="radio"
                        name="cooperation"
                        value={v ? "yes" : "no"}
                        className="accent-primary"
                        required
                        disabled={locked}
                        checked={v === value}
                        onChange={() => setValue(v)}
                      />
                      {t(v ? "yes" : "no")}
                    </label>
                  ))}
                </div>
              </div>
            ) : null}
            {kind === "visit" ? (
              <Field id="final-company-date" label={t("visitDate") + " *"}>
                <DatePicker
                  id="final-company-date"
                  name="date"
                  aria-invalid={error === "validation" || undefined}
                  aria-describedby={error === "validation" ? "final-company-error" : undefined}
                  max={today}
                  value={date}
                  onValueChange={(next) => { setDate(next); if (error === "validation") setError(""); }}
                  required
                  disabled={locked}
                />
              </Field>
            ) : null}
            {kind === "note" ? (
              <Field id="final-company-note" label={t("short.note") + " *"} hint={t("noteHint")}>
                <textarea
                  id="final-company-note"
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
            <p id="final-company-error" className="text-xs text-red-700" role="alert">
              {error ? t(error) : ""}
            </p>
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
