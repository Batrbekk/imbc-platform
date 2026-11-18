import { operatorNoteReadSchema, operatorNotesListSchema, operatorNoteHistorySchema } from "@imbc/contracts";
import { api } from "@/lib/api";
import type { Me } from "@/lib/session";
export type Actor = Me["user"];
export const notesKey = (profileId: string, actor: Actor) =>
  ["operator-notes", profileId, actor.id, actor.organizationId, actor.organizationType, actor.role] as const;
const path = (profileId: string) => `/v1/profiles/${encodeURIComponent(profileId)}/operator-notes`;
export const readList = async (profileId: string, offset = 0, signal?: AbortSignal) =>
  operatorNotesListSchema.parse(await api(path(profileId) + `?offset=${offset}&limit=25`, { signal }));
export const readNote = async (profileId: string, id: string) =>
  operatorNoteReadSchema.parse(await api(path(profileId) + "/" + encodeURIComponent(id)));
export const readHistory = async (profileId: string, id: string, beforeId?: string) =>
  operatorNoteHistorySchema.parse(
    await api(
      path(profileId) +
        "/" +
        encodeURIComponent(id) +
        "/history?limit=25" +
        (beforeId ? "&beforeId=" + encodeURIComponent(beforeId) : ""),
    ),
  );
export const createNote = async (profileId: string, body: string, key: string) =>
  operatorNoteReadSchema.parse(
    await api(path(profileId), { method: "POST", json: { body }, headers: { "idempotency-key": key } }),
  );
export const deleteNote = async (profileId: string, id: string, expectedUpdatedAt: string, key: string) =>
  operatorNoteReadSchema.parse(
    await api(path(profileId) + "/" + encodeURIComponent(id), {
      method: "DELETE",
      json: { expectedUpdatedAt },
      headers: { "idempotency-key": key },
    }),
  );
export const readActor = () => api<Me>("/auth/me");
