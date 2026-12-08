import {
  catalogDownloadContext,smeDiligenceJournalSchema,smeDiligenceRunDetailSchema,smeDiligenceCompaniesSchema,type SmeDiligenceRunInput,
  portalDiligencePreviewSchema,
  portalDiligenceReportSchema,
  portalDiligenceRequestSchema,
  portalDiligenceTasksSchema,
  portalDiligenceViewSchema,
  type PortalDiligenceView,
} from "@imbc/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useMemo, useState } from "react";
import { InquiryLifetime, transport } from "@/features/portal-inquiries/client";
import { catalogSessionProof, useCatalogSessionInvalidated } from "@/features/catalog-downloads/session-proof";
import { api, ApiError } from "@/lib/api";
import { meKey, useMe, type Me } from "@/lib/session";

export const staff = (role: Me["user"]["role"]) => role === "expert" || role === "director";
/**
 * Who reads the risk level and the full report. IMBC-09 kept it for IMBC staff; delta v1.4 (owner decisions
 * 30.11.2026): the administrator, the operator and the observer read it too, as in the approved design. The server
 * decides (`access: "report"`); the manufacturer gets no card at all.
 */
export const fullReader = (role: Me["user"]["role"]) =>
  staff(role) || role === "administrator" || role === "operator" || role === "observer";
const allowed = (m?: Me) =>
  m?.gates.mfa &&
  m.gates.responsibility &&
  !m.gates.initialNdaRequired &&
  (m.user.role === "operator" || m.user.role === "observer"
    ? m.user.organizationType === m.user.role
    : (staff(m.user.role) || m.user.role === "administrator") && m.user.organizationType === "imbc");
export function useActor() {
  const me = useMe(),
    invalid = useCatalogSessionInvalidated(useQueryClient());
  if (invalid || me.isPending || me.fetchStatus !== "idle") return undefined;
  return me.isSuccess && allowed(me.data) ? me.data : null;
}
export const identity = (m: Me) => catalogDownloadContext(m.user);
const changed = () => new ApiError(409, "diligence_context_changed", "");
const root = (p: string) => "/v1/profiles/" + encodeURIComponent(p) + "/portal-diligence";
export const infoKey = (owner: string, profile: string) => ["portal-diligence", "view", owner, profile] as const;
export function useClient(me: Me) {
  const cache = useQueryClient(),
    owner = identity(me),
    role = me.user.role,
    [lifetime] = useState(() => new InquiryLifetime()),
    [instance] = useState(() => crypto.randomUUID());
  useLayoutEffect(() => lifetime.enter(), [lifetime]);
  return useMemo(() => {
    const verify = (m?: Me) => {
      if (!m || !allowed(m) || identity(m) !== owner || !lifetime.active()) throw changed();
    };
    const current = () => {
      const s = cache.getQueryState<Me>(meKey);
      if (s?.status !== "success" || s.isInvalidated) throw changed();
      verify(s.data);
    };
    async function request(path: string, opts: RequestInit & { json?: unknown; passive?: boolean } = {}) {
      current();
      const signal = opts.signal ? AbortSignal.any([opts.signal, lifetime.signal]) : lifetime.signal;
      const proof = catalogSessionProof(cache, owner);
      if (!proof) throw changed();
      try {
        if (opts.method === "POST") {
          verify(await api<Me>("/auth/me", { signal, passive: true }));
          current();
        }
        const result = await api<unknown>(path, {
          ...opts,
          signal,
          headers: { "x-imbc-diligence-context": owner, ...opts.headers },
        });
        current();
        return result;
      } catch (e) {
        if (
          e instanceof ApiError &&
          (["context_changed", "diligence_context_changed"].includes(e.code) ||
            e.status === 401 ||
            (opts.method === "POST" && [403, 404].includes(e.status)))
        )
          proof.refuse();
        throw e;
      }
    }
    const post = (path: string, json: unknown, key: string) =>
      request(path, { method: "POST", json, headers: { "Idempotency-Key": key } });
    return {
      owner,
      instance,
      role,
      upload: transport(cache, owner, lifetime.signal, lifetime.active).upload,
      async view(p: string, version: string, signal: AbortSignal, passive: boolean) {
        const raw = await request(root(p) + (version ? "?reportId=" + encodeURIComponent(version) : ""), {
          signal,
          passive,
          headers: staff(role) ? { "x-imbc-report-checks": "staff" } : {},
        });
        const dto = portalDiligenceViewSchema.parse(raw);
        if (dto.profileId !== p || (version && dto.report?.id !== version)) throw new ApiError(404, "not_found", "");
        return dto;
      },
      async journal(params:URLSearchParams,signal:AbortSignal,passive:boolean){return smeDiligenceJournalSchema.parse(await request('/v1/portal-diligence/journal?'+params,{signal,passive}))},
      async journalRun(id:string,signal:AbortSignal,passive:boolean){const r=smeDiligenceRunDetailSchema.parse(await request('/v1/portal-diligence/journal/'+encodeURIComponent(id),{signal,passive,headers:{"x-imbc-report-checks":"staff"}}));if(r.id!==id)throw changed();return r},
      async journalCompanies(q:string,signal:AbortSignal){return smeDiligenceCompaniesSchema.parse(await request('/v1/portal-diligence/journal/companies?'+new URLSearchParams({q,limit:'30'}),{signal}))},
      async startJournal(data:SmeDiligenceRunInput,key:string){if(window.matchMedia('(max-width: 768px)').matches||role!=='expert')throw changed();return smeDiligenceRunDetailSchema.parse(await post('/v1/portal-diligence/journal',data,key))},
      async tasks(
        status: "pending" | "completed",
        offset: number,
        limit: number,
        signal: AbortSignal,
        passive: boolean,
        task?: string,
      ) {
        return portalDiligenceTasksSchema.parse(
          await request(
            "/v1/portal-diligence/tasks?" +
              new URLSearchParams({ status, offset: String(offset), limit: String(limit), ...(task?{task}:{}) }),
            { signal, passive },
          ),
        );
      },
      async create(p: string, json: unknown, key: string) {
        return portalDiligenceRequestSchema.parse(await post(root(p) + "/requests", json, key));
      },
      async complete(id: string, json: unknown, key: string) {
        return portalDiligenceRequestSchema.parse(
          await post("/v1/portal-diligence/tasks/" + encodeURIComponent(id) + "/complete", json, key),
        );
      },
      /** The version publishing would store, built by the server from the Adata source (owner 06.12.2026). */
      async preview(p: string, signal: AbortSignal) {
        return portalDiligencePreviewSchema.parse(await request(root(p) + "/preview", { signal }));
      },
      async publish(p: string, json: unknown, key: string) {
        return portalDiligenceReportSchema.parse(await post(root(p) + "/reports", json, key));
      },
    };
  }, [cache, owner, role, instance, lifetime]);
}
export type Client = ReturnType<typeof useClient>;
export type Report = NonNullable<PortalDiligenceView["report"]>;
/** A published version or the preview of the next one (no identifier yet). */
export type ReportContent = Omit<Report, "id">;
export function useView(client: Client, profile: string, version = "", passive?: { current: boolean }) {
  return useQuery({
    queryKey: [...infoKey(client.owner, profile), client.instance, version],
    queryFn: ({ signal }) => client.view(profile, version, signal, passive?.current ?? false),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}
export function usePreview(client: Client, profile: string) {
  return useQuery({
    queryKey: [...infoKey(client.owner, profile), client.instance, "preview"],
    queryFn: ({ signal }) => client.preview(profile, signal),
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}
