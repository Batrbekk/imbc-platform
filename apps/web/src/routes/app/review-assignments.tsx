import {useSearchParams} from "react-router";
import {SmeAssignmentsPage} from "@/features/sme-tasks/pages";
import { ReviewQueuePage } from "@/features/reviews/queue";
export function ReviewAssignmentsPage(){const [p]=useSearchParams();return p.get("archive")==="1"?<ReviewQueuePage admin/>:<SmeAssignmentsPage/>;}
