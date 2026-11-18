import { z } from "zod";
import {
  agarCdpExpertCreateSchema,
  agarCdpUpdateSchema,
  agarCdpCurrentRecordViewSchema,
  agarCdpListSchema,
  agarCdpHistorySchema,
  agarCdpProductOptionsSchema,
  agarCdpProductOptionsQuerySchema,
  agarCdpIdempotencyKeySchema,
  ownAgarCdpStatusListSchema,
  profileUploadSchema,
  profileUploadStateSchema,
  type AgarCdpExpertCreate,
  type AgarCdpUpdate,
} from "@imbc/contracts";
import { api, ApiError } from "@/lib/api";
export { readRecordActor as readActor } from "@/features/imbc-records/api";
export type Scope = { profileId: string; organizationId: string };
export type RecordList = z.infer<typeof agarCdpListSchema>;
export type History = z.infer<typeof agarCdpHistorySchema>;
export type Options = z.infer<typeof agarCdpProductOptionsSchema>;
export const rootKey = (profile: string, identity: string) => ["agar-cdp", profile, identity] as const;
export const base = (profile: string) => `/v1/profiles/${z.uuid().parse(profile)}/agar-cdp`;
function checked<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new ApiError(503, "invalid_response", "");
  return result.data;
}
function scoped<T extends Scope>(value: T, scope: Scope) {
  if (value.profileId !== scope.profileId || value.organizationId !== scope.organizationId)
    throw new ApiError(404, "not_found", "");
  return value;
}
export async function readList(profileId: string, offset = 0, signal?: AbortSignal) {
  const value = checked(agarCdpListSchema, await api(`${base(profileId)}?offset=${offset}&limit=25`, { signal }));
  if (
    value.profileId !== profileId ||
    value.offset !== offset ||
    value.limit !== 25 ||
    value.items.some((row) => row.profileId !== profileId || row.organizationId !== value.organizationId) ||
    new Set(value.items.map((row) => row.id)).size !== value.items.length
  )
    throw new ApiError(404, "not_found", "");
  return value;
}
export async function readOptions(
  scope: Scope,
  selection: { offset: number } | { ids: string[] },
  signal?: AbortSignal,
) {
  const raw = "ids" in selection ? { ids: selection.ids.join(",") } : { offset: selection.offset, limit: 25 };
  agarCdpProductOptionsQuerySchema.parse(raw);
  const search = new URLSearchParams(Object.entries(raw).map(([key, value]) => [key, String(value)]));
  const value = scoped(
    checked(agarCdpProductOptionsSchema, await api(`${base(scope.profileId)}/product-options?${search}`, { signal })),
    scope,
  );
  if (
    "ids" in selection &&
    (value.items.length !== selection.ids.length ||
      value.items.some((row) => !selection.ids.includes(row.productLineIdentityId)))
  )
    throw new ApiError(404, "not_found", "");
  return value;
}
export async function readRecord(scope: Scope, id: string, signal?: AbortSignal) {
  const row = scoped(
    checked(agarCdpCurrentRecordViewSchema, await api(`${base(scope.profileId)}/${z.uuid().parse(id)}`, { signal })),
    scope,
  );
  if (row.id !== id) throw new ApiError(404, "not_found", "");
  return row;
}
export async function saveRecord(
  scope: Scope,
  id: string | null,
  body: AgarCdpExpertCreate | AgarCdpUpdate,
  key: string,
) {
  const json = id ? agarCdpUpdateSchema.parse(body) : agarCdpExpertCreateSchema.parse(body);
  const row = scoped(
    checked(
      agarCdpCurrentRecordViewSchema,
      await api(id ? `${base(scope.profileId)}/${z.uuid().parse(id)}` : base(scope.profileId), {
        method: id ? "PUT" : "POST",
        json,
        headers: { "Idempotency-Key": agarCdpIdempotencyKeySchema.parse(key) },
      }),
    ),
    scope,
  );
  if (
    (id && row.id !== id) ||
    (!id && row.productLineIdentityId !== (body as AgarCdpExpertCreate).productLineIdentityId)
  )
    throw new ApiError(404, "not_found", "");
  return row;
}
export async function readHistory(scope: Scope, id: string, cursor: string | null, signal?: AbortSignal) {
  const search = new URLSearchParams({ limit: "25", ...(cursor ? { beforeId: z.uuid().parse(cursor) } : {}) });
  const value = checked(
    agarCdpHistorySchema,
    await api(`${base(scope.profileId)}/${z.uuid().parse(id)}/history?${search}`, { signal }),
  );
  for (const entry of value.items) {
    scoped(entry.after, scope);
    if (entry.after.id !== id) throw new ApiError(404, "not_found", "");
    if (entry.before) scoped(entry.before, scope);
  }
  return value;
}
export async function uploadReport(profileId: string, file: File) {
  const body = new FormData();
  body.append("file", file);
  const result = checked(profileUploadSchema, await api(`${base(profileId)}/files`, { method: "POST", body }));
  if (result.upload.canDownload) throw new ApiError(503, "invalid_response", "");
  return result.upload;
}
export async function readReportState(profileId: string, fileId: string) {
  return checked(profileUploadStateSchema, await api(`${base(profileId)}/files/${z.uuid().parse(fileId)}/state`))
    .upload;
}
export async function readOwnStatuses(profileId: string, offset: number, signal?: AbortSignal) {
  const value = checked(
    ownAgarCdpStatusListSchema,
    await api(`/v1/profiles/own/agar-cdp-statuses?offset=${offset}&limit=25`, { signal }),
  );
  if (value.profileId !== profileId || value.offset !== offset || value.limit !== 25)
    throw new ApiError(404, "not_found", "");
  return value;
}
