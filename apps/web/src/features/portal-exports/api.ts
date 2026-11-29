import {
  portalExportHistorySchema,
  portalExportJobSchema,
  portalSubscriptionPageSchema,
  portalSubscriptionViewSchema,
  createExportSubscriptionSchema,
  type PortalExportSelection,
  type PortalSubscriptionView,
  type ExportSubscriptionIdentity,
} from "@imbc/contracts";
import { api } from "@/lib/api";
import { createExport } from "@/features/export-subscriptions/api";

export const root = "/v1/catalog/subscriptions";
export type Scope = ExportSubscriptionIdentity;
export type Tab = "subscriptions" | "history";
export type Filters = {
  q: string;
  format: string[];
  state: string[];
  period: string[];
  from: string;
  to: string;
  sort: string;
  order: "asc" | "desc";
  offset: number;
  limit: number;
};
export const defaults = (tab: Tab): Filters => ({
  q: "",
  format: [],
  state: [],
  period: [],
  from: "",
  to: "",
  sort: tab === "history" ? "date" : "createdOn",
  order: "desc",
  offset: 0,
  limit: 10,
});
export async function readWorkspace(
  scope: Scope,
  tab: Tab,
  filters: Filters,
  signal: AbortSignal,
  lang: string,
  passive = false,
) {
  const query = new URLSearchParams({ ...scope, lang });
  for (const [key, v] of Object.entries(filters)) {
    if ((tab === "subscriptions" && ["from", "to"].includes(key)) || (tab === "history" && key === "period")) continue;
    if (Array.isArray(v)) {
      for (const value of v) query.append(key, value);
    } else if (v !== "" && v !== null) query.set(key, String(v));
  }
  const data = await api<unknown>(root + "/" + (tab === "history" ? "history" : "workspace") + "?" + query, {
    signal,
    passive,
  });
  return tab === "history" ? portalExportHistorySchema.parse(data) : portalSubscriptionPageSchema.parse(data);
}
export type FormValues = {
  name: string;
  format: "xlsx" | "csv";
  period: "weekly" | "daily" | "monthly";
  filters: PortalExportSelection;
  operationId: string;
};
export async function saveSelection(
  scope: Scope,
  values: FormValues,
  mode: "create" | "edit" | "once",
  record?: PortalSubscriptionView,
) {
  if (mode === "once") {
    const { period: unused, ...once } = values;
    void unused;
    return portalExportJobSchema.parse(await api(root + "/on-demand", { method: "POST", json: { ...scope, ...once } }));
  }
  if (mode === "edit" && record)
    return portalSubscriptionViewSchema.parse(
      await api(root + "/" + encodeURIComponent(record.id) + "/settings", {
        method: "PUT",
        json: { ...scope, ...values, expectedVersion: record.version },
      }),
    );
  const parsed = createExportSubscriptionSchema.parse({ ...scope, ...values, groupAndType: "same-product" });
  return createExport(scope, { ...values, filters: { ...parsed.filters, page: 1, pageSize: 25 } });
}
