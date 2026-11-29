import type { SmeTaskItem } from "@imbc/contracts";
export const entry = (row: SmeTaskItem) =>
  row.kind === "initial_profile" || row.kind === "profile_changes"
    ? "/reviews/assignments/" + row.id
    : row.kind === "site_inspection"
      ? "/imbc/profiles/" + row.profileId + "/site-surveys"
      : row.kind === "agar_assessment"
        ? "/imbc/profiles/" + row.profileId + "/agar-cdp?product=" + row.productId
        : "/imbc/due-diligence/tasks?task=" + row.id + (row.closedAt ? "&status=completed" : "");
