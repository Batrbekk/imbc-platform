import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { PgBoss } from "pg-boss";
import type { Database } from "../../database/database.module.js";
import type { QueueDb } from "../../database/transaction.js";
import { enqueueNotification } from "../../notifications/enqueue.js";
import type { RequestKind, RequestNative } from "./request-store.js";
export type RequestHook = (
  phase: "audit" | "seal" | "row" | "notification",
  tx: Database,
) => Promise<void>;
export async function commitRequest(
  tx: Database,
  q: QueueDb,
  boss: PgBoss,
  i: {
    kind: RequestKind;
    actorId: string;
    actorOrg: string;
    senderId: string;
    operatorOrg: string;
    before: RequestNative | null;
    after: RequestNative;
    beforeView: unknown;
    staffView: unknown;
    receipt: unknown;
    body: unknown;
    key: string;
    fingerprint: string;
    action: string;
    contactsId: string | null;
    contacts: unknown[];
    ip: string | null;
    hook?: RequestHook;
  },
) {
  const id = randomUUID(),
    diff = {
      operationId: id,
      before: i.before,
      after: i.after,
      beforeView: i.beforeView,
      afterView: i.staffView,
      requestBody: i.body,
      requestFingerprint: i.fingerprint,
      contactRecipients: i.contacts,
    };
  const aid = (
    await tx.execute<{ id: string }>(
      sql`insert into audit_entries(at,user_id,organization_id,action,object_type,object_id,outcome,ip,diff)values(${i.after.updated_at}::timestamptz,${i.actorId},${i.actorOrg},${i.action},${i.kind},${i.after.id},'ok',${i.ip}::inet,${JSON.stringify(diff)}::jsonb)returning id`,
    )
  ).rows[0]!.id;
  await i.hook?.("audit", tx);
  await tx.execute(
    sql`insert into request_operation(id,imbc_request_id,operator_request_id,sender_user_id,operator_organization_id,profile_id,manufacturer_organization_id,actor_id,actor_organization_id,action,idempotency_key,request_fingerprint,request_body,audit_entry_id,before_record,after_record,response_receipt,before_hash,after_hash,response_hash,contacts_revision_id,contact_recipients,recorded_at)values(${id},${i.kind === "imbc_request" ? i.after.id : null},${i.kind === "operator_request" ? i.after.id : null},${i.senderId},${i.operatorOrg},${i.after.profile_id},${i.after.manufacturer_organization_id},${i.actorId},${i.actorOrg},${i.action},${i.key},${i.fingerprint},${JSON.stringify(i.body)}::jsonb,${aid},${i.before === null ? sql`null::jsonb` : sql`${JSON.stringify(i.before)}::jsonb`},${JSON.stringify(i.after)}::jsonb,${JSON.stringify(i.receipt)}::jsonb,${i.before === null ? null : "derive"},'derive','derive',${i.contactsId},${JSON.stringify(i.contacts)}::jsonb,${i.after.updated_at}::timestamptz)`,
  );
  await i.hook?.("seal", tx);
  await tx.execute(
    sql`select set_config('imbc.request_operation_id',${id},true)`,
  );
  if (!i.before) {
    await tx.execute(
      sql`insert into ${sql.identifier(i.kind)} select(r).*from jsonb_populate_record(null::${sql.identifier(i.kind)},${JSON.stringify(i.after)}::jsonb)r`,
    );
    if (i.kind === "operator_request")
      await tx.execute(
        sql`insert into operator_request_party(operator_request_id,operator_organization_id,sender_user_id)values(${i.after.id},${i.operatorOrg},${i.senderId})`,
      );
  } else
    await tx.execute(
      sql`update ${sql.identifier(i.kind)} set status=${i.after.status},reply=${i.after.reply},replied_by=${i.after.replied_by},replied_at=${i.after.replied_at}::timestamptz,updated_at=${i.after.updated_at}::timestamptz where id=${i.after.id}`,
    );
  await i.hook?.("row", tx);
  const rules: Record<string, "NOT-07" | "NOT-08" | "NOT-13" | "NOT-14"> = {
    "imbc_request.sent": "NOT-07",
    "imbc_request.answered": "NOT-08",
    "operator_request.sent": "NOT-13",
    "operator_request.replied": "NOT-14",
  };
  const rule = rules[i.action];
  if (rule) {
    const eventKey = rule + ":request:" + id;
    await tx.execute(
      sql`insert into request_notification_outbox(operation_id,rule,event_key,created_at)values(${id},${rule},${eventKey},${i.after.updated_at}::timestamptz)`,
    );
    await enqueueNotification(
      boss,
      {
        rule,
        eventKey,
        related: { type: "request_operation", id },
        ...(rule === "NOT-08" || rule === "NOT-14"
          ? { accountId: i.senderId }
          : {}),
        ...(i.after.profile_id ? { profileId: i.after.profile_id } : {}),
        params: {},
      },
      q,
    );
  }
  await i.hook?.("notification", tx);
}
