import { can } from "@imbc/contracts";
import { type QueryClient } from "@tanstack/react-query";
import { meKey, useMe, type Me } from "@/lib/session";
import type { AgarScope } from "./api";

export type AgarLane = "manufacturer" | "setup" | "inbox";
function scopeFor(me: Me | undefined, lane: AgarLane): AgarScope | null {
  if (!me?.gates.mfa || !me.gates.responsibility || me.gates.initialNdaRequired) return null;
  const account = me.user;
  const maker = account.role === "manufacturer" && account.organizationType === "manufacturer" &&
    can(account.role, "tier.request") !== null;
  const expert = account.role === "expert" && account.organizationType === "imbc";
  const staff = expert && (lane === "setup"
    ? can("expert", "imbc_records.edit") !== null && can("expert", "forecast.read", "f_forecast") !== null
    : can("expert", "imbc_records.read") !== null);
  if (lane === "manufacturer" ? !maker : !staff) return null;
  return { expectedAccountId: account.id, expectedOrganizationId: account.organizationId };
}

export const agarScopeKey = ({ expectedAccountId, expectedOrganizationId }: AgarScope) =>
  `${expectedAccountId}:${expectedOrganizationId}`;

export function useAgarAccess(lane: AgarLane) {
  const me = useMe({ revalidateSensitiveView: true });
  return {
    scope: scopeFor(me.data, lane),
    stamp: me.dataUpdatedAt,
    ready: me.isSuccess && me.fetchStatus === "idle",
    checking: me.isPending || me.fetchStatus !== "idle",
    error: me.error,
    refresh: me.refetch,
  };
}

export function currentAgarScope(client: QueryClient, scope: AgarScope, lane: AgarLane) {
  const state = client.getQueryState(meKey);
  const live = scopeFor(client.getQueryData<Me>(meKey), lane);
  return state?.status === "success" && state.fetchStatus === "idle" && live !== null &&
    agarScopeKey(live) === agarScopeKey(scope);
}
