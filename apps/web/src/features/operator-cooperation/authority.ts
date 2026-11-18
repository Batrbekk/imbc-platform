import { ApiError } from "@/lib/api";
import type { Me } from "@/lib/session";
import type { CooperationActor } from "./api";
export const cooperationTerminal = (e: unknown) => e instanceof ApiError && [401, 403, 404].includes(e.status);
export const sameCooperationActor = (me: Me | undefined, actor: CooperationActor) =>
  !!me &&
  me.gates.mfa &&
  me.gates.responsibility &&
  me.user.id === actor.id &&
  me.user.organizationId === actor.organizationId &&
  me.user.organizationType === actor.organizationType &&
  me.user.role === actor.role;
