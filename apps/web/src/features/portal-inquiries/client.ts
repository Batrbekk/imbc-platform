import {
  catalogDownloadContext,
  portalInquiryAttachmentSchema,
  portalInquiryBulkReadReceiptSchema,
  portalInquiryDetailSchema,
  portalInquiryListSchema,
  portalInquiryReadReceiptSchema,
  type PortalInquiryRow,
} from "@imbc/contracts";
import type { QueryClient } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api";
import { meKey, type Me } from "@/lib/session";

export const root = "/v1/inquiries";
export const columnNames = {
  id: "number",
  recipient: "counterparty",
  author: "author",
  date: "date",
  status: "status",
} as const;
export const columns = ["id", "recipient", "author", "date", "status"] as const;
export type Column = (typeof columns)[number];
export type FilterModel = {
  direction: string;
  q: string;
  counterparty: string;
  status: string[];
  author: string[];
  /** SME-07 «Тип / Контрагент»: operators, manufacturers, diligence. */
  type: string[];
  anonymous: boolean;
  from: string;
  to: string;
  /** `subject` — сортировка «По названию» эксперта (SME-07); у таблиц оператора и производителя её нет. */
  sort: Column | "subject";
  order: "asc" | "desc";
  offset: number;
  limit: number;
};
export const defaults: FilterModel = {
  direction: "all",
  q: "",
  counterparty: "",
  status: [],
  author: [],
  type: [],
  anonymous: false,
  from: "",
  to: "",
  sort: "date",
  order: "desc",
  offset: 0,
  limit: 10,
};
/** C-53 (SYS-05): заданы ли условия выборки — поиск или фильтр; вкладка направления, сортировка и страница — не условия. */
export const filtered = (f: FilterModel) =>
  !!(f.q.trim() || f.counterparty || f.status.length || f.author.length || f.type.length || f.anonymous || f.from || f.to);
export function query(f: FilterModel) {
  const p = new URLSearchParams({
    direction: f.direction,
    sort: f.sort,
    order: f.order,
    offset: String(f.offset),
    limit: String(f.limit),
  });
  if (f.q.trim()) p.set("q", f.q.trim());
  if (f.counterparty) p.set("counterparty", f.counterparty);
  for (const x of f.status) p.append("status", x);
  for (const x of f.author) p.append("author", x);
  for (const x of f.type) p.append("type", x);
  if (f.anonymous) p.set("anonymous", "true");
  if (f.from) p.set("from", f.from);
  if (f.to) p.set("to", f.to);
  return p.toString();
}
export const allowed = (me?: Me) =>
  Boolean(
    me?.gates.mfa &&
    me.gates.responsibility &&
    !me.gates.initialNdaRequired &&
    ((me.user.role === "operator" && me.user.organizationType === "operator") ||
      (me.user.role === "manufacturer" && me.user.organizationType === "manufacturer") ||
      // P1-02 (owner's decision 05.12.2026): the IMBC General Director has no mailbox; the server refuses it (GEN-08).
      (me.user.role === "expert" && me.user.organizationType === "imbc")),
  );
export const refused = (e: unknown) =>
  e instanceof ApiError && (e.status === 401 || e.status === 403 || e.code === "inquiry_context_changed");
const contextError = () => new ApiError(409, "inquiry_context_changed", "");
export function transport(client: QueryClient, identity: string, lifetime: AbortSignal, active: () => boolean) {
  const check = (me: Me | undefined) => {
    if (!active() || lifetime.aborted || !allowed(me) || !me || catalogDownloadContext(me.user) !== identity)
      throw contextError();
  };
  const current = (write = false) => {
    const state = client.getQueryState<Me>(meKey);
    if (state?.status !== "success" || state.isInvalidated || (write && state.fetchStatus !== "idle")) throw contextError();
    check(state.data);
  };
  const request = async <T>(path: string, init: RequestInit & { json?: unknown; passive?: boolean } = {}) => {
    const write = !!init.method && init.method !== "GET";
    current(write);
    const signal = init.signal ? AbortSignal.any([lifetime, init.signal]) : lifetime;
    if (write) {
      check(await api<Me>("/auth/me", { signal, passive: true }));
      current(true);
    }
    const result = await api<T>(path, {
      ...init,
      signal,
      headers: { ...init.headers, "x-imbc-inquiry-context": identity },
    });
    current(write);
    return result;
  };
  return {
    file: async (id: string, fileId: string, signal: AbortSignal) => {
      current();
      const joined = AbortSignal.any([signal, lifetime]);
      const res = await fetch("/api" + root + "/" + id + "/attachments/" + fileId, {
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal: joined,
        headers: { "x-imbc-inquiry-context": identity },
      });
      if (!res.ok) throw new ApiError(res.status, "inquiry_file_unavailable", "");
      const blob = await res.blob();
      current();
      return blob;
    },
    request,
    list: async (q: string, signal: AbortSignal, passive: boolean) =>
      portalInquiryListSchema.parse(await request(root + "?" + q, { signal, passive })),
    detail: async (id: string, signal: AbortSignal, passive: boolean) => {
      const value = portalInquiryDetailSchema.parse(await request(root + "/" + id, { signal, passive }));
      if (value.thread.id !== id) throw new ApiError(404, "not_found", "");
      return value;
    },
    read: async (row: PortalInquiryRow, isRead: boolean) =>
      portalInquiryReadReceiptSchema.parse(
        await request(root + "/" + row.id + "/read", { method: "PUT", json: { isRead, version: row.version } }),
      ),
    bulk: async (asOf: string) =>
      portalInquiryBulkReadReceiptSchema.parse(await request(root + "/read-all", { method: "POST", json: { asOf } })),
    send: async (id: string | null, body: unknown, key: string) =>
      portalInquiryDetailSchema.parse(
        await request(root + (id ? "/" + id + "/messages" : ""), {
          method: "POST",
          json: body,
          headers: { "Idempotency-Key": key },
        }),
      ),
    /** P1-03: the author removes an own unsent upload; the server refuses a sent or foreign file (404). */
    discard: async (fileId: string) => {
      await request<void>(root + "/attachments/" + encodeURIComponent(fileId), { method: "DELETE" });
    },
    upload: async (file: File, signal: AbortSignal) => {
      const body = new FormData();
      body.append("file", file);
      return portalInquiryAttachmentSchema.parse(
        await request(root + "/attachments", { method: "POST", body, signal }),
      );
    },
  };
}
/** StrictMode's immediate remount keeps the signal; every real unmount fences further writes synchronously. */
export class InquiryLifetime {
  #controller = new AbortController();
  #epoch = 0;
  #active = true;
  get signal() {
    return this.#controller.signal;
  }
  active = () => this.#active;
  enter() {
    const current = ++this.#epoch;
    this.#active = true;
    return () => {
      this.#active = false;
      queueMicrotask(() => {
        if (this.#epoch === current) this.#controller.abort();
      });
    };
  }
}
export type Transport = ReturnType<typeof transport>;
