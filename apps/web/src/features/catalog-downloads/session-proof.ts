import { CATALOG_DOWNLOAD_CONTEXT_HEADER, catalogDownloadContext } from "@imbc/contracts";
import type { QueryClient } from "@tanstack/react-query";

import { api, ApiError } from "@/lib/api";
import { meKey, type Me } from "@/lib/session";

export type CatalogAuthority = { identity: string; proof: number };

const recovery = new WeakMap<object, CatalogAuthority>();
const refusedAuthority = () => new ApiError(409, "catalog_context_changed", "Catalog session could not be confirmed");

export const staleCatalogSession = (status: number, code?: unknown) =>
  status === 401 || (status === 409 && code === "catalog_context_changed");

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
        // A fresh read under the same recovered authority was refused again. Stay unverified
        // until the user retries rather than polling a contradictory server response.
        query.setState({
          status: "error",
          error: refusedAuthority(),
          errorUpdateCount: errors + 1,
          errorUpdatedAt: Date.now(),
        });
        return;
      }
      recovery.set(query, { identity, proof: count + 1 });
      // Invalidation/fetch status is published synchronously and closes every catalog view.
      void client.invalidateQueries({ queryKey: meKey, exact: true }, { cancelRefetch: false });
    },
  };
}

export async function readCatalog<T>(client: QueryClient, authority: CatalogAuthority, path: string, signal: AbortSignal) {
  const proof = catalogSessionProof(client, authority.identity, authority.proof);
  if (!proof || signal.aborted) throw refusedAuthority();
  try {
    return await api<T>(path, { signal, headers: { [CATALOG_DOWNLOAD_CONTEXT_HEADER]: authority.identity } });
  } catch (error) {
    if (error instanceof ApiError && staleCatalogSession(error.status, error.code)) {
      if (!signal.aborted) proof.refuse();
      // The app-wide handler for unrelated 401s must not restart this guarded recheck.
      throw refusedAuthority();
    }
    throw error;
  }
}
