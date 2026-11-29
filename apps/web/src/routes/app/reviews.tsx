import {useSearchParams} from "react-router";
import {SmeTasksPage} from "@/features/sme-tasks/pages";
import { ReviewQueuePage } from "@/features/reviews/queue";
export function ReviewsPage(){const [p]=useSearchParams();return p.get("archive")==="1"?<ReviewQueuePage/>:<SmeTasksPage/>;}
