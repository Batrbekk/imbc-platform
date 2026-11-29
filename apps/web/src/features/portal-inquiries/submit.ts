import { useEffect, useRef, useState } from "react";
import { type PortalInquiryDetail } from "@imbc/contracts";
import { ApiError } from "@/lib/api";
import { refused, type Transport } from "./client";

/** A lost receipt never creates another message: retry the original payload with the original key. */
export function useSubmit(
  client: Transport,
  id: string | null,
  onSuccess: (detail: PortalInquiryDetail) => void,
  onRefused: (e: unknown) => void,
) {
  const [sending, setSending] = useState(false),
    [uncertain, setUncertain] = useState(false),
    [failed, setFailed] = useState(false);
  const pending = useRef<{ key: string; body: unknown } | null>(null),
    busy = useRef(false),
    alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  async function submit(body: unknown) {
    if (busy.current) return;
    busy.current = true;
    setSending(true);
    setFailed(false);
    const intent = pending.current ?? { key: crypto.randomUUID(), body };
    pending.current = intent;
    try {
      const detail = await client.send(id, intent.body, intent.key);
      if (!alive.current) return;
      pending.current = null;
      setUncertain(false);
      onSuccess(detail);
    } catch (e) {
      if (!alive.current) return;
      if (refused(e)) {
        onRefused(e);
        return;
      }
      const unknown = !(e instanceof ApiError) || e.status >= 500 || e.status === 408 || e.status === 429;
      if (!unknown) pending.current = null;
      setUncertain(unknown);
      setFailed(true);
    } finally {
      busy.current = false;
      if (alive.current) setSending(false);
    }
  }
  return { submit, sending, uncertain, failed };
}
