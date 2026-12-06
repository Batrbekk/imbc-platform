import { useQuery } from "@tanstack/react-query";
import { catalogDownloadContext } from "@imbc/contracts";
import { z } from "zod";
import { api } from "@/lib/api";
import type { Me } from "@/lib/session";
import { REQUEST_REFRESH_MS, useLiveRefresh } from "@/lib/live-refresh";
const badgeSchema = z.strictObject({ unreadRepliedCount: z.int().nonnegative() });
export const inquiryNavKey = (identity: string) => ["inquiry-nav", identity] as const;
/** On the mailbox its scoped list supplies this figure; other screens only ask for the counter. */
export function useInquiryNavCount(me: Me | undefined, onMailbox: boolean, sessionReady: boolean) {
  const id = me ? catalogDownloadContext(me.user) : "",
    available =
      !!me &&
      sessionReady &&
      me.gates.mfa &&
      me.gates.responsibility &&
      !me.gates.initialNdaRequired &&
      ((me.user.role === "operator" && me.user.organizationType === "operator") ||
        (me.user.role === "manufacturer" && me.user.organizationType === "manufacturer"));
  const q = useQuery({
    queryKey: inquiryNavKey(id),
    enabled: available && !onMailbox,
    staleTime: REQUEST_REFRESH_MS,
    gcTime: REQUEST_REFRESH_MS,
    retry: false,
    queryFn: async ({ signal }) =>
      badgeSchema.parse(
        await api("/v1/inquiries/badge", { signal, passive: true, headers: { "x-imbc-inquiry-context": id } }),
      ).unreadRepliedCount,
  });
  // P1-№13: a navigation counter — may refresh quietly in an unfocused window.
  useLiveRefresh(
    available && !onMailbox,
    REQUEST_REFRESH_MS,
    () => q.refetch({ cancelRefetch: false, throwOnError: true }),
    { background: true },
  );
  return available && !q.isError ? q.data : undefined;
}
