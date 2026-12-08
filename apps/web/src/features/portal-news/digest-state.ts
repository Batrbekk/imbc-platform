import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { portalNewsDigest, type PortalNewsDigest, type PortalNewsDigestFrequency } from "@imbc/contracts";
import { api, ApiError } from "@/lib/api";

/** Server state of the news digest choice and its explicit email opt-in. */
export type DigestDraft = { emailEnabled: boolean; enabled: boolean; frequency: PortalNewsDigestFrequency };
const key = (actor: string) => ["portal-news", "digest", actor] as const;

export function useDigest(actor: string) {
  return useQuery({
    queryKey: key(actor),
    queryFn: async ({ signal }) => portalNewsDigest.parse(await api("/v1/news/digest", { signal })),
    retry: false,
    staleTime: 0,
  });
}

/** Saves the choice against the version that was read; a parallel change answers 409 and the caller reloads. */
export function useSaveDigest(actor: string) {
  const cache = useQueryClient();
  return async (current: PortalNewsDigest, next: DigestDraft): Promise<"saved" | "changed" | "failed"> => {
    try {
      const saved = portalNewsDigest.parse(
        await api("/v1/news/digest", {
          method: "PUT",
          json: { ...next, expectedVersion: current.version },
        }),
      );
      cache.setQueryData(key(actor), saved);
      void cache.invalidateQueries({ queryKey: ["portal-news", "digest-summary"] });
      return "saved";
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        void cache.invalidateQueries({ queryKey: key(actor) });
        return "changed";
      }
      return "failed";
    }
  };
}

/** Digest state with a local draft for the settings panel. */
export function useDigestDraft(actor: string) {
  const read = useDigest(actor);
  const [draft, setDraft] = useState<DigestDraft | null>(null);
  const current = read.data;
  const value: DigestDraft | null = draft ?? (current ? { emailEnabled: current.emailEnabled, enabled: current.enabled, frequency: current.frequency } : null);
  const changed = !!(draft && current && (draft.emailEnabled !== current.emailEnabled || draft.enabled !== current.enabled || draft.frequency !== current.frequency));
  return { read, value, changed, setDraft, reset: () => setDraft(null) };
}

