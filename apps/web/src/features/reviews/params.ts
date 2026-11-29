import { smeTaskKindSchema, smeTaskItemSchema, smeTaskListQuerySchema, reviewQueueFilterSchema, reviewAssignmentQueueFilterSchema, type ReviewQueueFilter } from "@imbc/contracts";

export const REVIEW_FILTER_KEYS = ["q", "status", "assignee", "receivedFrom", "receivedTo", "offset", "limit"] as const;
export function reviewParams(search: URLSearchParams, admin: boolean) {
  if (REVIEW_FILTER_KEYS.some(key => search.getAll(key).length > 1)) return { value: { offset: 0, limit: 25 } as ReviewQueueFilter, valid: false };
  const input = Object.fromEntries(REVIEW_FILTER_KEYS.flatMap(key => {
    if (admin && (key === "receivedFrom" || key === "receivedTo")) return [];
    const values = search.getAll(key);
    return values.length === 1 && values[0] !== "" ? [[key, values[0]]] : [];
  }));
  const schema = admin ? reviewAssignmentQueueFilterSchema : reviewQueueFilterSchema;
  const result = schema.safeParse(input);
  if (result.success) return { value: result.data as ReviewQueueFilter, valid: true };
  return { value: { offset: 0, limit: 25 } as ReviewQueueFilter, valid: false };
}
export function reviewQuery(value: ReviewQueueFilter, admin: boolean) {
  const query = new URLSearchParams();
  if (value.q) query.set("q", value.q);
  if (value.status?.length) query.set("status", value.status.join(","));
  if (value.assignee?.length) query.set("assignee", value.assignee.join(","));
  if (!admin && value.receivedFrom) query.set("receivedFrom", value.receivedFrom);
  if (!admin && value.receivedTo) query.set("receivedTo", value.receivedTo);
  query.set("offset", String(value.offset)); query.set("limit", String(value.limit));
  return query.toString();
}

// Accept only a local queue address the two SME queues can actually restore.
export function isReviewQueueOrigin(from: unknown): from is string {
  if (typeof from !== "string" || /[\\#]/.test(from) || [...from].some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) return false;
  const mark = from.indexOf("?");
  if ((mark === -1 ? from : from.slice(0, mark)) !== "/reviews") return false;
  const query = new URLSearchParams(mark === -1 ? "" : from.slice(mark + 1));
  if ([...query.keys()].some(k => query.getAll(k).length !== 1)) return false;
  if ([...query.keys()].every(k => k === "archive" || (REVIEW_FILTER_KEYS as readonly string[]).includes(k)))
    return (!query.has("archive") || query.get("archive") === "1") && reviewParams(query, false).valid;
  if (query.has("task") !== query.has("source")) return false;
  if (query.has("task") && (!smeTaskKindSchema.safeParse(query.get("source")).success ||
      !smeTaskItemSchema.shape.id.safeParse(query.get("task")).success)) return false;
  const known = ["tab","q","kind","owner","sort","size","offset","task","source"];
  if ([...query.keys()].some(k => !known.includes(k)) || (query.has("size") && !["10","20","50","100"].includes(query.get("size")!))) return false;
  const fields = Object.fromEntries([...query].filter(([k]) => k !== "task" && k !== "source").map(([k,v]) => [k === "size" ? "limit" : k,v]));
  return smeTaskListQuerySchema.safeParse(fields).success;
}
