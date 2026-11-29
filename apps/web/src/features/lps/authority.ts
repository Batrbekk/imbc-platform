import { LPS_STAFF_ROLES, can } from "@imbc/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { createContext, useContext } from "react";
import { ApiError } from "@/lib/api";
import { meKey, type Me } from "@/lib/session";

export function lpsIdentity(me: Me | undefined) {
  return JSON.stringify([me?.user.id, me?.user.organizationId, me?.user.organizationType,
    me?.user.role, me?.gates.mfa, me?.gates.responsibility]);
}

export function isLpsStaff(me: Me | undefined): me is Me {
  return !!me && me.user.organizationType === "imbc" && me.gates.mfa && me.gates.responsibility &&
    LPS_STAFF_ROLES.some(role => role === me.user.role) && !!can(me.user.role, "lps.read");
}

export function isLpsDenial(error: unknown) {
  return error instanceof ApiError && [401, 403, 404].includes(error.status);
}

export interface LpsAuthority {
  me: Me | undefined;
  visible: boolean;
  readOnlyViewport?: boolean;
  error: unknown;
  key: readonly string[];
  read: <T>(signal: AbortSignal, load: () => Promise<T>) => Promise<T>;
  write: <T>(load: () => Promise<T>, signal?: AbortSignal) => Promise<T>;
  recover: (proof: (signal: AbortSignal) => Promise<void>) => Promise<void>;
}

export const mayLinkProfile = (authority:LpsAuthority) => Boolean(authority.visible && authority.me && can(authority.me.user.role,"catalog.search") && can(authority.me.user.role,"profile.read"));

export const LpsAuthorityContext = createContext<LpsAuthority | null>(null);

export function useLpsAuthority() {
  const value = useContext(LpsAuthorityContext);
  if (!value) throw new Error("LPS authority boundary missing");
  return value;
}

export function useLpsCurrentIdentity(identity: string) {
  const client = useQueryClient();
  return () => client.getQueryState(meKey)?.status === "success" &&
    isLpsStaff(client.getQueryData<Me>(meKey)) && lpsIdentity(client.getQueryData<Me>(meKey)) === identity;
}
