import { useParams, useSearchParams } from "react-router";
import { z } from "zod";
import { ReviewWorkbenchPage } from "@/features/reviews/workbench";
import { ReviewObservationPage } from "@/features/reviews/observation";
import { ReviewFailure } from "@/features/reviews/feedback";
import { ApiError } from "@/lib/api";
export function ReviewPage() {
  const { assignmentId = "" } = useParams();
  // REV-02, REV-03: `?view=1` — чужая или закрытая проверка только на просмотр.
  const [params] = useSearchParams();
  if (!z.uuid().safeParse(assignmentId).success) return <ReviewFailure error={new ApiError(404, "not_found", "")} />;
  return params.get("view") === "1"
    ? <ReviewObservationPage key={assignmentId} assignmentId={assignmentId} />
    : <ReviewWorkbenchPage key={assignmentId} assignmentId={assignmentId} />;
}
