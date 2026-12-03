import { catalogDownloadContext, smeTaskPageSchema } from "@imbc/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Me } from "@/lib/session";
import { meKey } from "@/lib/session";
import { readCatalog, useCatalogSessionInvalidated } from "@/features/catalog-downloads/session-proof";
import { WORKFLOW_REFRESH_MS } from "@/lib/live-refresh";
import { busyRetryDelay, retryBusyRead } from "./busy-retry";
/** Matches SmeTasks.updateBadge: every open task regardless of assignee. */
export function useSmeNavCount(me: Me | undefined, allowed: boolean) {
  const cache = useQueryClient(),
    invalid = useCatalogSessionInvalidated(cache),
    identity = me ? catalogDownloadContext(me.user) : "",
    proof = cache.getQueryState(meKey)?.dataUpdateCount ?? 0;
  const enabled =
    !!me &&
    allowed &&
    !invalid &&
    me.user.role === "expert" &&
    me.user.organizationType === "imbc" &&
    me.gates.mfa &&
    me.gates.responsibility &&
    !me.gates.initialNdaRequired;
  const q = useQuery({
    queryKey: ["sme-workspace", identity, proof, "nav-count"],
    enabled,
    queryFn: async ({ signal }) => {
      const v = smeTaskPageSchema.parse(
        await readCatalog(cache, { identity, proof }, "/v1/sme/tasks?tab=all&limit=1", signal),
      );
      return v.tabs.all - v.tabs.done;
    },
    gcTime: 0,
    retry: retryBusyRead,
    retryDelay: busyRetryDelay,
    refetchInterval: enabled ? WORKFLOW_REFRESH_MS : false,
  });
  return enabled && q.isSuccess && !q.isError ? q.data : undefined;
}
