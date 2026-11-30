import { useTranslations } from "use-intl";
import { useState } from "react";
import type { ReviewFieldRemark, ReviewFieldTarget } from "@imbc/contracts";
import { Textarea } from "@/components/ui/textarea";
import { Icon } from "@/portal/ui/icon";
import { Panel } from "@/portal/ui/panel";
import { Choice } from "@/portal/ui/choice";
import { useFormat } from "@/i18n/format";
export function useTargetLabel() {
  const t = useTranslations(),
    format = useFormat();
  return (field: ReviewFieldTarget) =>
    field.rowLabel && field.rowIndex !== undefined
      ? t(field.rowLabel, { number: format.number(field.rowIndex + 1) }) + " — " + t(field.label)
      : t(field.label);
}
export function FieldRemarkList({
  notes,
  targets,
  edit,
  remove,
}: {
  notes: ReviewFieldRemark[];
  targets: ReviewFieldTarget[];
  edit?: (path: string) => void;
  remove?: (path: string) => void;
}) {
  const r = useTranslations("smeReview"),
    label = useTargetLabel();
  return (
    <>
      {notes.map((n) => {
        const field = targets.find((f) => f.path === n.path);
        return (
          <aside key={n.path} className="review-note" data-review-note={n.path}>
            <Icon name="chat-text" />
            <span>
              {field && <strong>{label(field)}: </strong>}
              {n.text}
            </span>
            <div className="review-note-actions">
              {edit && (
                <button type="button" className="icon-btn" aria-label={r("editRemark")} onClick={() => edit(n.path)}>
                  <Icon name="pencil-simple" />
                </button>
              )}
              {remove && (
                <button type="button" className="icon-btn" aria-label={r("delete")} onClick={() => remove(n.path)}>
                  <Icon name="trash" />
                </button>
              )}
            </div>
          </aside>
        );
      })}
    </>
  );
}
export function FieldRemarkEditor({
  start,
  options,
  notes,
  onClose,
  onSave,
}: {
  start: string;
  options: ReviewFieldTarget[];
  notes: ReviewFieldRemark[];
  onClose: () => void;
  onSave: (note: ReviewFieldRemark, previousPath?: string) => void;
}) {
  const r = useTranslations("smeReview"),
    label = useTargetLabel();
  const [path, setPath] = useState(start),
    [text, setText] = useState(notes.find((n) => n.path === start)?.text ?? "");
  const previous = notes.find((n) => n.path === start);
  const choices = options
    .filter((f) => f.path === start || !notes.some((n) => n.path === f.path))
    .map((f) => ({ value: f.path, label: label(f) }));
  const valid = !!text.trim() && choices.some((o) => o.value === path) && (notes.length < 64 || !!previous);
  return (
    <Panel
      open
      title={r(previous ? "editRemark" : "addRemark")}
      kind="sme-review-note"
      icon="chat-text"
      dirty={text !== (previous?.text ?? "") || path !== start}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="button button--outline" data-fa="close-panel">
            {r("cancelRemark")}
          </button>
          <button type="submit" className="button button--primary" form="sme-review-note-form" disabled={!valid}>
            {r("save")}
          </button>
        </>
      }
    >
      <form
        id="sme-review-note-form"
        className="mfr-stack"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) onSave({ path, text: text.trim() }, previous?.path);
        }}
      >
        <label htmlFor="sme-review-field">{r("field")}</label>
        <Choice id="sme-review-field" value={path} options={choices} ariaLabel={r("field")} onChange={setPath} />
        <label htmlFor="sme-review-text">{r("remarkText")} *</label>
        <Textarea
          id="sme-review-text"
          name="text"
          className="form-textarea"
          rows={4}
          maxLength={2000}
          required
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </form>
    </Panel>
  );
}
