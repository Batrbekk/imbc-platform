// sme-profile-review.js `diffCard`: one card per changed field with «Было» / «Стало» (P2-22, REV-05). Shared by the
// assigned SME's workbench and the read-only view of the same review, so both show the same pairs.
import type { ReactNode } from "react";
import { useTranslations } from "use-intl";
import { Badge } from "@/portal/ui/badge";
import type { compareSection } from "./comparison";

export type ReviewDelta = ReturnType<typeof compareSection>;
type Field = NonNullable<ReviewDelta>[number];

export function ReviewDiffCards({ delta, action }: { delta: ReviewDelta; action?: (field: Field) => ReactNode }) {
  const r = useTranslations("smeReview");
  if (!delta) return <p>{r("noBaseline")}</p>;
  if (!delta.length) return <p>{r("noChanges")}</p>;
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
    </>
  );
}
