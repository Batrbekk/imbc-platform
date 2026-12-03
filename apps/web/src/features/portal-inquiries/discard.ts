import { useEffect, useRef } from "react";
import type { PortalInquiryAttachment } from "@imbc/contracts";

export type Discard = { discard?: (fileId: string) => Promise<unknown> };
/** P1-03: a removed or abandoned upload is deleted on the server at once; a failure leaves it unbound and unseen. */
export function discardAll(client: Discard, files: readonly PortalInquiryAttachment[]) {
  for (const f of files) void client.discard?.(f.id).catch(() => undefined);
}
/**
 * P1-03: a form closed without sending discards its uploads. `keep` is true while a send is in flight or its outcome is
 * unknown (the server may already have bound the files) and after a confirmed send.
 */
export function useDiscardOnLeave(client: Discard, files: readonly PortalInquiryAttachment[], keep: () => boolean) {
  const latest = useRef({ client, files, keep });
  useEffect(() => {
    latest.current = { client, files, keep };
  });
  useEffect(
    () => () => {
      const { client: c, files: f, keep: k } = latest.current;
      if (!k()) discardAll(c, f);
    },
    [],
  );
}
