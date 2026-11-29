import {
  operatorVisitsReadSchema,
  operatorVisitReviewsReadSchema,
  operatorVisitReadSchema,
  operatorVisitReviewReadSchema,
  operatorVisitHistorySchema,
  profileUploadSchema,
  type OperatorVisitRead,
  type OperatorVisitReviewRead,
  type OperatorVisitsRead,
  type OperatorVisitReviewsRead,
} from "@imbc/contracts";
import { api } from "@/lib/api";
import type { Me } from "@/lib/session";
export type VisitActor = Me["user"];
export type VisitRow = OperatorVisitRead | OperatorVisitReviewRead;
export type VisitList = OperatorVisitsRead | OperatorVisitReviewsRead;
const root = (p: string, staff: boolean) =>
  `/v1/profiles/${encodeURIComponent(p)}/${staff ? "operator-visit-reviews" : "operator-visits"}`;
export const readVisitActor = (signal: AbortSignal) => api<Me>("/auth/me", { signal });
export async function readVisits(p: string, staff: boolean, offset: number, signal: AbortSignal, passive = false): Promise<VisitList> {
  const data = await api(root(p, staff) + `?offset=${offset}&limit=25`, { signal, passive });
  return staff ? operatorVisitReviewsReadSchema.parse(data) : operatorVisitsReadSchema.parse(data);
}
export async function readVisit(p: string, id: string, staff: boolean, signal: AbortSignal): Promise<VisitRow> {
  const data = await api(root(p, staff) + "/" + encodeURIComponent(id), { signal });
  return staff ? operatorVisitReviewReadSchema.parse(data) : operatorVisitReadSchema.parse(data);
}
export async function createVisit(
  p: string,
  body: { visitedOn: string; fileId: string | null },
  key: string,
  signal: AbortSignal,
) {
  return operatorVisitReadSchema.parse(
    await api(root(p, false), { method: "POST", json: body, headers: { "Idempotency-Key": key }, signal }),
  );
}
export async function decideVisit(
  p: string,
  id: string,
  body: { decision: "validated" | "rejected"; expectedDecision: string; expectedDecidedAt: string | null },
  key: string,
  signal: AbortSignal,
) {
  return operatorVisitReviewReadSchema.parse(
    await api(root(p, true) + "/" + encodeURIComponent(id) + "/decision", {
      method: "POST",
      json: body,
      headers: { "Idempotency-Key": key },
      signal,
    }),
  );
}
export async function uploadVisit(p: string, file: File, signal: AbortSignal) {
  const form = new FormData();
  form.append("file", file);
  return profileUploadSchema.parse(await api(root(p, false) + "/files", { method: "POST", body: form, signal })).upload;
}
export async function readVisitHistory(p: string, id: string, beforeId: string | null, signal: AbortSignal) {
  return operatorVisitHistorySchema.parse(
    await api(
      root(p, true) +
        "/" +
        encodeURIComponent(id) +
        "/history" +
        (beforeId ? "?beforeId=" + encodeURIComponent(beforeId) : ""),
      { signal },
    ),
  );
}
