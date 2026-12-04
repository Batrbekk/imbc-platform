import { CATALOG_DOWNLOAD_CONTEXT_HEADER, catalogDownloadContext } from "@imbc/contracts";
import { type QueryClient, useIsFetching } from "@tanstack/react-query";
import { useCallback, useSyncExternalStore } from "react";

import { api, ApiError } from "@/lib/api";
import { meKey, type Me } from "@/lib/session";

export type CatalogAuthority = { identity: string; proof: number };

const recovery = new WeakMap<object, CatalogAuthority>();
const refusedAuthority = () => new ApiError(409, "catalog_context_changed", "Catalog session could not be confirmed");

export const staleCatalogSession = (status: number, code?: unknown) =>
  status === 401 || (status === 409 && code === "catalog_context_changed");

/** Catalog views need this marker even when Me's status, fetch status and data do not change. */
export function useCatalogSessionInvalidated(client: QueryClient) {
  const subscribe = useCallback((update: () => void) => client.getQueryCache().subscribe(event => {
    const key = event.query.queryKey;
    if ((event.type === "updated" || event.type === "removed") &&
      key.length === meKey.length && meKey.every((part, index) => key[index] === part)) update();
  }), [client]);
  return useSyncExternalStore(subscribe, () => client.getQueryState(meKey)?.isInvalidated === true);
}

/**
 * Catalogue reads keyed by the account rather than by the Me revision wait while Me is rechecked or refused: a read during
 * the recheck would be refused as a changed session. The view keeps its shown data meanwhile (owner's remarks 03.12.2026).
 */
export function useSessionSettled(client: QueryClient) {
  const checking = useIsFetching({ queryKey: meKey, exact: true });
  const invalidated = useCatalogSessionInvalidated(client);
  return checking === 0 && !invalidated;
}

/** The current Me revision as a read's proof, taken when the read starts. */
export const currentAuthority = (client: QueryClient, identity: string): CatalogAuthority =>
  ({ identity, proof: client.getQueryState(meKey)?.dataUpdateCount ?? 0 });

/** A stale response from an old actor must not suppress a newer, independently confirmed session. */
export function catalogSessionProof(client: QueryClient, identity: string, proof?: number) {
  const cache = client.getQueryCache();
  const query = cache.find<Me>({ queryKey: meKey, exact: true });
  if (!query) return;
  const count = query.state.dataUpdateCount, errors = query.state.errorUpdateCount;
  const current = () => {
    const { data, status, fetchStatus, dataUpdateCount, errorUpdateCount, isInvalidated } = query.state;
    return cache.find({ queryKey: meKey, exact: true }) === query &&
      status === "success" && fetchStatus === "idle" && !isInvalidated &&
      dataUpdateCount === count && errorUpdateCount === errors && (proof === undefined || count === proof) &&
      data?.gates.mfa && data.gates.responsibility && !data.gates.initialNdaRequired &&
      catalogDownloadContext(data.user) === identity;
  };
  if (!current()) return;
  return {
    query,
    current,
    refuse(interactive = false) {
      if (!current()) return;
      const previous = recovery.get(query);
      if (!interactive && previous?.identity === identity && previous.proof === count) {
        // A second conflicting catalog response suspends this proof without asserting that
        // Me denied the actor. Keep uncertain same-owner write intent hidden until Retry.
        void client.invalidateQueries({ queryKey: meKey, exact: true, refetchType: "none" });
        return;
      }
      recovery.set(query, { identity, proof: count + 1 });
      // Invalidation/fetch status is published synchronously and closes every catalog view.
      void client.invalidateQueries({ queryKey: meKey, exact: true }, { cancelRefetch: false });
    },
  };
}

/** `init` — запись-предпросмотр (`POST` с телом JSON): разбор отказа сеанса тот же, что у чтения. */
export async function readCatalog<T>(
  client: QueryClient,
  authority: CatalogAuthority,
  path: string,
  signal: AbortSignal,
  init?: { method?: "POST"; json?: unknown; headers?: Record<string,string> },
) {
  const proof = catalogSessionProof(client, authority.identity, authority.proof);
  if (!proof || signal.aborted) throw refusedAuthority();
  try {
    return await api<T>(path, { ...init, signal, headers: { ...init?.headers, [CATALOG_DOWNLOAD_CONTEXT_HEADER]: authority.identity } });
  } catch (error) {
    if (error instanceof ApiError && staleCatalogSession(error.status, error.code)) {
      if (!signal.aborted) proof.refuse();
      // The app-wide handler for unrelated 401s must not restart this guarded recheck.
      throw refusedAuthority();
    }
    throw error;
  }
}
