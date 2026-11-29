import { profileOwnReviewDetailsSchema, type ProfileOwnReviewDetails, type SectionKind } from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { createContext, useContext, type ReactNode } from "react";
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
