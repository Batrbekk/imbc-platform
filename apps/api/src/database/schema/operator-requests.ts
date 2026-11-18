import { sql } from "drizzle-orm";
import {
  pgTable,
  uuid,
  text,
  jsonb,
  timestamp,
  uniqueIndex,
  index,
  check,
  foreignKey,
} from "drizzle-orm/pg-core";
import { id } from "./_shared.js";
import { organizations, userAccounts } from "./access.js";
import { manufacturerProfile, sectionRevision } from "./profile.js";
import { auditEntries } from "./platform.js";
import { sectionKind, requestState } from "./enums.js";
const clock = (name: string) =>
  timestamp(name, { withTimezone: true, precision: 6 });
/** Canonical39: only the requesting operator user owns Class D. No legacy rows guessed. */
export const imbcRequest = pgTable(
  "imbc_request",
  {
    id: id(),
    legacySourceId: uuid("legacy_source_id"),
    legacySourceHash: text("legacy_source_hash"),
    senderUserId: uuid("sender_user_id")
      .notNull()
      .references(() => userAccounts.id),
    operatorOrganizationId: uuid("operator_organization_id")
      .notNull()
      .references(() => organizations.id),
    profileId: uuid("profile_id"),
    manufacturerOrganizationId: uuid("manufacturer_organization_id"),
    subject: text("subject").notNull(),
    message: text("message").notNull(),
    status: requestState("status").notNull().default("open"),
    reply: text("reply"),
    repliedBy: uuid("replied_by").references(() => userAccounts.id),
    repliedAt: clock("replied_at"),
    createdAt: clock("created_at").notNull(),
    updatedAt: clock("updated_at").notNull(),
  },
  (t) => [
    check(
      "imbc_request_legacy_pair_ck",
      sql`(${t.legacySourceId}is null)=(${t.legacySourceHash}is null)and(${t.legacySourceId}is null or(${t.legacySourceId}=${t.id}and ${t.legacySourceHash}~'^[0-9a-f]{64}$'))`,
    ),
    uniqueIndex("imbc_request_owner_scope_uq").on(
      t.id,
      t.senderUserId,
      t.operatorOrganizationId,
    ),
    index("imbc_request_owner_idx").on(
      t.senderUserId,
      t.operatorOrganizationId,
      t.createdAt,
      t.id,
    ),
    index("imbc_request_staff_idx").on(t.status, t.createdAt, t.id),
    foreignKey({
      name: "imbc_request_profile_scope_fk",
      columns: [t.profileId, t.manufacturerOrganizationId],
      foreignColumns: [
        manufacturerProfile.id,
        manufacturerProfile.organizationId,
      ],
    }),
    check(
      "imbc_request_profile_pair_ck",
      sql`(${t.profileId}is null)=(${t.manufacturerOrganizationId}is null)`,
    ),
    check(
      "imbc_request_reply_pair_ck",
      sql`(${t.reply}is null)=(${t.repliedAt}is null)and(${t.reply}is null)=(${t.repliedBy}is null)and(${t.status}='closed'or ${t.reply}is null)`,
    ),
    check(
      "imbc_request_text_ck",
      sql`length(btrim(${t.subject}))between 1 and 256 and length(btrim(${t.message}))between 1 and 20000`,
    ),
  ],
);
/** Class B contains the anonymous ask only; never a sender/operator identity. */
export const operatorRequest = pgTable(
  "operator_request",
  {
    id: id(),
    legacySourceId: uuid("legacy_source_id"),
    legacySourceHash: text("legacy_source_hash"),
    profileId: uuid("profile_id").notNull(),
    manufacturerOrganizationId: uuid("manufacturer_organization_id").notNull(),
    sectionKind: sectionKind("section_kind"),
    freeText: text("free_text"),
    status: requestState("status").notNull().default("open"),
    reply: text("reply"),
    repliedBy: uuid("replied_by").references(() => userAccounts.id),
    repliedAt: clock("replied_at"),
    createdAt: clock("created_at").notNull(),
    updatedAt: clock("updated_at").notNull(),
  },
  (t) => [
    check(
      "operator_request_legacy_pair_ck",
      sql`(${t.legacySourceId}is null)=(${t.legacySourceHash}is null)and(${t.legacySourceId}is null or(${t.legacySourceId}=${t.id}and ${t.legacySourceHash}~'^[0-9a-f]{64}$'))`,
    ),
    uniqueIndex("operator_request_profile_scope_uq").on(
      t.id,
      t.profileId,
      t.manufacturerOrganizationId,
    ),
    index("operator_request_profile_idx").on(
      t.profileId,
      t.status,
      t.createdAt,
      t.id,
    ),
    foreignKey({
      name: "operator_request_profile_scope_fk",
      columns: [t.profileId, t.manufacturerOrganizationId],
      foreignColumns: [
        manufacturerProfile.id,
        manufacturerProfile.organizationId,
      ],
    }),
    check(
      "operator_request_ask_ck",
      sql`(${t.sectionKind}is not null or ${t.freeText}is not null)and(${t.freeText}is null or length(btrim(${t.freeText}))between 1 and 20000)`,
    ),
    check(
      "operator_request_reply_ck",
      sql`(${t.status}='open'and ${t.reply}is null and ${t.repliedAt}is null and ${t.repliedBy}is null)or(${t.status}='closed'and length(btrim(${t.reply}))between 1 and 20000 and ${t.repliedAt}is not null and(${t.repliedBy}is not null or ${t.legacySourceId}is not null))`,
    ),
  ],
);
/** Class C/D identity table is never selected in a producer query. Historical userOrg moves remain possible. */
export const operatorRequestParty = pgTable(
  "operator_request_party",
  {
    operatorRequestId: uuid("operator_request_id")
      .primaryKey()
      .references(() => operatorRequest.id),
    operatorOrganizationId: uuid("operator_organization_id")
      .notNull()
      .references(() => organizations.id),
    senderUserId: uuid("sender_user_id")
      .notNull()
      .references(() => userAccounts.id),
  },
  (t) => [
    uniqueIndex("operator_request_party_owner_scope_uq").on(
      t.operatorRequestId,
      t.senderUserId,
      t.operatorOrganizationId,
    ),
    index("operator_request_sender_idx").on(
      t.senderUserId,
      t.operatorOrganizationId,
      t.operatorRequestId,
    ),
  ],
);
/** Immutable exact-subject operation, response receipt and contact graph snapshot; not a generic UUID membership check. */
export const requestOperation = pgTable(
  "request_operation",
  {
    id: uuid("id").primaryKey(),
    imbcRequestId: uuid("imbc_request_id"),
    operatorRequestId: uuid("operator_request_id"),
    senderUserId: uuid("sender_user_id").notNull(),
    operatorOrganizationId: uuid("operator_organization_id").notNull(),
    profileId: uuid("profile_id"),
    manufacturerOrganizationId: uuid("manufacturer_organization_id"),
    actorId: uuid("actor_id")
      .notNull()
      .references(() => userAccounts.id),
    actorOrganizationId: uuid("actor_organization_id")
      .notNull()
      .references(() => organizations.id),
    action: text("action").notNull(),
    idempotencyKey: uuid("idempotency_key").notNull(),
    requestFingerprint: text("request_fingerprint").notNull(),
    requestBody: jsonb("request_body").notNull(),
    transactionId: text("transaction_id")
      .notNull()
      .default(sql`pg_current_xact_id()::text`),
    auditEntryId: uuid("audit_entry_id")
      .notNull()
      .references(() => auditEntries.id),
    beforeRecord: jsonb("before_record"),
    afterRecord: jsonb("after_record").notNull(),
    responseReceipt: jsonb("response_receipt").notNull(),
    beforeHash: text("before_hash"),
    afterHash: text("after_hash").notNull(),
    responseHash: text("response_hash").notNull(),
    contactRecipients: jsonb("contact_recipients").notNull(),
    contactsRevisionId: uuid("contacts_revision_id"),
    recordedAt: clock("recorded_at").notNull(),
  },
  (t) => [
    uniqueIndex("request_operation_actor_key_uq").on(
      t.actorId,
      t.idempotencyKey,
    ),
    uniqueIndex("request_operation_audit_uq").on(t.auditEntryId),
    index("request_operation_history_idx").on(t.recordedAt, t.id),
    foreignKey({
      name: "request_operation_imbc_owner_fk",
      columns: [t.imbcRequestId, t.senderUserId, t.operatorOrganizationId],
      foreignColumns: [
        imbcRequest.id,
        imbcRequest.senderUserId,
        imbcRequest.operatorOrganizationId,
      ],
    }),
    foreignKey({
      name: "request_operation_operator_owner_fk",
      columns: [t.operatorRequestId, t.senderUserId, t.operatorOrganizationId],
      foreignColumns: [
        operatorRequestParty.operatorRequestId,
        operatorRequestParty.senderUserId,
        operatorRequestParty.operatorOrganizationId,
      ],
    }),
    foreignKey({
      name: "request_operation_operator_profile_fk",
      columns: [t.operatorRequestId, t.profileId, t.manufacturerOrganizationId],
      foreignColumns: [
        operatorRequest.id,
        operatorRequest.profileId,
        operatorRequest.manufacturerOrganizationId,
      ],
    }),
    foreignKey({
      name: "request_operation_contacts_scope_fk",
      columns: [t.contactsRevisionId, t.manufacturerOrganizationId],
      foreignColumns: [sectionRevision.id, sectionRevision.organizationId],
    }),
    check(
      "request_operation_one_subject_ck",
      sql`(${t.imbcRequestId}is null)<>(${t.operatorRequestId}is null)`,
    ),
    check(
      "request_operation_action_ck",
      sql`${t.action}in('imbc_request.sent','imbc_request.answered','imbc_request.closed','operator_request.sent','operator_request.replied')`,
    ),
    check(
      "request_operation_hash_ck",
      sql`${t.requestFingerprint}~'^[0-9a-f]{64}$'and(${t.beforeRecord}is null)=(${t.beforeHash}is null)`,
    ),
  ],
);
/** Every old flat row is accounted for without exposing its identity to manufacturers or inventing its provenance. */
export const requestLegacyCapture = pgTable(
  "request_legacy_capture",
  {
    sourceTable: text("source_table").notNull(),
    sourceId: uuid("source_id").notNull(),
    originalRecord: jsonb("original_record").notNull(),
    originalHash: text("original_hash").notNull(),
    capturedAt: clock("captured_at").notNull().defaultNow(),
    sourceRevision: text("source_revision").notNull(),
  },
  (t) => [
    uniqueIndex("request_legacy_source_uq").on(t.sourceTable, t.sourceId),
    check(
      "request_legacy_source_ck",
      sql`${t.sourceTable}in('imbc_requests','operator_requests')`,
    ),
    check("request_legacy_hash_ck", sql`${t.originalHash}~'^[0-9a-f]{64}$'`),
  ],
);

/** Durable ID-only notification event, correlated with the immutable business operation. */
export const requestNotificationOutbox = pgTable(
  "request_notification_outbox",
  {
    operationId: uuid("operation_id")
      .primaryKey()
      .references(() => requestOperation.id),
    rule: text("rule").notNull(),
    eventKey: text("event_key").notNull(),
    createdAt: clock("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("request_notification_event_uq").on(t.rule, t.eventKey),
    check(
      "request_notification_rule_ck",
      sql`${t.rule}in('NOT-07','NOT-08','NOT-13','NOT-14')`,
    ),
  ],
);

/** One explicit original-row accounting result. Unknown lineage remains readable to staff, not lost. */
export const requestLegacyMapping = pgTable(
  "request_legacy_mapping",
  {
    sourceTable: text("source_table").notNull(),
    sourceId: uuid("source_id").notNull(),
    imbcRequestId: uuid("imbc_request_id").references(() => imbcRequest.id),
    operatorRequestId: uuid("operator_request_id").references(
      () => operatorRequest.id,
    ),
    issueCodes: text("issue_codes").array().notNull(),
    mappedAt: clock("mapped_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("request_legacy_mapping_source_uq").on(
      t.sourceTable,
      t.sourceId,
    ),
    foreignKey({
      name: "request_legacy_mapping_capture_fk",
      columns: [t.sourceTable, t.sourceId],
      foreignColumns: [
        requestLegacyCapture.sourceTable,
        requestLegacyCapture.sourceId,
      ],
    }),
    check(
      "request_legacy_mapping_subject_ck",
      sql`not(${t.imbcRequestId}is not null and ${t.operatorRequestId}is not null)`,
    ),
  ],
);
