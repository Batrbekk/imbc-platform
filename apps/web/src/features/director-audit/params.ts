import { directorAuditQuerySchema } from "@imbc/contracts";
export const facets = ["roles", "actions", "categories", "results"] as const;
const repeat = new Set<string>(facets);
export function readAuditParams(search: URLSearchParams, mobile: boolean) {
  const raw: Record<string, unknown> = { limit: mobile ? 10 : 20 };
  for (const key of new Set(search.keys())) {
    const values = search.getAll(key);
    raw[key] = repeat.has(key) || values.length > 1 ? values : values[0];
  }
  return directorAuditQuerySchema.safeParse(raw);
}
export function patchAuditParams(
  current: URLSearchParams,
  patch: Record<string, string | string[] | null>,
  reset = true,
) {
  const next = new URLSearchParams(current);
  if (reset) next.delete("offset");
  for (const [key, value] of Object.entries(patch)) {
    next.delete(key);
    if (value) for (const v of typeof value === "string" ? [value] : value) if (v) next.append(key, v);
  }
  return next;
}
export function auditParams(query: ReturnType<typeof directorAuditQuerySchema.parse>, csv = false) {
  const p = new URLSearchParams();
  for (const key of facets) for (const val of query[key]) p.append(key, val);
  for (const key of ["q", "userId", "organizationId", "objectType", "objectId", "from", "to", "sort"] as const)
    if (query[key]) p.set(key, query[key]);
  if (!csv) {
    p.set("limit", String(query.limit));
    p.set("offset", String(query.offset));
  }
  return p.toString();
}
