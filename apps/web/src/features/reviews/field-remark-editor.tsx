import { useTranslations } from "use-intl";
import { useState, useRef, useId, useImperativeHandle, type Ref } from "react";
import type { ReviewFieldRemark, ReviewFieldTarget } from "@imbc/contracts";
import { Button, GhostButton } from "@/portal/ui/button";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Field, inputClass } from "@/portal/ui/field";
import { fieldInvalidProps } from "@/portal/ui/field-a11y";
import { FormGrid } from "@/portal/ui/form-grid";
import { Panel } from "@/portal/ui/panel";
import { Choice } from "@/portal/ui/choice";
import { useFormat } from "@/i18n/format";
import { WHOLE_SECTION } from "./data";
function useTargetLabel() {
  const t = useTranslations(),
    format = useFormat();
  return (field: ReviewFieldTarget) =>
    field.rowLabel && field.rowIndex !== undefined
      ? t(field.rowLabel, { number: format.number(field.rowIndex + 1) }) + " — " + t(field.label)
      : t(field.label);
}
export function FieldRemarkList({
  ref, embedded = false,
  notes,
  targets,
  edit,
  remove,
}: {
  ref?: Ref<{ reveal: (path: string) => void }>;
  embedded?: boolean;
  notes: ReviewFieldRemark[];
  targets: ReviewFieldTarget[];
  edit?: (path: string) => void;
  remove?: (path: string) => void;
}) {
  const r = useTranslations("smeReview"),
    label = useTargetLabel(),
    format = useFormat();
  const headingId = useId();
  const [open, setOpen] = useState<string[]>([]);
  const triggers = useRef(new Map<string, HTMLButtonElement>());
  useImperativeHandle(ref, () => ({ reveal(path) {
    const trigger = triggers.current.get(path);
    if (!trigger) return;
    setOpen(current => current.includes(path) ? current : [...current, path]);
    trigger.focus();
  } }));
  if (notes.length === 0) return null;
  const title = r(embedded ? "contactNotesTitle" : "noteListTitle", { count: format.number(notes.length) });
  const accordion = <Accordion render={<ul />} multiple value={open} onValueChange={setOpen} className="review-remark-list divide-y divide-border">
        {notes.map((note, index) => {
          const field = targets.find((target) => target.path === note.path);
          const title = note.path === WHOLE_SECTION ? r("whole") : field ? label(field) : r("remark") + " " + format.number(index + 1);
          return (
            <AccordionItem render={<li />} key={note.path} value={note.path} data-review-note={note.path} data-whole={note.path === WHOLE_SECTION ? "" : undefined}>
              <AccordionTrigger ref={node => { if (node) triggers.current.set(note.path, node); else triggers.current.delete(note.path); }} className="min-h-11 items-center gap-3 rounded-none border-0 px-4 py-3 font-sans font-semibold text-slate-900 transition-colors hover:bg-slate-50 hover:no-underline focus-visible:ring-0 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary">
                <span className="min-w-0 wrap-anywhere">{title}</span>
              </AccordionTrigger>
              <AccordionContent className="h-auto border-t border-border px-4 pt-3 pb-4">
                <p className="whitespace-pre-wrap wrap-anywhere text-sm">{note.text}</p>
                {(edit || remove) && (
                  <div className="mfr-action-row mt-2">
                    {edit && <GhostButton icon="pencil-simple" label={r("editRemark")} onClick={() => edit(note.path)} />}
                    {remove && <GhostButton icon="trash" label={r("delete")} onClick={() => remove(note.path)} />}
                  </div>
                )}
              </AccordionContent>
            </AccordionItem>
          );
        })}
      </Accordion>;
  return <section className={embedded ? "review-remarks review-contact-remarks" : "review-remarks profile-card"}
    aria-labelledby={headingId}>
    <h3 id={headingId}>{title}</h3>
    {accordion}
  </section>;
}
/**
 * «Замечание к разделу / полю» (js/sme-profile-review.js `chooseNote`): «Поле анкеты» — «Раздел целиком» и поля
 * раздела, «Текст замечания *»; пустой текст — ошибка под полем при сохранении, кнопка не блокируется. Без выбранного
 * поля окно открывается на «Раздел целиком», как в прототипе; замечание к разделу — комментарий раздела.
 */
/** Сводка «Замечания для производителя» (js/sme-profile-review.js `decision(false)`): поле жирным, текст под ним. */
export function FieldRemarkSummary({ notes, targets }: { notes: ReviewFieldRemark[]; targets: ReviewFieldTarget[] }) {
  const label = useTargetLabel();
  return (
    <>
      {notes.map((n) => {
        const field = targets.find((f) => f.path === n.path);
        return (
          <div key={n.path} className="review-note">
            <div>
              {field && <strong>{label(field)}</strong>}
              <p>{n.text}</p>
            </div>
          </div>
        );
      })}
    </>
  );
}
export function FieldRemarkEditor({
  start,
  editing,
  options,
  notes,
  comment,
  onClose,
  onSave,
}: {
  start: string;
  editing: boolean;
  options: ReviewFieldTarget[];
  notes: ReviewFieldRemark[];
  /** Сохранённый в черновике комментарий раздела («Раздел целиком»). */
  comment: string;
  onClose: () => void;
  onSave: (note: ReviewFieldRemark, previousPath?: string) => void;
}) {
  const r = useTranslations("smeReview"),
    editor = useTranslations("profileEditor"),
    label = useTargetLabel();
  const initial = start === WHOLE_SECTION ? (editing ? comment : "") : (notes.find((n) => n.path === start)?.text ?? "");
  const [path, setPath] = useState(start===WHOLE_SECTION && comment && !editing ? options.find(f=>!notes.some(n=>n.path===f.path))?.path ?? start : start),
    [text, setText] = useState(initial),
    [tried, setTried] = useState(false);
  const previous = start === WHOLE_SECTION ? undefined : notes.find((n) => n.path === start);
  const choices = [
    ...(!comment || (editing && start===WHOLE_SECTION) ? [{ value: WHOLE_SECTION, label: r("whole") }] : []),
    ...options
      .filter((f) => f.path === start || !notes.some((n) => n.path === f.path))
      .map((f) => ({ value: f.path, label: label(f) })),
  ];
  const full = notes.length >= 64 && !previous && path !== WHOLE_SECTION;
  const missing = !text.trim();
  return (
    <Panel
      open
      title={r("addRemark")}
      kind="sme-review-note"
      icon="chat-text"
      dirty={text !== initial || path !== start}
      onClose={onClose}
      footer={
        <>
          <Button label={editor("cancel")} data-fa="close-panel" />
          <Button primary type="submit" form="sme-review-note-form" label={r("save")} disabled={full} />
        </>
      }
    >
      <form
        id="sme-review-note-form"
        className="mfr-stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setTried(true);
          if (missing || full || !choices.some((o) => o.value === path)) {
            document.getElementById("sme-review-text")?.focus();
            return;
          }
          onSave({ path, text: text.trim() }, editing ? start : previous?.path);
        }}
      >
        <FormGrid cols={1}>
          <Field id="sme-review-field" label={r("field")}>
            {/* Three rows fit below the field in the standard remark dialog; the rest scroll above the footer. */}
            <Choice id="sme-review-field" fieldPopover minHeightBelow={120} value={path} options={choices} ariaLabel={r("field")} onChange={setPath} />
          </Field>
          <Field id="sme-review-text" label={r("remarkText")} required error={tried && missing ? r("required") : undefined}>
            <textarea
              id="sme-review-text"
              name="text"
              className={inputClass + " form-textarea h-auto py-2"}
              rows={4}
              maxLength={path === WHOLE_SECTION ? 10000 : 2000}
              required
              {...fieldInvalidProps("sme-review-text", tried && missing ? r("required") : undefined, true)}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </Field>
        </FormGrid>
      </form>
    </Panel>
  );
}
