import { reviewFieldTargets, profileOwnReviewDetailsSchema, type ProfileOwnReviewDetails, type SectionKind } from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { createContext, useContext, useMemo, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { api } from "@/lib/api";
import { Icon } from "@/portal/ui/icon";
import { useOwnProfileAuthority } from "./scope";

type SectionReview = ProfileOwnReviewDetails["sections"][number];
const ReviewNotes = createContext<SectionReview | undefined>(undefined);
/** History always belongs to the reviewed revision. Match a surviving row by its identity, a file by its exact version. */
export function ReviewAnnotations({
  kind,
  returned,
  children,
}: {
  kind: SectionKind;
  returned: boolean;
  children: ReactNode;
}) {
  const scope = useOwnProfileAuthority("review"),
    q = useQuery({
      queryKey: scope.queryKey,
      enabled: returned && scope.allowed,
      queryFn: ({ signal }) =>
        scope.read(signal, async () =>
          profileOwnReviewDetailsSchema.parse(await api("/v1/profiles/own/review", { signal })),
        ),
    });
  const section =
    returned && scope.allowed && !scope.authorityDenied && !q.isError
      ? q.data?.sections.find((s) => s.kind === kind)
      : undefined;
  return <ReviewNotes.Provider value={section}>{children}</ReviewNotes.Provider>;
}
export function ProfileReviewNote({
  kind,
  id,
  objectId,
}: {
  kind: "document" | "certificate" | "file";
  id: string | null | undefined;
  objectId?: string;
}) {
  const section = useContext(ReviewNotes),
    t = useTranslations("profileReviewHistory");
  if (!id || !section?.reviewedRevisionId) return null;
  const item = section.items.find(
    (x) =>
      x.subject.kind === kind &&
      (x.subject.kind === "file"
        ? x.subject.fileVersionId === id && x.fileObjectId === objectId
        : x.stableIdentityId === id),
  );
  if (item?.decision?.outcome !== "rejected" || !item.decision.comment) return null;
  return (
    <div className="review-note" role="note">
      <Icon name="chat-text" />
      <div>
        <span className="text-xs">{t(section.appliesToCurrentRevision ? "current" : "previous")}</span>
        <p>{item.decision.comment}</p>
      </div>
    </div>
  );
}

const FieldNotes=createContext<ReadonlyMap<string,string>|undefined>(undefined);
export function FieldRemarkScope({kind,editable,original,revisionId,children}:{kind:SectionKind;editable:unknown;original:unknown;revisionId:string|null;children:ReactNode}){
 const section=useContext(ReviewNotes);
 const notes=useMemo(()=>{
  const out=new Map<string,string>();
  if(!section?.reviewedRevisionId || section.kind!==kind || section.decision?.outcome!=="rejected" || !section.decision.fieldRemarks?.length)return out;
  const byPath=new Map(section.decision.fieldRemarks.map(n=>[n.path,n.text]));
  for(const t of reviewFieldTargets(kind,editable)){
   const value=byPath.get(t.path);if(!value)continue;
   // Position-only rows must not acquire another contact's/equipment's comment
   // after a new version, local removal or reorder. The history remains available.
   if(t.rowIndex!==undefined && (kind==="contacts"||kind==="production")){
    if(revisionId!==section.reviewedRevisionId)continue;
    const group=t.path.split(".")[0]!,idx=t.rowIndex;
    const rows=(editable as Record<string,unknown[]>)[group],old=(original as Record<string,unknown[]>)[group];
    if(!old?.[idx] || JSON.stringify(rows?.[idx])!==JSON.stringify(old[idx]))continue;
   }
   out.set(t.formPath,value);
  }return out;
 },[section,kind,editable,original,revisionId]);
 return <FieldNotes.Provider value={notes}>{children}</FieldNotes.Provider>;
}
export function useFieldRemarkLookup(){return useContext(FieldNotes);}
export function ProfileFieldRemark({path}:{path:string}){
 const value=useFieldRemarkLookup()?.get(path);
 return value ? <aside className="mfr-feedback review-note" role="note" data-review-field={path}><Icon name="chat-text"/><span>{value}</span></aside>:null;
}
