import {
  can, exportSubscriptionPageSchema, exportSubscriptionRunsSchema, exportSubscriptionSchema,
  type CatalogFilter, type ExportSubscription, type ExportSubscriptionIdentity,
} from "@imbc/contracts";

import { api, ApiError } from "@/lib/api";
import type { Me } from "@/lib/session";

export const subscriptionsPath = "/catalog/subscriptions";
const root = "/v1/catalog/subscriptions";
export const filePage = (id: string) => `${subscriptionsPath}/files/${encodeURIComponent(id)}`;

export function ownerScope(me: Me | undefined): ExportSubscriptionIdentity | undefined {
  if (!me?.gates.mfa || !me.gates.responsibility || me.user.role !== "operator" ||
    me.user.organizationType !== "operator" || !can(me.user.role, "subscriptions.manage", "d_operator")) return;
  return { expectedAccountId: me.user.id, expectedOrganizationId: me.user.organizationId };
}
export const ownerKey = (scope: ExportSubscriptionIdentity) => [scope.expectedAccountId, scope.expectedOrganizationId] as const;
export const scopeDenied = (error: unknown) => error instanceof ApiError &&
  (error.status === 401 || error.status === 403 || error.status === 409 && error.code === "subscription_context_changed");
export const inaccessibleFile = (error: unknown) => error instanceof ApiError && [404, 409, 410].includes(error.status);
export const privateQuery = {
  gcTime: 0, retry: false, refetchOnMount: "always", refetchOnWindowFocus: "always", refetchOnReconnect: "always",
} as const;
const urlScope = (scope: ExportSubscriptionIdentity) => new URLSearchParams({ ...scope });
const scopedPage = (scope: ExportSubscriptionIdentity, after?: string | null) => {
  const query = urlScope(scope);
  if (after) query.set("after", after);
  return query;
};

export async function listExports(scope: ExportSubscriptionIdentity, archived: boolean, after: string | null, signal: AbortSignal, passive = false) {
  const query = scopedPage(scope, after);
  query.set("archived", String(archived));
  return exportSubscriptionPageSchema.parse(await api<unknown>(`${root}?${query}`, { signal, passive }));
}
export async function exportHistory(scope: ExportSubscriptionIdentity, id: string, after: string | null, signal: AbortSignal, passive = false) {
  return exportSubscriptionRunsSchema.parse(await api<unknown>(
    `${root}/${encodeURIComponent(id)}/runs?${scopedPage(scope, after)}`, { signal, passive },
  ));
}
export async function createExport(scope: ExportSubscriptionIdentity, request: {
  name: string; filters: CatalogFilter; format: ExportSubscription["format"];
  period: ExportSubscription["period"]; operationId: string;
}) {
  return exportSubscriptionSchema.parse(await api<unknown>(root, { method: "POST", json: { ...request, ...scope, groupAndType: "same-product" } }));
}
export async function changeExport(scope: ExportSubscriptionIdentity, id: string, state: ExportSubscription["state"]) {
  const path = `${root}/${encodeURIComponent(id)}`;
  if (state === "deleted") await api<void>(`${path}?${urlScope(scope)}`, { method: "DELETE" });
  else await api<unknown>(path, { method: "PATCH", json: { ...scope, state } });
}
export const downloadLink = (scope: ExportSubscriptionIdentity, id: string) =>
  `/api${root}/files/${encodeURIComponent(id)}/content?${urlScope(scope)}`;

export async function checkFile(scope: ExportSubscriptionIdentity, id: string, signal: AbortSignal) {
  // HEAD has no problem body. Bind both the availability probe and the later personal download.
  const result = await fetch(downloadLink(scope, id), {
    method: "HEAD", credentials: "same-origin", cache: "no-store", signal,
  });
  if (!result.ok) throw new ApiError(result.status, result.status === 409 ? "file_not_available" : "unknown", result.statusText);
  const media = result.headers.get("content-type")?.split(";")[0]?.toLowerCase();
  if (media === "text/csv") return "csv";
  if (media === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") return "xlsx";
  throw new Error("Unexpected attachment response");
}
