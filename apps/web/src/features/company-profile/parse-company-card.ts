import {
  catalogInternalCompanySchema,
  catalogObserverCompanySchema,
  catalogPublicCompanySchema,
  companyPageSchema,
  type Role,
} from "@imbc/contracts";
import { ApiError } from "@/lib/api";

/** Enforce the requested company and the role's actual envelope for both display and downloads. */
export function parseCompanyCard(data: unknown, role: Role | undefined, profileId: string) {
  const card =
    !data || typeof data !== "object" || !("contractVersion" in data)
      ? companyPageSchema.parse(data)
      : role === "observer"
        ? catalogObserverCompanySchema.parse(data)
        : role === "operator"
          ? catalogPublicCompanySchema.parse(data)
          : catalogInternalCompanySchema.parse(data);
  const expected = profileId.toLowerCase();
  if (
    card.profileId.toLowerCase() !== expected ||
    ("published" in card && card.published && card.published.profileId.toLowerCase() !== expected)
  )
    throw new ApiError(404, "not_found", "Company does not match the requested profile");
  return card;
}
