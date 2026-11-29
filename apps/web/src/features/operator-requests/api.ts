import { z } from "zod";
import {
  imbcRequestOwnSchema,
  imbcRequestStaffSchema,
  operatorRequestOwnSchema,
  operatorRequestStaffSchema,
  operatorRequestManufacturerSchema,
  imbcRequestOwnGetListSchema, imbcRequestStaffGetListSchema, operatorRequestOwnGetListSchema, operatorRequestStaffGetListSchema, operatorRequestManufacturerGetListSchema,
  requestCapabilitiesSchema,
  type RequestCapabilities,
  type ImbcRequestOwn,
  type ImbcRequestStaff,
  type OperatorRequestOwn,
  type OperatorRequestStaff,
  type OperatorRequestManufacturer,
} from "@imbc/contracts";
import { api } from "@/lib/api";
import type { Me } from "@/lib/session";
export type RequestRow =
  ImbcRequestOwn | ImbcRequestStaff | OperatorRequestOwn | OperatorRequestStaff | OperatorRequestManufacturer;
export type RequestAudience = "operator" | "staff" | "manufacturer";
export type RequestFamily = "imbc" | "manufacturer";
export type RequestPage = { items: RequestRow[]; total: number; offset: number; limit: number; capabilities?:RequestCapabilities };
export type RequestGet = {record:RequestRow;capabilities?:RequestCapabilities};
export const requestRoot = (family: RequestFamily, audience: RequestAudience) =>
  audience === "manufacturer"
    ? "/v1/manufacturer/operator-requests"
    : audience === "staff"
      ? "/v1/imbc/" + (family === "imbc" ? "imbc-requests" : "operator-requests")
      : "/v1/operator/" + (family === "imbc" ? "imbc-requests" : "manufacturer-requests");
const rowSchema = (f: RequestFamily, a: RequestAudience): z.ZodType<RequestRow> =>
  f === "imbc"
    ? a === "staff"
      ? imbcRequestStaffSchema
      : imbcRequestOwnSchema
    : a === "staff"
      ? operatorRequestStaffSchema
      : a === "manufacturer"
        ? operatorRequestManufacturerSchema
        : operatorRequestOwnSchema;
// Missing current capabilities is a read-only compatibility boundary, never a role-based write grant.
const optionalCaps={capabilities:requestCapabilitiesSchema.optional()};
const pageSchema = (f: RequestFamily, a: RequestAudience): z.ZodType<RequestPage> =>
  f === "imbc" ? a === "staff" ? imbcRequestStaffGetListSchema.extend(optionalCaps) : imbcRequestOwnGetListSchema.extend(optionalCaps)
   : a === "staff" ? operatorRequestStaffGetListSchema.extend(optionalCaps) : a === "manufacturer" ? operatorRequestManufacturerGetListSchema.extend(optionalCaps) : operatorRequestOwnGetListSchema.extend(optionalCaps);
const getSchema = (f:RequestFamily,a:RequestAudience):z.ZodType<RequestGet> => z.strictObject({record:rowSchema(f,a),capabilities:requestCapabilitiesSchema.optional()});
export async function readRequests(f: RequestFamily, a: RequestAudience, q: string, signal: AbortSignal, passive = false) {
  return pageSchema(f, a).parse(await api(requestRoot(f, a) + q, { signal, passive }));
}
export async function readRequest(f: RequestFamily, a: RequestAudience, id: string, signal: AbortSignal, passive = false) {
  return getSchema(f, a).parse(await api(requestRoot(f, a) + "/" + id, { signal, passive }));
}
export const readRequestActor = (signal: AbortSignal, passive=false) => api<Me>("/auth/me", { signal, passive });
export async function saveRequest(
  f: RequestFamily,
  a: RequestAudience,
  id: string | null,
  profileId: string | null,
  body: unknown,
  key: string,
  signal: AbortSignal,
) {
  const path = id
    ? requestRoot(f, a) + "/" + id + (a === "manufacturer" ? "/reply" : "/answer")
    : f === "imbc"
      ? requestRoot(f, "operator")
      : "/v1/profiles/" + profileId + "/operator-requests";
  return rowSchema(f, a).parse(
    await api(path, {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "Idempotency-Key": key, "Content-Type": "application/json" },
      signal,
    }),
  );
}
