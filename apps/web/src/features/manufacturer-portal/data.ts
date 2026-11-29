import { manufacturerPortalSchema } from "@imbc/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useOwnProfileAuthority } from "@/features/profile/scope";
import { api, ApiError } from "@/lib/api";
import { useLiveRefresh, useRefreshOrigin, WORKFLOW_REFRESH_MS } from "@/lib/live-refresh";
import { meKey, useMe } from "@/lib/session";

export function useManufacturerPortal() {
  const me = useMe(),
    client = useQueryClient(),
    scope = useOwnProfileAuthority("manufacturer-portal"),
    origin = useRefreshOrigin();
  const enabled = scope.allowed && !me.data?.gates.initialNdaRequired;
  const q = useQuery({
    queryKey: scope.queryKey,
    enabled,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: ({ signal }) =>
      scope.read(signal, async () => {
        const value = manufacturerPortalSchema.parse(
          await api<unknown>("/v1/profiles/own/portal", { signal, passive: origin.passive.current }),
        );
        if (value.accountId !== me.data?.user.id || value.organizationId !== me.data?.user.organizationId)
          throw new ApiError(403, "forbidden", "");
        return value;
      }),
  });
  useLiveRefresh(enabled && !scope.authorityDenied, WORKFLOW_REFRESH_MS, () =>
    origin.run(async () => {
      const { data } = await q.refetch({ cancelRefetch: false, throwOnError: true });
      if (data && data.expanded !== me.data?.manufacturerExtendedAccess)
        await client.invalidateQueries({ queryKey: meKey, exact: true });
    }),
  );
  return {
    view: enabled && !q.isError && !scope.authorityDenied ? q.data : undefined,
    pending: enabled && q.isPending,
    refetch: q.refetch,
  };
}
