import type { AGAR_PROGRAM_STATUSES } from "@imbc/contracts";

type Status = (typeof AGAR_PROGRAM_STATUSES)[number];
// `IMBC_DATA.agarStatuses` прототипа: рекомендации, реализация, оценка, приостановлены (KPI, полоса, легенда, расшифровка).
// Один порядок и тон для блока AGAR «Обзора» и реестра участников AGAR/CDP (features/agar-roster).
export const AGAR_STATUS_ORDER: readonly Status[] = ["recommendations_issued", "in_implementation", "under_assessment", "ceased"];
export const AGAR_STATUS_TONE: Record<Status, string> = { under_assessment: "assessment", recommendations_issued: "recommended", in_implementation: "implementation", ceased: "ceased" };
