import {
  can,
  catalogDownloadContext,
  smeTaskDetailSchema,
  smeTaskPageSchema,
  smeOverviewSchema,
  smeSurveyFieldViewSchema,
  smePlannedSurveyViewSchema,
  smeInspectionHistoryPageSchema,
  type SmePlannedSurveyInput,
  smeAgarFieldSchema,
  type SmeAgarDecisionInput,
  siteSurveyRecordViewSchema,
  type SmeSurveyFieldInput,
  type SmeTaskKind,
  type SmeTaskItem,
} from "@imbc/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useMemo, useState } from "react";
import { useMe, meKey, type Me } from "@/lib/session";
import { api } from "@/lib/api";
import { InquiryLifetime } from "@/features/portal-inquiries/client";
import {
  catalogSessionProof,
  readCatalog,
  useCatalogSessionInvalidated,
} from "@/features/catalog-downloads/session-proof";
import { SMALL_SCREEN_QUERY } from "@/portal/ui/use-small-screen";
export { busyRetryDelay, retryBusyRead } from "./busy-retry";
export function useSmeActor(manager = false) {
  const me = useMe(),
    invalid = useCatalogSessionInvalidated(useQueryClient());
  if (me.isPending || me.fetchStatus !== "idle" || invalid) return undefined;
  const m = me.data;
  return me.isSuccess &&
    m?.gates.mfa &&
    m.gates.responsibility &&
    !m.gates.initialNdaRequired &&
    m.user.organizationType === "imbc" &&
    m.user.role === (manager ? "administrator" : "expert") &&
    can(m.user.role, manager ? "review.assign" : "review.take")
    ? m
    : null;
}
export function useSmeClient(m: Me, manager = false) {
  const cache = useQueryClient(),
    identity = catalogDownloadContext(m.user),
    proof = cache.getQueryState(meKey)?.dataUpdateCount ?? 0;
  const [life] = useState(() => new InquiryLifetime());
  useLayoutEffect(() => life.enter(), [life]);
  return useMemo(() => {
    const authority = { identity, proof },
      base = manager ? "/v1/admin/sme-tasks" : "/v1/sme/tasks";
    const check = () => {
      if (!life.active() || !catalogSessionProof(cache, identity, proof)) throw Error("Session changed");
    };
    async function read(
      path: string,
      signal: AbortSignal,
      method?: { method: "POST"; json: unknown; headers?: Record<string, string> },
    ) {
      check();
      const res = await readCatalog(cache, authority, path, AbortSignal.any([signal, life.signal]), method);
      check();
      return res;
    }
    async function checkpoint(mutation = false) {
      check();
      if (mutation && (manager || window.matchMedia(SMALL_SCREEN_QUERY).matches)) throw Error("Read-only view");
      const fresh = await api<Me>("/auth/me", { signal: life.signal, passive: true });
      if (
        catalogDownloadContext(fresh.user) !== identity ||
        !fresh.gates.mfa ||
        !fresh.gates.responsibility ||
        fresh.gates.initialNdaRequired
      )
        throw Error("Session changed");
      check();
      if (mutation && window.matchMedia(SMALL_SCREEN_QUERY).matches) throw Error("Read-only view");
    }
    return {
      authority,
      checkpoint,
      current: () => !!(life.active() && catalogSessionProof(cache, identity, proof)?.current()),
      async agarField(profile: string, id: string, signal: AbortSignal) {
        return smeAgarFieldSchema.parse(
          await read("/v1/profiles/" + profile + "/agar-cdp/" + id + "/assessment", signal),
        );
      },
      async assess(profile: string, id: string, body: SmeAgarDecisionInput, key: string) {
        await checkpoint(true);
        return smeAgarFieldSchema.parse(
          await read("/v1/profiles/" + profile + "/agar-cdp/" + id + "/assessment", life.signal, {
            method: "POST",
            json: body,
            headers: { "Idempotency-Key": key },
          }),
        );
      },
      id: m.user.id,
      key: ["sme-workspace", identity, proof],
      manager,
      canReadRecords: !manager && m.user.role === "expert" && can(m.user.role, "imbc_records.read") !== null,
      canReadCooperation: !manager && m.user.role === "expert" && can(m.user.role, "works_with.read_who") !== null,
      async list(params: string, signal: AbortSignal) {
        return smeTaskPageSchema.parse(await read(base + "?" + params, signal));
      },
      async detail(kind: SmeTaskKind, id: string, signal: AbortSignal) {
        return smeTaskDetailSchema.parse(await read(base + "/" + kind + "/" + id, signal));
      },
      async overview(signal: AbortSignal) {
        return smeOverviewSchema.parse(await read("/v1/sme/overview", signal));
      },
      async planned(profile: string, signal: AbortSignal) {
        return smePlannedSurveyViewSchema.parse(
          await read("/v1/profiles/" + profile + "/site-surveys/planned", signal),
        );
      },
      async recordPlanned(profile: string, body: SmePlannedSurveyInput, key: string) {
        await checkpoint(true);
        return siteSurveyRecordViewSchema.parse(
          await read("/v1/profiles/" + profile + "/site-surveys/planned", life.signal, {
            method: "POST",
            json: body,
            headers: { "Idempotency-Key": key },
          }),
        );
      },
      async inspectionHistory(profile: string, offset: number, limit: number, signal: AbortSignal) {
        return smeInspectionHistoryPageSchema.parse(
          await read(
            "/v1/profiles/" + profile + "/site-surveys/field-history?offset=" + offset + "&limit=" + limit,
            signal,
          ),
        );
      },
      async inspectionRecord(profile: string, id: string, signal: AbortSignal) {
        return siteSurveyRecordViewSchema.parse(await read("/v1/profiles/" + profile + "/site-surveys/" + id, signal));
      },
      async field(profile: string, request: string, signal: AbortSignal) {
        return smeSurveyFieldViewSchema.parse(
          await read("/v1/profiles/" + profile + "/site-surveys/requests/" + request + "/field", signal),
        );
      },
      async saveField(profile: string, request: string, body: SmeSurveyFieldInput, key: string) {
        check();
        if (manager || window.matchMedia(SMALL_SCREEN_QUERY).matches) throw Error("Read-only view");
        const fresh = await api<Me>("/auth/me", { signal: life.signal, passive: true });
        if (
          catalogDownloadContext(fresh.user) !== identity ||
          !fresh.gates.mfa ||
          !fresh.gates.responsibility ||
          fresh.gates.initialNdaRequired
        )
          throw Error("Session changed");
        check();
        if (window.matchMedia(SMALL_SCREEN_QUERY).matches) throw Error("Read-only view");
        return siteSurveyRecordViewSchema.parse(
          await read("/v1/profiles/" + profile + "/site-surveys/requests/" + request + "/field", life.signal, {
            method: "POST",
            json: body,
            headers: { "Idempotency-Key": key },
          }),
        );
      },
      async change(
        row: SmeTaskItem,
        action: "claim" | "release" | "assign" | "survey-result",
        extra: Record<string, string> = {},
      ) {
        check();
        if (window.matchMedia(SMALL_SCREEN_QUERY).matches) throw Error("Read-only view");
        const fresh = await api<Me>("/auth/me", { signal: life.signal, passive: true });
        if (
          catalogDownloadContext(fresh.user) !== identity ||
          !fresh.gates.mfa ||
          !fresh.gates.responsibility ||
          fresh.gates.initialNdaRequired
        )
          throw Error("Session changed");
        check();
        if (window.matchMedia(SMALL_SCREEN_QUERY).matches) throw Error("Read-only view");
        return smeTaskDetailSchema.parse(
          await read(base + "/" + row.kind + "/" + row.id + "/" + action, life.signal, {
            method: "POST",
            json: { expectedRevision: row.revision, ...extra },
          }),
        );
      },
    };
  }, [cache, identity, proof, manager, m.user.id, m.user.role, life]);
}
export type SmeClient = ReturnType<typeof useSmeClient>;
