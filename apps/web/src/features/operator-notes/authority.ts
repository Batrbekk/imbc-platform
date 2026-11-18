import { ApiError } from "@/lib/api";
import type { Me } from "@/lib/session";
export const terminal = (error: unknown) => error instanceof ApiError && [401, 403, 404].includes(error.status);

/** A locale/name refresh is harmless; persisted identity, tenancy, role and gates are authority. */
export function sameNotesActor(me: Me | undefined, actor: Me["user"]): boolean {
  return !!me &&
    me.user.id === actor.id &&
    me.user.organizationId === actor.organizationId &&
    me.user.organizationType === actor.organizationType &&
    me.user.role === actor.role &&
    me.gates.mfa && me.gates.responsibility;
}
