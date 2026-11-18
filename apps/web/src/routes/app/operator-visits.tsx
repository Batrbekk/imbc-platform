import { useParams } from "react-router";
import { OperatorVisitsPage } from "@/features/operator-visits/page";
export function Component() {
  return <OperatorVisitsPage profileId={useParams().profileId ?? ""} staff={false} />;
}
