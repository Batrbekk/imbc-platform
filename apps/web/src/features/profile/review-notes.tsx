import { ContactReviewControls, CompactReviewNotes, FieldNotes, useFieldRemarkLookup } from "./field-remark-context";
import {
  entryDisplayName,
  reviewFieldSpec,
  reviewFieldTargets,
  profileOwnReviewDetailsSchema,
  type ProfileOwnReviewDetails,
  type SectionKind,
} from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { createContext, useContext, useMemo, type ReactNode } from "react";
import { useLocale, useTranslations } from "use-intl";
import { useFormat } from "@/i18n/format";
import { api } from "@/lib/api";
import { GhostButton } from "@/portal/ui/button";
import { Tooltip as FieldTip } from "@base-ui/react/tooltip";
import { Icon } from "@/portal/ui/icon";
import { useOwnProfileAuthority } from "./scope";

type SectionReview = ProfileOwnReviewDetails["sections"][number];
type ReviewItem = SectionReview["items"][number];
const Corrections = createContext<ReadonlySet<string>>(new Set());
const ReviewNotes = createContext<SectionReview | undefined>(undefined);

/**
 * Решения SME последней проверки (MAN-44, REV-06…08) — только у возвращённого на доработку профиля. Производитель
 * видит их так, как в прототипе (`feedbackWrap`, `reviewBanner`, `review-note`): жёлтая подсветка и комментарий
 * у раздела, поля, документа или сертификата. Отдельного блока истории проверки нет.
 */
// eslint-disable-next-line react-refresh/only-export-components -- помощник рядом с компонентами, которым он служит
export function useOwnReview(returned: boolean) {
  const scope = useOwnProfileAuthority("review");
  const query = useQuery({
    queryKey: scope.queryKey,
    enabled: returned && scope.allowed,
    queryFn: ({ signal }) =>
      scope.read(signal, async () => profileOwnReviewDetailsSchema.parse(await api("/v1/profiles/own/review", { signal }))),
  });
  return returned && scope.allowed && !scope.authorityDenied && !query.isError ? query.data : undefined;
}

/** Замечания раздела по решению SME: комментарий раздела, замечания к полям и отклонённые документы/сертификаты/файлы. */
// eslint-disable-next-line react-refresh/only-export-components -- помощник рядом с компонентами, которым он служит
export function sectionRemarks(section: SectionReview | undefined) {
  if (!section?.reviewedRevisionId) return { section: null, fields: [], items: [] as ReviewItem[], count: 0 };
  const rejected = section.decision?.outcome === "rejected" ? section.decision : null;
  const fields = rejected?.fieldRemarks ?? [];
  // A section comment that only repeats the first field remark is not shown twice.
  const comment = rejected?.comment?.trim() && rejected.comment !== fields[0]?.text ? rejected.comment : null;
  const items = section.items.filter((item) => item.decision?.outcome === "rejected" && item.decision.comment?.trim());
  const count = fields.length + items.length + (comment ? 1 : 0);
  return { section: comment, fields, items, count: count || (rejected ? 1 : 0) };
}

export function ReviewAnnotations({
  kind,
  returned,
  children,
}: {
  kind: SectionKind;
  returned: boolean;
  children: ReactNode;
}) {
  const review = useOwnReview(returned);
  const section = review?.sections.find((s) => s.kind === kind);
  return <ReviewNotes.Provider value={section}>{children}</ReviewNotes.Provider>;
}

const matches = (item: ReviewItem, kind: "document" | "certificate" | "file", id: string, objectId?: string) =>
  item.subject.kind === kind &&
  (item.subject.kind === "file" ? item.subject.fileVersionId === id && item.fileObjectId === objectId : item.stableIdentityId === id);

/** Отклонённая SME запись или файл (по устойчивому идентификатору записи или точной версии файла). */
function rejectedItem(
  section: SectionReview | undefined,
  kind: "document" | "certificate" | "file",
  id: string | null | undefined,
  objectId?: string,
) {
  if (!id || !section?.reviewedRevisionId) return undefined;
  const item = section.items.find((x) => matches(x, kind, id, objectId));
  return item?.decision?.outcome === "rejected" && item.decision.comment ? item : undefined;
}

/** Есть ли у записи решение «на доработку»: для жёлтой подсветки карточки или строки файла. */
// eslint-disable-next-line react-refresh/only-export-components -- помощник рядом с компонентами, которым он служит
export function useRejectedItem() {
  const section = useContext(ReviewNotes);
  return (kind: "document" | "certificate" | "file", id: string | null | undefined, objectId?: string) =>
    Boolean(rejectedItem(section, kind, id, objectId));
}

/** `review-note` прототипа: значок и комментарий SME к записи. */
export function ProfileReviewNote({
  kind,
  id,
  objectId,
}: {
  kind: "document" | "certificate" | "file";
  id: string | null | undefined;
  objectId?: string;
}) {
  const item = rejectedItem(useContext(ReviewNotes), kind, id, objectId);
  if (!item) return null;
  return (
    <div className="review-note" role="note">
      <Icon name="chat-text" />
      <span>{item.decision!.comment}</span>
    </div>
  );
}

/** Подпись замечания к полю: «Контакт 2 — Email» (REV-06). */
function useRemarkLabel(kind: SectionKind) {
  const msg = useTranslations();
  const format = useFormat();
  return (path: string) => {
    const s = reviewFieldSpec[kind],
      [group, id, key] = path.split(".");
    if (group && !key && s.scalars[group]) return msg(s.scalars[group]);
    if (!key || !s.group || group !== s.group.name || !s.group.fields[key]) return "";
    const field = msg(s.group.fields[key]);
    return s.group.identity === "ordinal" ? msg(s.group.label, { number: format.number(Number(id) + 1) }) + " — " + field : field;
  };
}
/** Подпись рассмотренной записи по её замороженным сведениям: тип или название, номер сертификата, имя файла. */
function useItemLabel() {
  const t = useTranslations("profileReviewHistory");
  const locale = useLocale() as "en" | "ru" | "kk";
  const format = useFormat();
  return (item: ReviewItem) => {
    const label = item.label;
    if (label.kind === "file") return label.originalName;
    const named = label.kind === "document" ? label.customName : label.customTypeName;
    const type = label.type ? entryDisplayName(label.type.names, locale, label.type.code) : null;
    return [
      named || type || t(`item.${label.kind}`, { number: format.number(label.positionInList + 1) }),
      label.kind === "certificate" && label.number ? t("certificateNumber", { number: label.number }) : null,
    ]
      .filter(Boolean)
      .join(", ");
  };
}

/**
 * `reviewBanner` прототипа (PP:372): жёлтая плашка «Замечания специалиста IMBC» над разделом со всеми замечаниями
 * раздела. Показывается, только когда у раздела есть решение «на доработку». Здесь же остаются комментарии к
 * записям, которых в разделе уже нет: их больше негде показать.
 */
export function SectionReviewBanner({ kind }: { kind: SectionKind }) {
  const section = useContext(ReviewNotes);
  const t = useTranslations("manufacturerProfileWorkspace");
  const fieldLabel = useRemarkLabel(kind);
  const itemLabel = useItemLabel();
  if (!section || section.kind !== kind) return null;
  const remarks = sectionRemarks(section);
  if (!remarks.count) return null;
  const lines = [
    ...(remarks.section ? [{ key: "section", label: "", text: remarks.section }] : []),
    ...remarks.fields.map((note) => ({ key: "field:" + note.path, label: fieldLabel(note.path), text: note.text })),
    ...remarks.items.map((item) => ({
      key: "item:" + JSON.stringify(item.subject),
      label: itemLabel(item),
      text: item.decision!.comment!,
    })),
  ];
  return (
    <aside className="mfr-notice mfr-notice-warning" data-review-banner="" aria-label={t("smeComment")}>
      <Icon name="warning" />
      <div className="min-w-0">
        <strong>{t("smeComment")}</strong>
        {lines.length ? (
          <ul>
            {lines.map((line) => (
              <li key={line.key} className="whitespace-pre-line break-words">
                {line.label ? <b>{line.label}: </b> : null}
                {line.text}
                {line.key.startsWith("field:") && section.correctedFieldPaths?.includes(line.key.slice(6)) && <small className="mfr-corrected-field">{t("correctedField")}</small>}
              </li>
            ))}
          </ul>
        ) : (
          <p>{t("sectionReturned")}</p>
        )}
      </div>
    </aside>
  );
}

export function FieldRemarkScope({kind,editable,original,revisionId,children}:{kind:SectionKind;editable:unknown;original:unknown;revisionId:string|null;children:ReactNode}){
 const section=useContext(ReviewNotes);
 const corrected=useMemo(()=>new Set(reviewFieldTargets(kind,editable).filter(t=>section?.correctedFieldPaths?.includes(t.path)).map(t=>t.formPath)),[section,kind,editable]);
 const notes=useMemo(()=>{
  const out=new Map<string,string>();
  if(!section?.reviewedRevisionId || section.kind!==kind || section.decision?.outcome!=="rejected" || !section.decision.fieldRemarks?.length)return out;
  const byPath=new Map(section.decision.fieldRemarks.map(n=>[n.path,n.text]));
  for(const t of reviewFieldTargets(kind,editable)){
   const value=byPath.get(t.path);if(!value)continue;
   // Position-only rows must not acquire another contact's/equipment's comment
   // after a new version, local removal or reorder. The comment stays in the section banner.
   if(t.rowIndex!==undefined && (kind==="contacts"||kind==="production")){
    if(revisionId!==section.reviewedRevisionId && !corrected.has(t.formPath))continue;
    const group=t.path.split(".")[0]!,idx=t.rowIndex;
    const rows=(editable as Record<string,unknown[]>)[group],old=(original as Record<string,unknown[]>)[group];
    if(!old?.[idx] || JSON.stringify(rows?.[idx])!==JSON.stringify(old[idx]))continue;
   }
   out.set(t.formPath,value);
  }return out;
 },[section,kind,editable,original,revisionId,corrected]);
 return <Corrections.Provider value={corrected}><FieldNotes.Provider value={notes}>{children}</FieldNotes.Provider></Corrections.Provider>;
}
/** Замечание SME к полю (`review-note`); поле с замечанием подсвечено рамкой (`overrides.css`, `[data-review-field]`). */
export function ProfileFieldRemark({path, compact=false, quickAdd=false}:{path:string;compact?:boolean;quickAdd?:boolean}){
 const value=useFieldRemarkLookup()?.get(path), corrected=useContext(Corrections).has(path), t=useTranslations("manufacturerProfileWorkspace");
 const inReview = useContext(CompactReviewNotes);
 const controls = useContext(ContactReviewControls), target = compact ? controls?.target(path) : undefined;
 const msg = useTranslations();
 if (!value && quickAdd && target && controls?.add) return <GhostButton data-contact-add="" icon="plus"
   label={msg("smeReview.addFieldRemark", { field: msg(target.label) })} onClick={() => controls.add?.(target)} />;
 if ((inReview || compact) && value) return <FieldTip.Root><FieldTip.Trigger type="button" className="review-remark-trigger" aria-label={value} data-review-field={path} onClick={target && controls ? () => controls.reveal(target) : undefined}><Icon name="chat-text"/></FieldTip.Trigger><FieldTip.Portal><FieldTip.Positioner sideOffset={5} className="z-50"><FieldTip.Popup className="max-w-xs rounded-md bg-slate-900 px-3 py-2 text-xs text-white wrap-anywhere">{value}</FieldTip.Popup></FieldTip.Positioner></FieldTip.Portal></FieldTip.Root>;
 return value ? <aside className="mfr-feedback review-note" role="note" data-review-field={path}><Icon name="chat-text"/><span>{value}{corrected && <small className="mfr-corrected-field">{t("correctedField")}</small>}</span></aside>:null;
}
