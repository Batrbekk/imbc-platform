import {
  catalogDownloadContext,
  CATALOG_DOWNLOAD_CONTEXT_HEADER,
  surveySiteChoicesSchema,
  type SurveySiteOption,
} from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "@/lib/api";
import { surveyRequestPath } from "./api";
export function useInspectionSites(
  account: string,
  organizationId: string,
  profile: string | undefined,
  intent: string | null,
) {
  const context = catalogDownloadContext({
    id: account,
    organizationId,
    role: "manufacturer",
    organizationType: "manufacturer",
  });
  const [selection, set] = useState<{ intent: string; key: string } | null>(null);
  const q = useQuery({
    queryKey: ["survey-site-options", context, profile, intent],
    enabled: !!intent && !!profile,
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      const v = surveySiteChoicesSchema.parse(
        await api(surveyRequestPath(profile!) + "/sites", {
          signal,
          passive: true,
          headers: { [CATALOG_DOWNLOAD_CONTEXT_HEADER]: context },
        }),
      );
      if (v.profileId !== profile) throw Error("Company changed");
      return v.sites;
    },
  });
  const list = q.isError || q.isFetching ? [] : (q.data ?? []),
    key = (s: SurveySiteOption) => s.revisionId + "|" + s.siteId;
  const selected =
    selection?.intent === intent
      ? list.find((s) => key(s) === selection?.key)
      : list.length === 1
        ? list[0]
        : undefined;
  return {
    context,
    list,
    selected,
    pending: q.isFetching,
    failed: q.isError,
    set: (id: string) => {
      if (intent) set({ intent, key: id });
    },
    key,
  };
}
