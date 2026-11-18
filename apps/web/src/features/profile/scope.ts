import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { ApiError } from "@/lib/api";
import { meKey, useMe, type Me } from "@/lib/session";

export function profileScopeIdentity(me: Me | undefined): string {
  return JSON.stringify([
    me?.user.id ?? null,
    me?.user.organizationId ?? null,
    me?.user.role ?? null,
    me?.user.organizationType ?? null,
  ]);
}

/** Own-profile memory and late completions belong to the freshly observed actor and organization. */
export function useOwnProfileScope(...parts: readonly (string | number | null)[]) {
  const me = useMe();
  const identity = profileScopeIdentity(me.data);
  const allowed =
    !me.isError &&
    me.data?.user.role === "manufacturer" &&
    me.data.user.organizationType === "manufacturer" &&
    me.data.gates.mfa &&
    me.data.gates.responsibility;
  return { identity, allowed, queryKey: ["profile", ...parts, identity] as const };
}

export function isOwnProfileScopeCurrent(client: QueryClient, identity: string): boolean {
  const me = client.getQueryData<Me>(meKey);
  return (
    client.getQueryState(meKey)?.status === "success" &&
    profileScopeIdentity(me) === identity &&
    me?.user.role === "manufacturer" &&
    me.user.organizationType === "manufacturer" &&
    me.gates.mfa &&
    me.gates.responsibility
  );
}

/** A transport failure cannot reverse a confirmed refusal; only a fresh scoped read can. */
export function useOwnProfileAuthority(...parts: readonly (string | number | null)[]) {
  const scope = useOwnProfileScope(...parts);
  const client = useQueryClient();
  const authorityKey = ["profile-authority", scope.identity, ...parts] as const;
  const authority = useQuery({
    queryKey: authorityKey,
    enabled: false,
    // This observer holds an in-memory refusal latch, not a server resource.
    queryFn: () => {
      const saved = client.getQueryData<boolean>(authorityKey);
      if (typeof saved === "boolean") return saved;
      const error = client.getQueryState(scope.queryKey)?.error;
      return error instanceof ApiError && [401, 403, 404].includes(error.status);
    },
    initialData: () => {
      const error = client.getQueryState(scope.queryKey)?.error;
      return error instanceof ApiError && [401, 403, 404].includes(error.status);
    },
  });
  async function read<T>(signal: AbortSignal, load: () => Promise<T>): Promise<T> {
    try {
      const data = await load();
      if (!signal.aborted && isOwnProfileScopeCurrent(client, scope.identity)) {
        client.setQueryData(authorityKey, false);
      }
      return data;
    } catch (error) {
      if (
        !signal.aborted &&
        isOwnProfileScopeCurrent(client, scope.identity) &&
        error instanceof ApiError &&
        [401, 403, 404].includes(error.status)
      ) {
        client.setQueryData(authorityKey, true);
      }
      throw error;
    }
  }
  return { ...scope, authorityDenied: authority.data, read };
}
