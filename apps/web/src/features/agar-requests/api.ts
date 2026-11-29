import {
  agarApplicabilityDecisionSchema,
  agarApplicabilityQuerySchema,
  agarApplicabilityReadSchema,
  agarApplicabilityReceiptSchema,
  agarRequestEligibilityQuerySchema,
  agarRequestEligibilitySchema,
  agarRequestInboxQuerySchema,
  agarRequestInboxSchema,
  agarRequestReceiptSchema,
  agarRequestSubmitSchema,
  agarVerifiedProductChoiceQuerySchema,
  agarVerifiedProductChoicesSchema,
  type AgarApplicabilityDecision,
} from "@imbc/contracts";
import { z } from "zod";
import { api, ApiError } from "@/lib/api";

export type AgarScope = {
  expectedAccountId: string;
  expectedOrganizationId: string;
};
export type RequestAttempt = Readonly<{
  scope: AgarScope;
  profileId: string;
  productLineIdentityId: string;
  eligibilityToken: string;
  key: string;
}>;
const uuid = z.uuid();
const makerPath = (product: string) => `/v1/profiles/own/agar-requests/${uuid.parse(product)}`;
const setupPath = (profile: string, product: string) =>
  `/v1/profiles/${uuid.parse(profile)}/agar-applicability/${uuid.parse(product)}`;
const unavailable = () => new ApiError(503, "invalid_response", "");
const changed = () => new ApiError(409, "agar_request_account_changed", "");
function checked<T>(schema: z.ZodType<T>, raw: unknown): T {
  const result = schema.safeParse(raw);
  if (!result.success) throw unavailable();
  return result.data;
}
const matches = (scope: AgarScope, actual: AgarScope) =>
  scope.expectedAccountId === actual.expectedAccountId && scope.expectedOrganizationId === actual.expectedOrganizationId;
function bound<T extends { reviewer: AgarScope }>(scope: AgarScope, value: T): T {
  if (!matches(scope, value.reviewer)) throw changed();
  return value;
}

export const freshAgar = {
  staleTime: 0, gcTime: 0, retry: false,
  refetchOnMount: "always", refetchOnWindowFocus: "always", refetchOnReconnect: "always",
} as const;
export const makerAgarKey = (scope: AgarScope, profile: string) =>
  ["agar-request", "manufacturer", scope.expectedAccountId, scope.expectedOrganizationId, profile] as const;
export const setupAgarKey = (scope: AgarScope, profile: string, product: string) =>
  ["agar-request", "applicability", scope.expectedAccountId, scope.expectedOrganizationId, profile, product] as const;
export const inboxAgarKey = (scope: AgarScope) =>
  ["agar-request", "inbox", scope.expectedAccountId, scope.expectedOrganizationId] as const;

export async function verifiedProducts(scope: AgarScope, profileId: string, signal: AbortSignal) {
  const query = new URLSearchParams(agarVerifiedProductChoiceQuerySchema.parse({ ...scope, expectedProfileId: profileId }));
  const value = bound(scope, checked(agarVerifiedProductChoicesSchema,
    await api(`/v1/profiles/own/sections/products/verified/agar-choices?${query}`, { signal, passive: true })));
  if (value.profileId !== profileId) throw changed();
  return value;
}
export async function readEligibility(scope: AgarScope, profile: string, product: string,
  expectedRevisionId: string, expectedMainRevisionId: string, signal: AbortSignal) {
  const query = new URLSearchParams(agarRequestEligibilityQuerySchema.parse({ ...scope, expectedRevisionId, expectedMainRevisionId }));
  const value = bound(scope, checked(agarRequestEligibilitySchema,
    await api(`${makerPath(product)}?${query}`, { signal, passive: true })));
  if (value.productLineIdentityId !== product || (value.profileId !== null && value.profileId !== profile)) throw changed();
  return value;
}
export async function requestAgar(attempt: RequestAttempt, signal: AbortSignal) {
  const value = checked(agarRequestReceiptSchema, await api(makerPath(attempt.productLineIdentityId), {
    method: "POST", signal, headers: { "Idempotency-Key": uuid.parse(attempt.key) },
    json: agarRequestSubmitSchema.parse({ ...attempt.scope, eligibilityToken: attempt.eligibilityToken }),
  }));
  if (value.profileId !== attempt.profileId || value.productLineIdentityId !== attempt.productLineIdentityId) throw changed();
  return value;
}
export async function readApplicability(scope: AgarScope, profile: string, product: string, search: string,
  after: string | null, signal: AbortSignal) {
  const args = { ...scope, ...(search ? { q: search } : {}), ...(after ? { after } : {}) };
  agarApplicabilityQuerySchema.parse(args);
  const query = new URLSearchParams(args);
  const value = bound(scope, checked(agarApplicabilityReadSchema,
    await api(`${setupPath(profile, product)}?${query}`, { signal, passive: true })));
  if (value.profileId !== profile || value.productLineIdentityId !== product) throw changed();
  return value;
}
export async function decideApplicability(profile: string, product: string, input: AgarApplicabilityDecision, signal: AbortSignal) {
  const value = bound(input, checked(agarApplicabilityReceiptSchema, await api(setupPath(profile, product), {
    method: "POST", signal, json: agarApplicabilityDecisionSchema.parse(input),
  })));
  if (value.profileId !== profile || value.productLineIdentityId !== product || value.technicalProductId !== input.technicalProductId)
    throw changed();
  return value;
}
export async function readInbox(scope: AgarScope, after: string | null, signal: AbortSignal) {
  const args = { ...scope, ...(after ? { after } : {}) };
  agarRequestInboxQuerySchema.parse(args);
  const query = new URLSearchParams(args);
  // Also runs on a new session proof stamp, which is not necessarily caused by a user action.
  return bound(scope, checked(agarRequestInboxSchema,
    await api(`/v1/imbc/agar-requests?${query}`, { signal, passive: true })));
}

export function lostAgarAuthority(error: unknown): boolean {
  return error instanceof ApiError && ([401, 403].includes(error.status) || error.code === "agar_request_account_changed");
}
