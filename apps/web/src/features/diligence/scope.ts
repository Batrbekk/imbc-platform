import { ApiError } from "@/lib/api";

/** A confirmed opaque authorization/scope refusal cannot be cleared by another local edit. */
export function diligenceAuthorityLost(error: unknown): boolean {
  return error instanceof ApiError && [401, 403, 404].includes(error.status);
}
