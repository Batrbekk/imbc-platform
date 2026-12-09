import { Icon } from "@/portal/ui/icon";
import { reviewSectionDecisionInputSchema, type ReviewWorkbench, type ReviewFieldTarget, type ReviewFieldRemark } from "@imbc/contracts";
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { useLocale, useTranslations } from "use-intl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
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
  const choices = [
    { value: null, label: t("chooseDecision") },
    ...(["verified", "rejected"] as const).map((value) => ({ value, label: t(`outcome.${value}`) })),
  ];
  const id = `review-decision-${section.kind}`;
  return (
    <div role="region" aria-label={t("sectionDecision")} className="min-w-0 space-y-3" data-review-annotations={section.kind}>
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
      <FieldRemarkList notes={displayedNotes} targets={targets} edit={editable?(path)=>{setEditing(true);setNotePath(path);}:undefined} remove={editable?setRemoving:undefined}/>
      {!section.reviewRequired || readOnly ? (
        <>
          {!section.reviewRequired && <p className="text-sm text-muted-foreground"><strong>{t("retained")}</strong> · <span>{t("retainedHint")}</span></p>}
          {section.items.length > 0 && (
            <ul className="review-saved-items">
              {section.items.map((item) => {
                const label = item.label;
                const fallback =
                  label?.kind === "document"
                    ? t("documentNumber", { number: format.number(label.positionInList + 1) })
                    : label?.kind === "certificate"
                      ? t("certificateNumber", { number: format.number(label.positionInList + 1) })
                      : t("file");
                return (
                  <li key={reviewSubjectKey(item.subject)}><Icon name="file-text" />
                    <p className="whitespace-pre-wrap wrap-anywhere text-sm font-medium">
                      {reviewItemTitle(label, locale, fallback)}
                    </p>
                    <Badge data-outcome={item.decision?.outcome} variant={item.decision?.outcome === "rejected" ? "destructive" : "secondary"}>
                      {item.decision ? t(`outcome.${item.decision.outcome}`) : t("decisionMissing")}
                    </Badge>
                    {item.decision && (
                      <p className="text-xs text-muted-foreground">{format.dateTime(item.decision.decidedAt)}</p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      ) : (
        <div className="min-w-0 space-y-3">
          {section.items.map((item) => {
            const key = reviewSubjectKey(item.subject),
              label = item.label;
            const fallback =
              label?.kind === "document"
                ? t("documentNumber", { number: format.number(label.positionInList + 1) })
                : label?.kind === "certificate"
                  ? t("certificateNumber", { number: format.number(label.positionInList + 1) })
                  : t("file");
            return (
              <Field key={key} className="min-w-0">
                <FieldLabel htmlFor={`${id}-${key}`}>{reviewItemTitle(label, locale, fallback)}</FieldLabel>
                <p className="text-xs text-muted-foreground">
                  {t(item.subject.kind === "file" ? "optionalFileDecision" : "requiredItemDecision")}
                </p>
                <Select
                  items={choices}
                  value={draft.items[key] ?? null}
                  disabled={disabled || pending || stale}
                  onValueChange={(value) => {
                    const items={...current.current.items,[key]:value as Outcome | null};
                    const next={...current.current,items};
                    if(value==="rejected" && !next.comment.trim()) { beforeItemRemark.current=current.current; setEditing(false); stage(next); setNotePath(WHOLE_SECTION); }
                    else if(value==="rejected") { const rejected={...next,outcome:"rejected" as const}; stage(rejected); void submit(rejected); }
                    else if(next.outcome && (next.outcome==="verified" || displayedNotes.length)) { stage(next); void submit(next); }
                    else update({items});
                  }}
                >
                  <SelectTrigger id={`${id}-${key}`} className="w-full min-w-0">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent alignItemWithTrigger={false}>
                    {choices.map((choice) => (
                      <SelectItem
                        key={choice.value ?? "none"}
                        value={choice.value}
                        disabled={choice.value === "verified" && unverifiable.has(key)}
                      >
                        {choice.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {item.decision && (
                  <p className="text-xs text-muted-foreground">
                    {t(`outcome.${item.decision.outcome}`)} · {format.dateTime(item.decision.decidedAt)}
                  </p>
                )}
              </Field>
            );
          })}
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
    </div>
  );
}
