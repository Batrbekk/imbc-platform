import {
  AGAR_ASSESSMENT_STATUS_HEADER,
  ownAgarAssessmentStatusListSchema,
  type ManufacturerPortal,
} from "@imbc/contracts";
import { api, ApiError } from "@/lib/api";

/** Query key prefix of the manufacturer's «Развитие» reads, bound to the account, organisation and profile. */
export const developmentKey = (v: ManufacturerPortal) =>
  ["manufacturer-development", v.accountId, v.organizationId, v.profileId] as const;
/** The product AGAR/CDP records of «Развитие»; A-26: «Обзор» reads the same page 1 under the same key (one cache entry). */
export const agarRecordsKey = (v: ManufacturerPortal, offset: number) =>
  [...developmentKey(v), "records", offset] as const;
export async function readAgarRecords(v: ManufacturerPortal, offset: number, signal: AbortSignal) {
  const result = ownAgarAssessmentStatusListSchema.parse(
    await api("/v1/profiles/own/agar-cdp-statuses?offset=" + offset + "&limit=25", {
      signal,
      passive: true,
      headers: { [AGAR_ASSESSMENT_STATUS_HEADER]: "1" },
    }),
  );
  if (result.profileId !== v.profileId || result.offset !== offset) throw new ApiError(403, "forbidden", "");
  return result;
}
