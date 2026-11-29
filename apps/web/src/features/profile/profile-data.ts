import { useEffect, useRef, type RefObject } from "react";
import {
  SECTION_KINDS,
  ownSectionsOverviewSchema,
  profileSubmissionStateSchema,
  type SectionKind,
} from "@imbc/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useLiveRefresh, useRefreshOrigin } from "@/lib/live-refresh";
import { isOwnProfileScopeCurrent, useOwnProfileAuthority } from "./scope";

export const SECTION_PATHS: Record<SectionKind, string> = Object.fromEntries(
  SECTION_KINDS.map((kind) => [kind, kind.replaceAll("_", "-")]),
) as Record<SectionKind, string>;
export const sectionPath = (kind: SectionKind) => `/profile/${SECTION_PATHS[kind]}`;
export function routeSection(path: string | undefined): SectionKind | null {
  return SECTION_KINDS.find((kind) => SECTION_PATHS[kind] === path) ?? null;
}
export function useOwnSections(passive?: RefObject<boolean>) {
  const scope = useOwnProfileAuthority("sections");
  const query = useQuery({
    queryKey: scope.queryKey,
    enabled: scope.allowed,
    queryFn: ({ signal }) =>
      scope.read(signal, async () =>
        ownSectionsOverviewSchema.parse(await api<unknown>("/v1/profiles/own/sections", { signal, passive: passive?.current })),
      ),
  });
  return { ...query, authorityDenied: scope.authorityDenied };
}

export function useSubmissionState(refreshRelated: () => Promise<unknown>) {
  const scope = useOwnProfileAuthority("submission");
  const client = useQueryClient();
  const origin = useRefreshOrigin();
  const passiveFingerprint = useRef<string | null>(null);
  const query = useQuery({
    queryKey: scope.queryKey,
    enabled: scope.allowed,
    queryFn: ({ signal }) => scope.read(signal, async () => {
      const passive = origin.passive.current;
      const data = profileSubmissionStateSchema.parse(
        await api<unknown>("/v1/profiles/own/submission", { signal, passive }),
      );
      passiveFingerprint.current = passive ? JSON.stringify(data) : null;
      return data;
    }),
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const previous = useRef<string | null>(null);
  const fingerprint = query.data ? JSON.stringify(query.data) : null;
  useLiveRefresh(scope.allowed && !scope.authorityDenied && Boolean(query.data?.activeAssignmentId), 5000, () => {
    if (query.isFetching) return;
    return origin.run(async () => {
      const { data } = await query.refetch({ cancelRefetch: false, throwOnError: true });
      if (data && JSON.stringify(data) !== fingerprint && isOwnProfileScopeCurrent(client, scope.identity)) {
        await refreshRelated();
      }
    });
  });
  useEffect(() => {
    if (fingerprint && previous.current && fingerprint !== previous.current) {
      // A scheduled change refreshes only the related views mounted by its caller, also passively.
      // Mark other cached views stale without reloading files or causing unrelated automatic reads.
      const refetchType = passiveFingerprint.current === fingerprint ? "none" : "active";
      void client.invalidateQueries({ queryKey: ["profile", "sections"], refetchType });
      void client.invalidateQueries({ queryKey: ["profile", "own"], refetchType });
      void client.invalidateQueries({ queryKey: ["profile", "review"], refetchType });
    }
    if (fingerprint) previous.current = fingerprint;
  }, [fingerprint, client]);
  return { ...query, authorityDenied: scope.authorityDenied };
}
