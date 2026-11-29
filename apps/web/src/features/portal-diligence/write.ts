import { useEffect, useRef, useState } from "react";
import { ApiError } from "@/lib/api";

/** The same body/key can safely be retried after a lost receipt. Unmount cancels any publication into this view. */
export function useWrite<T, R>(send: (body: T, key: string) => Promise<R>, saved: (receipt: R) => void) {
  const active = useRef(false),
    busy = useRef(false),
    intent = useRef<{ key: string; body: T } | null>(null);
  const [saving, setSaving] = useState(false),
    [locked, setLocked] = useState(false),
    [error, setError] = useState<"saveFailed" | "conflict" | null>(null);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  async function submit(body: T) {
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    setError(null);
    const next = intent.current ?? { key: crypto.randomUUID(), body };
    intent.current = next;
    try {
      const receipt = await send(next.body, next.key);
      if (active.current) {
        intent.current = null;
        saved(receipt);
      }
    } catch (e) {
      if (active.current) {
        const known = e instanceof ApiError && e.status < 500 && ![408, 429].includes(e.status);
        if (known) intent.current = null;
        setLocked(!known);
        setError(e instanceof ApiError && e.status === 409 ? "conflict" : "saveFailed");
      }
    } finally {
      busy.current = false;
      if (active.current) setSaving(false);
    }
  }
  return { submit, saving, locked, error };
}
