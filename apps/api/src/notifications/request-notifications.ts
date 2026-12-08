import { DEFAULT_LOCALE, type Locale } from "@imbc/contracts";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../database/database.module.js";
import {
  renderNotification,
  notificationSectionName,
} from "../mail/templates.js";
import type { NotifyJob } from "./enqueue.js";
import { PermanentNotificationError } from "./errors.js";
import { appLink } from "./links.js";
import type { Recipient } from "./recipients.js";
const rules = ["NOT-07", "NOT-08", "NOT-13", "NOT-14"] as const;
export const isRequestNotice = (rule: string) =>
  (rules as readonly string[]).includes(rule);
const contacts = z.array(
  z.strictObject({
    contactId: z.uuid(),
    email: z.string().nullable(),
    languageAccountId: z.uuid().nullable(),
  }),
);
export async function requestNoticeContext(db: Database, job: NotifyJob) {
  const fail = () =>
    new PermanentNotificationError(
      "request notification: invalid immutable event scope",
    );
  if (job.related?.type === "portal_inquiry_message") {
    if (!isRequestNotice(job.rule) || job.eventKey !== job.rule + ":inquiry:" + job.related.id ||
        job.organizationId !== undefined || Object.keys(job.params).length) throw fail();
    const raw = (await db.execute<{ context: unknown }>(
      sql`select portal_inquiry_notice_context(${job.related.id}) context`,
    )).rows[0]?.context;
    const result = z.strictObject({
      id: z.uuid(), rule: z.enum(rules), senderId: z.uuid(), operatorOrg: z.uuid().nullable(), profileId: z.uuid().nullable(),
      manufacturerOrg: z.uuid().nullable(), contacts, record: z.record(z.string(),z.unknown()), view: z.record(z.string(),z.unknown()),
    }).safeParse(raw);
    if (!result.success) throw fail();
    const c = result.data;
    if ((!c.operatorOrg && !(c.rule === "NOT-08" && c.manufacturerOrg)) || c.id !== job.related.id || c.rule !== job.rule || (job.profileId ?? null) !== c.profileId ||
        (c.rule === "NOT-08" || c.rule === "NOT-14" ? job.accountId !== c.senderId : job.accountId !== undefined)) throw fail();
    return c;
  }
  if (
    !isRequestNotice(job.rule) ||
    job.related?.type !== "request_operation" ||
    job.eventKey !== job.rule + ":request:" + job.related.id ||
    Object.keys(job.params).length !== 0
  )
    throw fail();
  const c = (
    await db.execute<{
      id: string;
      action: string;
      senderId: string;
      operatorOrg: string;
      profileId: string | null;
      manufacturerOrg: string | null;
      record: Record<string, unknown>;
      view: Record<string, unknown>;
      contacts: unknown;
      valid: boolean;
    }>(
      sql`select op.id,op.action,op.sender_user_id as "senderId",op.operator_organization_id as "operatorOrg",op.profile_id as "profileId",op.manufacturer_organization_id as "manufacturerOrg",op.after_record record,a.diff->'afterView'view,op.contact_recipients contacts,op.after_hash=request_record_hash(op.after_record)and op.response_hash=request_record_hash(op.response_receipt)and a.diff->'after'=op.after_record and a.diff->'contactRecipients'=op.contact_recipients and a.diff->>'operationId'=op.id::text and a.user_id=op.actor_id and a.organization_id=op.actor_organization_id and a.action=op.action and a.outcome='ok' valid from request_operation op join audit_entries a on a.id=op.audit_entry_id join request_notification_outbox o on o.operation_id=op.id and o.rule=${job.rule} and o.event_key=${job.eventKey} where op.id=${job.related.id}`,
    )
  ).rows[0];
  if (
    !c ||
    !c.valid ||
    (
      {
        "NOT-07": "imbc_request.sent",
        "NOT-08": "imbc_request.answered",
        "NOT-13": "operator_request.sent",
        "NOT-14": "operator_request.replied",
      } as Record<string, string>
    )[job.rule] !== c.action ||
    (job.profileId ?? null) !== c.profileId ||
    job.organizationId !== undefined ||
    (job.rule === "NOT-08" || job.rule === "NOT-14"
      ? job.accountId !== c.senderId
      : job.accountId !== undefined)
  )
    throw fail();
  return { ...c, contacts: contacts.parse(c.contacts) };
}
/** Captured source addresses, never a later mutable working Contacts graph. */
export async function requestContactRecipients(
  db: Database,
  job: NotifyJob,
): Promise<Recipient[]> {
  const c = await requestNoticeContext(db, job);
  if (job.rule !== "NOT-13")
    throw new PermanentNotificationError(
      "request notification: wrong contact rule",
    );
  return c.contacts.flatMap((v) =>
    v.email
      ? [
          {
            email: v.email,
            source: "contact" as const,
            accountId: null,
            languageAccountId: v.languageAccountId,
          },
        ]
      : [],
  );
}
/** The original requester only; an account moved to another organisation cannot receive its old employer's answer. */
function requesterScope(c: {operatorOrg: string|null; manufacturerOrg: string|null}) {
  return c.operatorOrg ? {id:c.operatorOrg, role:"operator"} : {id:c.manufacturerOrg, role:"manufacturer"};
}
export async function requestPersonRecipients(
  db: Database,
  job: NotifyJob,
): Promise<Recipient[]> {
  const c = await requestNoticeContext(db, job), org = requesterScope(c);
  return (
    await db.execute<{ id: string; email: string }>(
      sql`select u.id,u.email from user_accounts u join organizations o on o.id=u.organization_id and o.type=${org.role} where u.id=${c.senderId} and u.organization_id=${org.id} and u.role=${org.role} and u.state<>'blocked'`,
    )
  ).rows.map((u) => ({
    email: u.email,
    source: "account" as const,
    accountId: u.id,
    languageAccountId: u.id,
  }));
}
export async function renderRequestNotice(
  db: Database,
  job: NotifyJob,
  locale: Locale,
  recipient: Recipient,
  publicUrl: string,
) {
  const c = await requestNoticeContext(db, job),
    record = c.record,
    v = c.view,
    producerSafe = job.rule === "NOT-13" && recipient.source === "contact";
  if (
    job.rule === "NOT-13" &&
    !["contact", "imbc_mailbox"].includes(recipient.source)
  )
    throw new PermanentNotificationError(
      "request notification: invalid audience",
    );
  const code = job.rule as (typeof rules)[number],
    identity = producerSafe
      ? ""
      : [v.operatorOrganizationName, v.senderName]
          .filter((x) => typeof x === "string" && x)
          .join(" — "),
    name =
      typeof v.organizationName === "string"
        ? v.organizationName
        : typeof (v.profile as { organizationName?: unknown } | null)
              ?.organizationName === "string"
          ? (v.profile as { organizationName: string }).organizationName
          : "";
  const target = job.related?.type === "portal_inquiry_message"
    ? (job.rule === "NOT-07" || (job.rule === "NOT-13" && !producerSafe) ? "/imbc/requests/inbox" : producerSafe ? "/manufacturer/requests/inbox" : !c.operatorOrg && job.rule === "NOT-08" ? "/manufacturer/requests" : "/operator/requests")
    : job.rule === "NOT-07"
      ? "/imbc/requests"
      : job.rule === "NOT-13"
        ? producerSafe
          ? "/manufacturer/requests"
          : "/imbc/requests/operator"
        : "/operator/requests" + (job.rule === "NOT-14" ? "/manufacturer" : "");
  return renderNotification(code, locale, {
    identity,
    masked: String(producerSafe),
    displayId: typeof record.displayId === "string" ? record.displayId : "",
    attachments: typeof record.attachments === "number" ? String(record.attachments) : "",
    name,
    subject: typeof record.subject === "string" ? record.subject : "",
    message:
      typeof record.message === "string"
        ? record.message
        : typeof record.free_text === "string"
          ? record.free_text
          : "",
    reply: typeof record.reply === "string" ? record.reply : "",
    section: notificationSectionName(
      locale,
      typeof record.section_kind === "string" ? record.section_kind : null,
    ),
    link: appLink(publicUrl, target) + (job.related?.type === "portal_inquiry_message" && z.uuid().safeParse(record.threadId).success ? "?inquiry=" + record.threadId : ""),
  });
}

/** Rechecked inside the recipient journal/SMTP transaction; no delivery by a stale requester-org lookup. */
export async function requestRecipientLanguage(
  db: Database,
  job: NotifyJob,
  r: Recipient,
): Promise<Locale | null> {
  // Acquire before every mutable authority read, including missing-row predicates.
  // Writers take the exclusive statement fence before obtaining identity tuple locks.
  await db.execute(sql`select request_identity_snapshot_lock()`);
  const c = await requestNoticeContext(db, job),
    enabled = (
      await db.execute<{ enabled: boolean }>(
        sql`select request_lock_notice_rule(${job.rule}) enabled`,
      )
    ).rows[0]?.enabled;
  if (!enabled) return null;
  const accounts = (
    await db.execute<{
      id: string;
      role: string;
      email: string;
      org: string;
      state: string;
      language: Locale;
    }>(
      sql`select id,role,email,organization_id org,state,locale language from user_accounts where lower(btrim(email))=lower(btrim(${r.email}))or id=${r.accountId} or id=${r.languageAccountId} order by id`,
    )
  ).rows;
  if (accounts.some(a => a.role === "observer" && (a.id === r.accountId || a.email.trim().toLowerCase() === r.email.trim().toLowerCase()))) return null;
  if (job.rule === "NOT-08" || job.rule === "NOT-14") {
    const a = accounts.find((a) => a.id === c.senderId), org = requesterScope(c);
    if (
      !a ||
      a.id !== r.accountId ||
      a.role !== org.role ||
      a.org !== org.id ||
      a.state === "blocked" ||
      a.email.toLowerCase() !== r.email.toLowerCase()
    )
      return null;
    if (!(await db.execute(sql`select id from organizations where id=${org.id} and type=${org.role}`)).rows.length) return null;
    if (r.languageAccountId !== a.id || r.source !== "account") return null;
    return a.language ?? DEFAULT_LOCALE;
  }
  if (r.source === "contact") {
    const captured = c.contacts.find(v => v.email?.trim().toLowerCase() === r.email.trim().toLowerCase() && v.languageAccountId === r.languageAccountId);
    if (job.rule !== "NOT-13" || r.accountId !== null || !captured) return null;
    if (!(await db.execute(sql`select id from organizations where id=${c.manufacturerOrg} and type='manufacturer'`)).rows.length) return null;
    // Addresses are immutable capture facts; language follows the current manufacturer
    // account in the same organization, using the existing canonical resolver order.
    // A former language account moved elsewhere cannot supply its new employer's locale.
    const languageAccount = (await db.execute<{ id: string; language: Locale }>(
      sql`select id,locale language from user_accounts where organization_id=${c.manufacturerOrg} and role='manufacturer' order by id limit 1`,
    )).rows[0];
    return languageAccount?.language ?? DEFAULT_LOCALE;
  }
  if (r.source === "imbc_mailbox") {
    if (r.accountId !== null || r.languageAccountId !== null) return null;
    return (await db.execute(sql`select id from organizations where type='imbc'and lower(btrim(notification_mailbox))=lower(btrim(${r.email}))`)).rows.length ? DEFAULT_LOCALE : null;
  }
  return null;
}

/** Source-compatible permission probe; final delivery additionally consumes the language proof. */
export async function requestRecipientAllowed(db: Database, job: NotifyJob, recipient: Recipient): Promise<boolean> {
  return (await requestRecipientLanguage(db, job, recipient)) !== null;
}
