import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { SMALL_SCREEN_QUERY, useSmallScreen } from "@/portal/ui/use-small-screen";
import { api, ApiError } from "@/lib/api";
import { meKey, useMe, type Me } from "@/lib/session";
import { isLpsDenial, isLpsStaff, lpsIdentity, LpsAuthorityContext, useLpsCurrentIdentity } from "./authority";

export function LpsStaffBoundary({ children }: { children: ReactNode }) {
  // sme.js `projects()`: no editing on a phone (≤ 768 px) — for the expert, the director and, by ADM-02, the administrator.
  const me = useMe(), mobile=useSmallScreen(), readOnlyViewport=mobile && (me.data?.user.role==="director" || me.data?.user.role==="expert" || me.data?.user.role==="administrator");
  return <ScopedBoundary key={lpsIdentity(me.data)+":"+readOnlyViewport} readOnlyViewport={readOnlyViewport} me={me}>{children}</ScopedBoundary>;
}

function ScopedBoundary({ me, readOnlyViewport, children }: { me: ReturnType<typeof useMe>; readOnlyViewport:boolean; children: ReactNode }) {
  const client = useQueryClient(), identity = lpsIdentity(me.data), current = useLpsCurrentIdentity(identity);
  // A new visit or A -> B -> A transition never reuses a previous private cache or draft.
  const [epoch] = useState(() => crypto.randomUUID());
  const key = ["lps", identity, epoch] as const, latchKey = ["lps-authority", identity, epoch] as const;
  const runtime = useRef({ alive: true, revision: 0, recoveries: new Set<AbortController>() });
  const latch = useQuery<unknown>({ queryKey: latchKey, enabled: false, gcTime: 0,
    initialData: null, queryFn: () => client.getQueryData(latchKey) ?? null });
  // Restore this visit before descendant query passive effects reattach in StrictMode.
  // Cleanup still retires its revision, cancels IO and removes its cache subscription.
  useLayoutEffect(() => {
    const guard = runtime.current;
    guard.alive = true;
    const unsubscribe = client.getQueryCache().subscribe(event => {
      if (event.type !== "updated" || JSON.stringify(event.query.queryKey) !== JSON.stringify(meKey)) return;
      // Fetch start retains the previous error while Retry checks Me; it is not a new refusal.
      if (!["success", "error", "setState"].includes(event.action.type)) return;
      const state = event.query.state;
      const different = lpsIdentity(state.data as Me | undefined) !== identity;
      if (!different && state.status !== "error") return;
      guard.revision++;
      if (different) for (const controller of guard.recoveries) controller.abort();
      // Observe the cache event itself, including an A -> B -> A transition batched by React.
      const remembered = client.getQueryData(["lps-authority", identity, epoch]);
      if (!isLpsDenial(remembered)) client.setQueryData(["lps-authority", identity, epoch],
        different ? new ApiError(403, "forbidden", "forbidden") : state.error);
    });
    return () => {
      unsubscribe();
      guard.alive = false;
      guard.revision++;
      for (const controller of guard.recoveries) controller.abort();
      guard.recoveries.clear();
      void client.cancelQueries({ queryKey: ["lps", identity, epoch] });
    };
  }, [client, identity, epoch]);
  const visible = isLpsStaff(me.data) && !me.isError && latch.data === null;
  const error = latch.data ?? me.error ?? new ApiError(403, "forbidden", "forbidden");
  const aborted = () => new DOMException("LPS scope no longer current", "AbortError");
  const valid = () => runtime.current.alive && current();
  function deny(error: unknown) {
    if (runtime.current.alive && isLpsDenial(error)) {
      runtime.current.revision++;
      client.setQueryData(latchKey, error);
    }
  }
  async function read<T>(signal: AbortSignal, load: () => Promise<T>): Promise<T> {
    if (signal.aborted || !valid()) throw aborted();
    const revision = runtime.current.revision;
    try {
      const result = await load();
      if (signal.aborted || !valid() || revision !== runtime.current.revision) throw aborted();
      // An ordinary success cannot reverse a confirmed refusal from another request.
      return result;
    } catch (error) {
      if (!signal.aborted && valid() && revision === runtime.current.revision) deny(error);
      throw error;
    }
  }
  async function write<T>(load: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (readOnlyViewport || (me.data?.user.role === "director" && window.matchMedia(SMALL_SCREEN_QUERY).matches) || signal?.aborted || !valid() || client.getQueryData(latchKey) !== null) throw aborted();
    const revision = runtime.current.revision;
    try {
      const result = await load();
      if (signal?.aborted || !valid() || revision !== runtime.current.revision) throw aborted();
      return result;
    } catch (error) {
      if (!signal?.aborted && valid() && revision === runtime.current.revision) deny(error);
      throw error;
    }
  }
  async function recover(proof: (signal: AbortSignal) => Promise<void>) {
    const revision = runtime.current.revision, controller = new AbortController();
    const before = client.getQueryState<Me>(meKey);
    const canCommit = () => {
      const latest = client.getQueryState<Me>(meKey);
      return runtime.current.alive && !controller.signal.aborted && revision === runtime.current.revision &&
        latest?.dataUpdateCount === before?.dataUpdateCount && latest?.errorUpdateCount === before?.errorUpdateCount &&
        lpsIdentity(latest?.data) === identity;
    };
    runtime.current.recoveries.add(controller);
    let committed = false;
    try {
      // Query.fetch would publish a stale Me before the continuation can check its lifetime.
      // Read directly and compare the observed cache generation BEFORE publishing any response.
      const fresh = await api<Me>("/auth/me", { signal: controller.signal });
      if (!canCommit()) return;
      client.setQueryData(meKey, fresh);
      committed = true;
      if (!valid() || revision !== runtime.current.revision) return;
      await proof(controller.signal);
      if (valid() && revision === runtime.current.revision) client.setQueryData(latchKey, null);
    } catch (error) {
      if (committed ? valid() : canCommit()) deny(error);
    } finally {
      runtime.current.recoveries.delete(controller);
    }
  }
  return <LpsAuthorityContext.Provider value={{ readOnlyViewport, me: me.data, visible, error, key, read, write, recover }}>{children}</LpsAuthorityContext.Provider>;
}
