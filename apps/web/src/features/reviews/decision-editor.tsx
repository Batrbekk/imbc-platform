import { Icon } from "@/portal/ui/icon";
import { createPortal } from "react-dom";
import { ReviewRemarkControls } from "@/features/profile/field-remark-context";
import { ReviewItemSlots } from "@/features/profile/review-item-slot";
import { ProfileCard, Note } from "@/features/profile/profile-card";
import { FormGrid, FormGridFieldFoot } from "@/portal/ui/form-grid";
import { reviewSectionDecisionInputSchema, type ContactsRead, type ReviewWorkbench, type ReviewFieldTarget, type ReviewFieldRemark } from "@imbc/contracts";
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { useLocale, useTranslations } from "use-intl";
import { Badge } from "@/portal/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { ProfileChoice } from "@/features/profile/form-fields";
import { useFormat } from "@/i18n/format";
import { ApiError } from "@/lib/api";
import { reviewsApi } from "./api";
import { SMALL_SCREEN_QUERY } from "@/portal/ui/use-small-screen";
import { ReviewFailure } from "./feedback";
import { reviewAuthorityLost, reviewItemTitle, reviewSubjectKey, WHOLE_SECTION } from "./data";

import { FieldRemarkEditor, FieldRemarkList } from "./field-remark-editor";
import { Button as PortalButton } from "@/portal/ui/button";
import { Panel } from "@/portal/ui/panel";

type Section = ReviewWorkbench["sections"][number];
type Outcome = "verified" | "rejected";
type Draft = { outcome: Outcome | null; comment: string; items: Record<string, Outcome | null>; fieldRemarks:ReviewFieldRemark[] };
function draftFrom(section: Section): Draft {
  return {
    outcome: section.decision?.outcome ?? null,
    comment: section.decision?.fieldRemarks?.[0]?.text === section.decision?.comment ? "" : section.decision?.comment ?? "",
    fieldRemarks:section.decision?.fieldRemarks??[],
    items: Object.fromEntries(
      section.items.map((item) => [reviewSubjectKey(item.subject), item.decision?.outcome ?? null]),
    ),
  };
}
export type ReviewShortcuts = { accept: () => void; remark: (field?: string) => void };
export function ReviewDecisionEditor({
  header, contactRows, footer,
  children,
  evidenceLoaded,
  commands,
  targets=[],
  readOnly,
  assignmentId,
  section,
  disabled,
  blocked,
  saved,
  reload,
  unverifiable,
  fileBlocked,
  authorityLost,
}: {
  contactRows?: ContactsRead["contacts"];
  footer?: ReactNode;
  header: { title: string; status: ReactNode; actions?: ReactNode; hint?: ReactNode };
  children: ReactNode;
  evidenceLoaded: boolean;
  commands?: Ref<ReviewShortcuts>;
  targets?:ReviewFieldTarget[];
  readOnly?: boolean;
  assignmentId: string;
  section: Section;
  disabled: boolean;
  blocked: (kind: Section["kind"], value: boolean) => void;
  saved: () => void | Promise<void>;
  reload: () => Promise<ReviewWorkbench>;
  unverifiable: ReadonlySet<string>;
  fileBlocked: boolean;
  authorityLost: (error: unknown) => void;
}) {
  const t = useTranslations("reviewWorkflow"),
    r = useTranslations("smeReview"),
    editor = useTranslations("profileEditor"),
    format = useFormat(),
    locale = useLocale() as "en" | "ru" | "kk";
  const [draft, setDraft] = useState(() => draftFrom(section)),
    [baseline, setBaseline] = useState(() => draftFrom(section)),
    [token, setToken] = useState(section.decision?.id ?? null);
  const [notePath,setNotePath]=useState<string|null>(null),
    [removing,setRemoving]=useState<string|null>(null),
    [editing,setEditing]=useState(false),
    beforeItemRemark=useRef<Draft | null>(null);
  const [failure, setFailure] = useState<unknown>(null),
    [pending, setPending] = useState(false),
    [needsReload, setNeedsReload] = useState(false),
    [rebased, setRebased] = useState(false);
  const [remote, setRemote] = useState<Section | null>(null);
  const current = useRef(draft),
    mounted = useRef(true);
  useLayoutEffect(() => {
    current.current = draft;
  });
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline);
  const serverChanged = !pending && (section.decision?.id ?? null) !== token;
  const stale = needsReload || serverChanged;
  useEffect(() => {
    blocked(section.kind, dirty || pending || stale || !!notePath);
  }, [blocked, section.kind, dirty, pending, stale, notePath]);
  if (serverChanged && !dirty) {
    const next = draftFrom(section);
    setDraft(next);
    setBaseline(next);
    setToken(section.decision?.id ?? null);
  }
  function stage(next: Draft) {
    current.current = next;
    setDraft(next);
    setRebased(false);
  }
  function update(patch: Partial<Draft>) {
    setDraft((current) => ({ ...current, ...patch }));
    setRebased(false);
  }
  async function submit(intent = draft) {
    if (
      disabled ||
      readOnly ||
      window.matchMedia(SMALL_SCREEN_QUERY).matches ||
      pending ||
      stale ||
      !section.reviewRequired
    )
      return;
    if (
      (intent.outcome === "verified" && fileBlocked) ||
      section.items.some(
        (item) =>
          intent.items[reviewSubjectKey(item.subject)] === "verified" &&
          unverifiable.has(reviewSubjectKey(item.subject)),
      )
    ) {
      setFailure(new ApiError(409, "submission_file_unavailable", ""));
      return;
    }
    const required = section.items.filter(
      (item) => item.subject.kind === "document" || item.subject.kind === "certificate",
    );
    if (
      required.some((item) => !intent.items[reviewSubjectKey(item.subject)]) ||
      (intent.outcome === "verified" &&
        required.some((item) => intent.items[reviewSubjectKey(item.subject)] !== "verified"))
    ) {
      setFailure(new ApiError(409, "review_items_incomplete", ""));
      return;
    }
    const parsed = reviewSectionDecisionInputSchema.safeParse({
      sectionRevisionId: section.revisionId,
      expectedDecisionId: token,
      outcome: intent.outcome,
      comment: intent.comment || null,
      ...(intent.fieldRemarks.length || baseline.fieldRemarks.length ? {fieldRemarks:intent.fieldRemarks}:{}),
      items: section.items.flatMap((item) => {
        const outcome = intent.items[reviewSubjectKey(item.subject)];
        return outcome ? [{ subject: item.subject, outcome }] : [];
      }),
    });
    if (!parsed.success) {
      setFailure("validation");
      return;
    }
    const sent = structuredClone(intent);
    setPending(true);
    setFailure(null);
    try {
      const result = await reviewsApi.decide(assignmentId, parsed.data);
      if (!mounted.current) return;
      const decision = result.decisions.find((value) => value.subject.kind === "section");
      if (!decision || decision.subject.kind !== "section" || decision.subject.sectionRevisionId !== section.revisionId)
        throw new Error("review_response_scope");
      setToken(decision.id);
      setBaseline(sent);
      setNeedsReload(false);
      setRemote(null);
      setRebased(false);
      // A delayed acknowledgement only marks its captured draft as saved; later typing remains dirty.
      setDraft(current.current);
      await saved();
    } catch (error) {
      if (mounted.current) {
        setFailure(error);
        if (reviewAuthorityLost(error)) {
          setNeedsReload(true);
          authorityLost(error);
        } else if (
          error instanceof ApiError &&
          error.status === 409 &&
          error.code !== "review_items_incomplete" &&
          error.code !== "review_incomplete"
        )
          setNeedsReload(true);
      }
    } finally {
      if (mounted.current) setPending(false);
    }
  }
  async function refresh() {
    if (pending) return;
    setPending(true);
    try {
      const result = await reload();
      if (!mounted.current) return;
      const currentSection = result.sections.find(
        (value) => value.kind === section.kind && value.revisionId === section.revisionId,
      );
      if (!currentSection || !currentSection.reviewRequired) throw new ApiError(409, "assignment_changed", "");
      setToken(currentSection.decision?.id ?? null);
      setBaseline(draftFrom(currentSection));
      setRemote(currentSection);
      setNeedsReload(false);
      setFailure(null);
      setRebased(true);
    } catch (error) {
      if (mounted.current) {
        setFailure(error);
        setNeedsReload(true);
        if (reviewAuthorityLost(error)) authorityLost(error);
      }
    } finally {
      if (mounted.current) setPending(false);
    }
  }
  useImperativeHandle(commands, () => ({
    accept() {
      if (
        readOnly ||
        disabled ||
        stale ||
        pending ||
        !section.reviewRequired ||
        window.matchMedia(SMALL_SCREEN_QUERY).matches
      )
        return;
      if (draft.fieldRemarks.length || draft.comment.trim() || Object.values(draft.items).includes("rejected")) {setFailure(new ApiError(409,"review_items_incomplete","")); return;}
      const items = {...draft.items};
      for (const item of section.items) if (item.subject.kind==="document" || item.subject.kind==="certificate") items[reviewSubjectKey(item.subject)] = "verified";
      const next = { ...draft, items, outcome: "verified" as const };
      stage(next);
      void submit(next);
    },
    remark(field) {
      if (
        readOnly ||
        disabled ||
        stale ||
        pending ||
        !section.reviewRequired ||
        window.matchMedia(SMALL_SCREEN_QUERY).matches
      )
        return;
      // js/sme-profile-review.js `chooseNote`: из карточки правки — её поле, из «Замечание к разделу / полю» — «Раздел целиком».
      const target=field ? targets.find(f=>f.diffKey===field) : undefined;
      setEditing(!!target && draft.fieldRemarks.some(note => note.path === target.path));
      setNotePath(target ? target.path : WHOLE_SECTION);
    },
  }));
  const displayedNotes = [...(draft.comment ? [{path:WHOLE_SECTION,text:draft.comment}] : []), ...draft.fieldRemarks];
  const lastRemark = displayedNotes.length===1 && !Object.values(draft.items).includes("rejected");
  const editable = !readOnly && !disabled && !stale && !pending && section.reviewRequired;
  const choices = (["verified", "rejected"] as const).map((value) => ({ value, label: t(`outcome.${value}`) }));
  // A document and its exact attachment version can have different review outcomes.
  // Route both to their original row, even when two uploads have the same visible name.
  const [slots, setSlots] = useState<Map<string, HTMLDivElement[]>>(() => new Map());
  const register = useCallback((keys: string[], node: HTMLDivElement) => {
    setSlots(old => {
      const next = new Map(old);
      for (const key of keys) next.set(key, [...(old.get(key) ?? []), node]);
      return next;
    });
    return () => setSlots(old => {
      const next = new Map(old);
      for (const key of keys) {
        const rest = (old.get(key) ?? []).filter(value => value !== node);
        if (rest.length) next.set(key, rest); else next.delete(key);
      }
      return next;
    });
  }, []);
  type Item = Section["items"][number];
  const groups = new Map<HTMLDivElement, Item[]>();
  const unplaced: Item[] = [];
  for (const item of section.items) {
    const address = item.subject.kind === "file"
      ? `file:${item.fileObjectId}:${item.subject.fileVersionId}`
      : `${item.subject.kind}:${item.stableIdentityId}`;
    const slot = slots.get(address)?.[0];
    if (slot) groups.set(slot, [...(groups.get(slot) ?? []), item]); else unplaced.push(item);
  }
  const itemControl = (item: Item, fallback = false) => {
    const key = reviewSubjectKey(item.subject);
    const kind = item.subject.kind;
    if (kind === "section") return null;
    const title = reviewItemTitle(item.label, locale, t("file"));
    const label = t(`itemDecision.${kind}`);
    const id = `review-decision-${section.revisionId}-${kind}-${kind === "file" ? item.subject.fileVersionId : kind === "document" ? item.subject.documentId : item.subject.certificateId}`;
    const help = t(kind === "file" ? "optionalFileDecision" : "requiredItemDecision");
    return (
      <Field key={key} className="min-w-0" data-review-item-decision={kind}>
        {fallback && <strong className="wrap-anywhere">{title}</strong>}
        {!section.reviewRequired || readOnly ? <>
          <span className="text-sm font-medium">{label}</span>
          <div className="mfr-action-row">
            <Badge tone={item.decision?.outcome === "rejected" ? "warning" : item.decision ? "success" : "neutral"}
              label={item.decision ? t(`outcome.${item.decision.outcome}`) : t("decisionMissing")} />
            {item.decision && <Note>{format.dateTime(item.decision.decidedAt)}</Note>}
          </div>
        </> : <>
          <FieldLabel htmlFor={id}>{label}<span className="sr-only"> · {title}</span></FieldLabel>
          <div className="w-full max-w-64">
            <ProfileChoice
              id={id} label={label + " · " + title} describedBy={id + "-hint"}
              value={draft.items[key] ?? null} emptyLabel={t("chooseDecision")} sortByLabel={false}
              choices={choices.map(choice => ({ ...choice, disabled: choice.value === "verified" && unverifiable.has(key) }))}
              disabled={disabled || pending || stale}
              onChange={(value) => {
                if (value !== null && value !== "verified" && value !== "rejected") return;
                const items: Draft["items"] = { ...current.current.items, [key]: value };
                const next={...current.current,items};
                if(value==="rejected" && !next.comment.trim()) { beforeItemRemark.current=current.current; setEditing(false); stage(next); setNotePath(WHOLE_SECTION); }
                else if(value==="rejected") { const rejected={...next,outcome:"rejected" as const}; stage(rejected); void submit(rejected); }
                else if(next.outcome && (next.outcome==="verified" || displayedNotes.length)) { stage(next); void submit(next); }
                else update({items});
              }}
            />
          </div>
          <FormGridFieldFoot>
            <p id={id+"-hint"} className="text-xs text-muted-foreground">{help}</p>
            {item.decision && <Note>{t(`outcome.${item.decision.outcome}`)} · {format.dateTime(item.decision.decidedAt)}</Note>}
          </FormGridFieldFoot>
        </>}
      </Field>
    );
  };
  const contacts = section.kind === "contacts";
  const evidence = <ReviewItemSlots.Provider value={register}>{children}</ReviewItemSlots.Provider>;
  const list = useRef<{ reveal: (path: string) => void } | null>(null);
  const sectionBody = <>
        {evidence}
        {[...groups].map(([node, items]) => createPortal(
          <FormGrid alignRows={items.length > 1 && section.reviewRequired && !readOnly} cols={items.length > 1 ? 2 : 1} className="border-t pt-3">{items.map(item => itemControl(item))}</FormGrid>,
          node, reviewSubjectKey(items[0]!.subject)))}
        {evidenceLoaded && unplaced.length > 0 && <ProfileCard title={t("unplacedEvidence")}>
          {unplaced.map(item => itemControl(item, true))}
        </ProfileCard>}
        {notePath && !disabled && !readOnly && !stale && !pending && section.reviewRequired && <FieldRemarkEditor start={notePath} editing={editing} notes={draft.fieldRemarks} comment={draft.comment} options={targets} onClose={()=>{if(beforeItemRemark.current) stage(beforeItemRemark.current); beforeItemRemark.current=null; setNotePath(null);}} onSave={(note,previousPath)=>{
          beforeItemRemark.current=null;
          const fieldRemarks=draft.fieldRemarks.filter(n=>n.path!==note.path && n.path!==previousPath);
          if(note.path!==WHOLE_SECTION) fieldRemarks.push(note);
          const comment = note.path===WHOLE_SECTION ? note.text : previousPath===WHOLE_SECTION ? "" : draft.comment;
          const next={...draft,outcome:"rejected" as const,comment,fieldRemarks};
          stage(next); void submit(next);
          setNotePath(null);
        }}/>}
        {/* js/sme-profile-review.js `sme-review-delete-note`: удаление замечания — с подтверждением. */}
        <Panel open={removing!==null} alert kind="sme-review-remove" icon="trash" title={r("delete")} onClose={()=>setRemoving(null)}
          footer={<><PortalButton label={editor("cancel")} data-fa="close-panel"/><PortalButton danger label={r(lastRemark ? "removeAndAccept" : "removeRemark")} disabled={disabled || stale || pending || (displayedNotes.length===1 && (!lastRemark || fileBlocked))} onClick={()=>{
            const fieldRemarks=draft.fieldRemarks.filter(n=>n.path!==removing), comment=removing===WHOLE_SECTION?"":draft.comment;
            const next={...draft, fieldRemarks, comment, outcome:lastRemark ? "verified" as const : "rejected" as const};
            stage(next); void submit(next); setRemoving(null);
          }}/></>}>
          <p>{r(lastRemark ? "lastRemarkHint" : "deleteHint")}</p>
        </Panel>
        <FieldRemarkList ref={list} embedded={contacts} notes={displayedNotes} targets={targets} edit={editable?(path)=>{setEditing(true);setNotePath(path);}:undefined} remove={editable?setRemoving:undefined}/>
        {section.reviewRequired && !readOnly && (
          <div className="min-w-0 space-y-3 empty:hidden">
            {failure !== null && <ReviewFailure error={failure} retry={editable && dirty && draft.outcome ? () => void submit(draft) : undefined} />}
            {stale && (
              <div className="space-y-2">
                <p role="status" className="text-sm">
                  {t("reloadPreservesIntent")}
                </p>
                <Button type="button" variant="outline" disabled={pending} onClick={() => void refresh()}>
                  {t("reload")}
                </Button>
              </div>
            )}
            {rebased && (
              <p role="status" className="text-sm text-muted-foreground">
                {t("rebased")}
              </p>
            )}
            {remote && (
              <details className="rounded-lg border p-3">
                <summary className="cursor-pointer text-sm font-medium">{t("currentSavedDecision")}</summary>
                <p className="mt-3 whitespace-pre-wrap break-words text-sm">
                  {remote.decision
                    ? `${t(`outcome.${remote.decision.outcome}`)}\n${remote.decision.comment ?? ""}`
                    : t("decisionMissing")}
                </p>
              </details>
            )}
            {rebased && dirty && !stale && <Button type="button" onClick={()=>void submit(draft)}>{r("save")}</Button>}
          </div>
        )}
      </>;
  const controls = {
    target: (formPath: string) => targets.find(field => field.formPath === formPath),
    reveal: (field: ReviewFieldTarget) => list.current?.reveal(field.path),
    add: editable ? (field: ReviewFieldTarget) => { setEditing(false); setNotePath(field.path); } : undefined,
  };
  if (contacts) {
    const hasPrimary = contactRows?.some(row => row.isFocalPoint);
    return <div role="region" aria-label={t("sectionDecision")} data-review-annotations="contacts" className="review-contacts min-w-0">
      <ProfileCard as="div" headingLevel={2} title={header.title} titleAside={header.status} action={header.actions}
        description={contactRows && <span className="review-contact-summary">
          {r("contactCount", { count: contactRows.length, total: format.number(contactRows.length) })}
          {hasPrimary && <span className="review-primary-specified"><Icon name="check-circle" />{r("primarySpecified")}</span>}
        </span>}>
        {header.hint}
        {section.decision?.outcome === "verified" && !displayedNotes.length && <p className="review-contact-approved">{r("contactsApproved")}</p>}
        <ReviewRemarkControls.Provider value={controls}>{sectionBody}</ReviewRemarkControls.Provider>
        {footer}
      </ProfileCard>
    </div>;
  }
  return <>
    <div className="review-section-title"><h2>{header.title}</h2>{header.status}{header.actions}</div>
    {header.hint}
    <div role="region" aria-label={t("sectionDecision")} className="mfr-stack min-w-0" data-review-annotations={section.kind}>
      <ReviewRemarkControls.Provider value={controls}>{sectionBody}</ReviewRemarkControls.Provider>
    </div>
  </>;
}
