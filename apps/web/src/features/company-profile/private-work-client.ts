import {
  catalogDownloadContext,
  engagementFormatHeader,
  cooperationOwnReadSchema,
  workFileSchema,
  workRowSchema,
  workDeletedSchema,
  workListSchema,
  type WorkCreate,
} from "@imbc/contracts";
import type { QueryClient } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api";
import { meKey, type Me } from "@/lib/session";
export function workTransport(
  cache: QueryClient,
  identity: string,
  profile: string,
  lifetime: AbortSignal,
  active: () => boolean,
) {
  const root = "/v1/operator/companies/" + profile + "/work",
    headers = { "x-imbc-work-context": identity, [engagementFormatHeader]: "1" };
  function check(m?: Me) {
    if (
      !active() ||
      lifetime.aborted ||
      !m ||
      !m.gates.mfa ||
      !m.gates.responsibility ||
      m.gates.initialNdaRequired ||
      m.user.role !== "operator" ||
      m.user.organizationType !== "operator" ||
      catalogDownloadContext(m.user) !== identity
    )
      throw new ApiError(409, "work_context_changed", "");
  }
  function current() {
    const s = cache.getQueryState<Me>(meKey);
    if (s?.status !== "success" || s.isInvalidated) throw new ApiError(409, "work_context_changed", "");
    check(s.data);
  }
  async function request(url: string, init: RequestInit & { json?: unknown; passive?: boolean } = {}) {
    current();
    const signal = init.signal ? AbortSignal.any([init.signal, lifetime]) : lifetime;
    if (init.method && init.method !== "GET") {
      check(await api<Me>("/auth/me", { signal, passive: true }));
      current();
    }
    const result = await api(url, { ...init, headers: { ...headers, ...init.headers }, signal });
    current();
    return result;
  }
  return {
    list: async (signal: AbortSignal, passive: boolean) =>
      workListSchema.parse(await request(root, { signal, passive })),
    /** OPR-19/20: the public «N из 3» of the company — NCOC, TCO and KPO — after the own mark (P1-05). */
    majorCount: async () =>
      cooperationOwnReadSchema.parse(await request("/v1/profiles/" + profile + "/operator-cooperation", { passive: true }))
        .confirmedMajorCount,
    save: async (id: string | null, body: WorkCreate & { expectedVersion?: number }, key: string) =>
      workRowSchema.parse(
        await request(root + (id ? "/" + id : ""), {
          method: id ? "PATCH" : "POST",
          json: body,
          headers: { "Idempotency-Key": key },
        }),
      ),
    remove: async (id: string, expectedVersion: number, key: string) =>
      workDeletedSchema.parse(
        await request(root + "/" + id, {
          method: "DELETE",
          json: { expectedVersion },
          headers: { "Idempotency-Key": key },
        }),
      ),
    upload: async (f: File, signal: AbortSignal) => {
      const body = new FormData();
      body.append("file", f);
      return workFileSchema.parse(await request(root + "/attachments", { method: "POST", body, signal }));
    },
    file: async (id: string, f: string, signal: AbortSignal) => {
      current();
      const r = await fetch("/api" + root + "/" + id + "/attachments/" + f, {
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        headers,
        signal: AbortSignal.any([signal, lifetime]),
      });
      if (!r.ok) throw new ApiError(r.status, "work_file_unavailable", "");
      const b = await r.blob();
      current();
      return b;
    },
  };
}
export type WorkClient = ReturnType<typeof workTransport>;
