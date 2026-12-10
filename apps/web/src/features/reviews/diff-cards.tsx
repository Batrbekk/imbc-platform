// sme-profile-review.js `diffCard`: one card per changed field with «Было» / «Стало» (P2-22, REV-05). Shared by the
// assigned SME's workbench and the read-only view of the same review, so both show the same pairs.
import type { ReactNode } from "react";
import { useTranslations } from "use-intl";
import { Badge } from "@/portal/ui/badge";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ProfileNotice } from "@/features/profile/profile-card";
import { Icon } from "@/portal/ui/icon";
import type { compareSection } from "./comparison";

export type ReviewDelta = ReturnType<typeof compareSection>;
type Field = NonNullable<ReviewDelta>[number];

export function ReviewVersionComparison({ delta, action, showSubmitted, children }: {
  delta: ReviewDelta;
  action?: (field: Field) => ReactNode;
  showSubmitted: boolean;
  children: ReactNode;
}) {
  const r = useTranslations("smeReview");
  // With no field pairs to compare the submitted section is the primary content.
  if (!delta?.length) return <>{!delta && <ProfileNotice title={r("noBaseline")} />}{children}</>;
  return (
    <>
      {delta.map((field) => (
        <article className="profile-card review-diff-card" key={field.key} data-diff-key={field.key}>
          <header>
            <div>
              <h3>{field.label}</h3>
              <Badge
                label={r(field.before === null ? "added" : field.after === null ? "removed" : "modified")}
                tone={field.before === null ? "success" : field.after === null ? "neutral" : "info"}
              />
            </div>
            {action?.(field)}
          </header>
          <div className="review-compare">
            {(["before", "after"] as const).map((side) => (
              <div className="review-value" data-version={side} key={side}>
                <small>{r(side)}</small>
                <p>{field[side] ?? r("noEntry")}</p>
              </div>
            ))}
          </div>
        </article>
      ))}
      <Collapsible defaultOpen={showSubmitted} className="review-submitted mfr-stack">
        <CollapsibleTrigger className="profile-card review-context-toggle">
          <span>{r("allData")}</span><Icon name="caret-down" />
        </CollapsibleTrigger>
        <CollapsibleContent keepMounted>{children}</CollapsibleContent>
      </Collapsible>
    </>
  );
}
