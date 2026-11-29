import type { OrganizationType, Role } from "@imbc/contracts";
import { CancelledError, useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";

import { api, ApiError } from "./api";
import { leaveApp } from "./leave-app";

export { authDestination } from "./auth-navigation";

export interface Me {
  portalForecastDocuments?: boolean;
  organizationName?: string;
  /** Confirmed publication of this manufacturer's own profile, after sign-in gates. */
  manufacturerProfilePublished?: boolean;
  manufacturerExtendedAccess?: boolean;
  /** Opaque comparison value, only returned for IMBC administrators; cannot authenticate a request. */
  adminSessionScope?: string;
  user: {
    id: string;
    email: string;
    fullName: string | null;
    role: Role;
    organizationId: string;
    organizationType: OrganizationType;
    locale: string;
  };
  ndaPortalEditor?:boolean;
  gates: { mfa: boolean; responsibility: boolean; initialNdaRequired?: boolean; ndaRenewalRequired?:boolean };
  /** Только для сведения: web его не читает, правило страницы после входа — `destinationFor` из @imbc/contracts. */
  homePath: string;
  otpDelivery?: "email" | "development_code";
}

export const meKey = ["auth", "me"] as const;

const meRequests = new WeakMap<object, number>();
/** A transport failure is never a Me value and never reaches the query cache. */
class MeReadFailure {
  constructor(readonly error: unknown) {}
}
type MeReadResult = Me | MeReadFailure;
interface MeCompletion {
  current: () => boolean;
  cancel: () => void;
  release: () => void;
}
const meCompletions = new WeakMap<object, MeCompletion>();

/**
 * Public structuralSharing runs synchronously inside Query.setData, before its dispatch.
 * Both transport outcomes pass this last fence; throwing an original failure here also
 * reaches Query's error dispatch in the same turn, without a rejected-promise gap.
 */
function commitMe(_previous: unknown, next: unknown): unknown {
  const completion = typeof next === "object" && next !== null ? meCompletions.get(next) : undefined;
  if (completion) {
    if (!completion.current()) {
      completion.cancel();
      throw new CancelledError({ silent: true, revert: false });
    }
    completion.release();
    meCompletions.delete(next as object);
  }
  if (next instanceof MeReadFailure) throw next.error;
  return next;
}

/** Keep a newer independent identity publication intact; cancellation changes no authority facts. */
async function readMe(client: QueryClient, signal: AbortSignal): Promise<MeReadResult> {
  const query = client.getQueryCache().find({ queryKey: meKey, exact: true });
  if (!query) throw new CancelledError({ silent: true, revert: false });
  const generation = (meRequests.get(query) ?? 0) + 1;
  meRequests.set(query, generation);
  const dataCount = query.state.dataUpdateCount, errorCount = query.state.errorUpdateCount;
  const lifetime = () => client.getQueryCache().find({ queryKey: meKey, exact: true }) === query &&
    meRequests.get(query) === generation;
  const current = () => lifetime() && !signal.aborted &&
    query.state.dataUpdateCount === dataCount && query.state.errorUpdateCount === errorCount;
  const cancel = () => {
    release();
    if (lifetime()) {
      // revert:true could restore the pre-request actor after a newer refusal.
      // The retryer may already be resolved: commitMe separately prevents that dispatch.
      void query.cancel({ silent: true, revert: false });
      if (query.state.fetchStatus !== "idle") query.setState({ fetchStatus: "idle" });
    }
  };
  const unsubscribe = client.getQueryCache().subscribe(event => {
    if (event.query !== query) return;
    if (event.type === "removed") { release(); return; }
    if (event.type === "updated" && !current()) cancel();
  });
  const release = () => { unsubscribe(); signal.removeEventListener("abort", unsubscribe); };
  signal.addEventListener("abort", unsubscribe, { once: true });
  let result: MeReadResult;
  try {
    // A session proof is not user activity (automatic focus/reconnect checks included).
    result = await api<Me>("/auth/me", { signal, passive: true });
  } catch (error) {
    result = new MeReadFailure(error);
  }
  if (!current()) { cancel(); throw new CancelledError({ silent: true, revert: false }); }
  meCompletions.set(result, { current, cancel, release });
  return result;
}

export function useMe(options?: { revalidateSensitiveView?: boolean }) {
  const client = useQueryClient();
  return useQuery<MeReadResult, Error, Me>({
    queryKey: meKey,
    queryFn: ({ signal }) => readMe(client, signal),
    structuralSharing: commitMe,
    select: result => {
      // commitMe throws failures before caching. Keep the public observer type Me.
      if (result instanceof MeReadFailure) throw result.error;
      return result;
    },
    retry: false,
    ...(options?.revalidateSensitiveView
      ? { staleTime: 0, refetchOnMount: "always", refetchOnWindowFocus: "always", refetchOnReconnect: "always" }
      : { staleTime: 60_000 }),
  });
}

export function useLogout() {
  const client = useQueryClient();
  const navigate = useNavigate();
  return useMutation({
    mutationFn: () => api<{ redirectTo: string }>("/auth/logout", { method: "POST" }),
    onSuccess: ({ redirectTo }) => {
      client.clear();
      // Адрес выхода из IdP обслуживает не SPA.
      leaveApp(redirectTo);
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 401) {
        client.clear();
        void navigate("/login", { replace: true });
      }
    },
  });
}
