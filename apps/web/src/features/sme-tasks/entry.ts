import type { SmeTaskItem } from "@imbc/contracts";
export const entry = (row: SmeTaskItem) =>
  row.kind === "initial_profile" || row.kind === "profile_changes"
    ? "/reviews/assignments/" + row.id
    : row.kind === "site_inspection"
      ? "/reviews/site-inspection/" + row.profileId + "/" + row.id
      : row.kind === "agar_assessment"
        ? "/reviews/agar-assessment/" + row.profileId + "/" + row.id
        : "/imbc/due-diligence/tasks?task=" + row.id + (row.closedAt ? "&status=completed" : "");
