import { sql, type SQL } from "drizzle-orm";
import type { Database } from "../../database/database.module.js";
import type { AuthUser } from "../auth/auth.types.js";
import type { RequestMode } from "./request-scope.js";
export type RequestKind = "imbc_request" | "operator_request";
export type RequestNative = {
  id: string;
  legacy_source_id: string | null;
  legacy_source_hash: string | null;
  sender_user_id?: string;
  operator_organization_id?: string;
  profile_id: string | null;
  manufacturer_organization_id: string | null;
  subject?: string;
  message?: string;
  section_kind?: string | null;
  free_text?: string | null;
  status: "open" | "closed";
  reply: string | null;
  replied_by: string | null;
  replied_at: string | null;
  created_at: string;
  updated_at: string;
};
export const table = (kind: RequestKind) => sql.identifier(kind);
export function owner(kind: RequestKind, mode: RequestMode, a: AuthUser): SQL {
  if (mode === "staff") return sql`true`;
  if (mode === "manufacturer")
    return sql`r.manufacturer_organization_id=${a.organizationId}`;
  return kind === "imbc_request"
    ? sql`r.sender_user_id=${a.id} and r.operator_organization_id=${a.organizationId}`
    : sql`exists(select 1 from operator_request_party p where p.operator_request_id=r.id and p.sender_user_id=${a.id} and p.operator_organization_id=${a.organizationId})`;
}
export async function lockedRequest(
  tx: Database,
  kind: RequestKind,
  mode: RequestMode,
  a: AuthUser,
  id: string,
) {
  return (
    (
      await tx.execute<{ native: RequestNative }>(
        sql`select request_native_row(to_jsonb(r),${kind}) native from ${table(kind)} r where r.id=${id} and ${owner(kind, mode, a)} for no key update of r`,
      )
    ).rows[0]?.native ?? null
  );
}
export async function normalizeRequest(
  tx: Database,
  kind: RequestKind,
  p: unknown,
) {
  return (
    await tx.execute<{ native: RequestNative }>(
      sql`select request_native_row(${JSON.stringify(p)}::jsonb,${kind})native`,
    )
  ).rows[0]!.native;
}
export async function clockRequest(tx: Database, b: RequestNative | null) {
  return (
    await tx.execute<{ at: string }>(
      sql`select to_char(greatest(clock_timestamp(),coalesce(${b?.updated_at ?? null}::timestamptz,'-infinity'::timestamptz)+interval '1 microsecond')at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')at`,
    )
  ).rows[0]!.at;
}
/** Metadata is bounded to the selected page and stays inside its trusted scope transaction.
 * The manufacturer path does not query the party table, operator names or sender accounts. */
export async function requestViews(
  tx: Database,
  kind: RequestKind,
  rows: RequestNative[],
  mode: RequestMode,
  trustedParty?: { senderId: string; operatorOrg: string },
): Promise<Record<string, unknown>[]> {
  if (!rows.length) return [];
  const parties =
    kind === "operator_request" && mode !== "manufacturer"
      ? (
          await tx.execute<{
            id: string;
            senderId: string;
            operatorOrg: string;
          }>(
            sql`select operator_request_id id,sender_user_id as "senderId",operator_organization_id as "operatorOrg" from operator_request_party where operator_request_id = any(${sql.param(rows.map((n) => n.id))}::uuid[])`,
          )
        ).rows
      : [];
  const byParty = new Map(parties.map((p) => [p.id, p]));
  const orgIds = new Set(
    rows.flatMap((n) =>
      n.manufacturer_organization_id ? [n.manufacturer_organization_id] : [],
    ),
  );
  const userIds = new Set<string>();
  if (mode !== "manufacturer")
    for (const n of rows) {
      const p = byParty.get(n.id) ?? trustedParty;
      const org = n.operator_organization_id ?? p?.operatorOrg;
      const sender = n.sender_user_id ?? p?.senderId;
      if (org) orgIds.add(org);
      if (sender) userIds.add(sender);
      if (n.replied_by) userIds.add(n.replied_by);
    }
  const orgs = orgIds.size
    ? (
        await tx.execute<{ id: string; name: string }>(
          sql`select id,name from organizations where id=any(${sql.param([...orgIds])}::uuid[]) order by id for share`,
        )
      ).rows
    : [];
  const users = userIds.size
    ? (
        await tx.execute<{ id: string; name: string | null }>(
          sql`select id,full_name name from user_accounts where id=any(${sql.param([...userIds])}::uuid[]) order by id for share`,
        )
      ).rows
    : [];
  const orgNames = new Map(orgs.map((o) => [o.id, o.name])),
    userNames = new Map(users.map((u) => [u.id, u.name]));
  return rows.map((n) => {
    const common = {
      id: n.id,
      status: n.status,
      reply: n.reply,
      repliedAt: n.replied_at,
      createdAt: n.created_at,
      updatedAt: n.updated_at,
    };
    const name = n.manufacturer_organization_id
      ? (orgNames.get(n.manufacturer_organization_id) ?? "")
      : "";
    if (kind === "imbc_request") {
      const own = {
        ...common,
        senderUserId: n.sender_user_id,
        operatorOrganizationId: n.operator_organization_id,
        subject: n.subject,
        message: n.message,
        profile: n.profile_id
          ? { id: n.profile_id, organizationName: name }
          : null,
      };
      return mode === "staff"
        ? {
            ...own,
            operatorOrganizationName:
              orgNames.get(n.operator_organization_id!) ?? "",
            senderName: userNames.get(n.sender_user_id!) ?? null,
            repliedByName: n.replied_by
              ? (userNames.get(n.replied_by) ?? null)
              : null,
          }
        : own;
    }
    const safe = {
      ...common,
      profileId: n.profile_id,
      organizationName: name,
      sectionKind: n.section_kind,
      freeText: n.free_text,
    };
    if (mode === "manufacturer") return safe;
    const party = byParty.get(n.id) ?? trustedParty;
    if (!party) throw Error("Request lacks its exact private party");
    const own = {
      ...safe,
      senderUserId: party.senderId,
      operatorOrganizationId: party.operatorOrg,
    };
    return mode === "staff"
      ? {
          ...own,
          operatorOrganizationName: orgNames.get(party.operatorOrg) ?? "",
          senderName: userNames.get(party.senderId) ?? null,
        }
      : own;
  });
}
export async function requestView(
  tx: Database,
  kind: RequestKind,
  n: RequestNative,
  mode: RequestMode,
  trustedParty?: { senderId: string; operatorOrg: string },
) {
  return (await requestViews(tx, kind, [n], mode, trustedParty))[0]!;
}
