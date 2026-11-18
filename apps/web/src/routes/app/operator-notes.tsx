import { useParams } from "react-router";
import { OperatorNotesPage } from "@/features/operator-notes/page";
export function Component() {
  return <OperatorNotesPage profileId={useParams().profileId ?? ""} />;
}
