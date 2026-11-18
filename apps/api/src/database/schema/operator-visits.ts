import { sql } from "drizzle-orm";
import {
  pgTable,
  uuid,
  date,
  timestamp,
  integer,
  text,
  jsonb,
  uniqueIndex,
  index,
  foreignKey,
  check,
} from "drizzle-orm/pg-core";
import { id } from "./_shared.js";
import { organizations, userAccounts } from "./access.js";
import { manufacturerProfile } from "./profile.js";
import { fileObject, fileVersion } from "./files.js";
import { auditEntries } from "./platform.js";
import { markState } from "./enums.js";

/** OPR-21/IMBC-04: canonical singular mark; legacy plural decisions are not guessed or migrated. */
export const operatorVisitMark = pgTable(
  "operator_visit_mark",
  {
    id: id(),
    operatorOrganizationId: uuid("operator_organization_id")
      .notNull()
      .references(() => organizations.id),
    profileId: uuid("profile_id").notNull(),
    manufacturerOrganizationId: uuid("manufacturer_organization_id").notNull(),
    visitedOn: date("visited_on").notNull(),
    fileObjectId: uuid("file_object_id"),
    fileVersionId: uuid("file_version_id"),
    fileVersionNumber: integer("file_version_number"),
    recordedBy: uuid("recorded_by")
      .notNull()
      .references(() => userAccounts.id),
    recordedAt: timestamp("recorded_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    decision: markState("decision").notNull().default("waiting"),
    decidedBy: uuid("decided_by").references(() => userAccounts.id),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("operator_visit_mark_scope_uq").on(
      t.id,
      t.profileId,
      t.manufacturerOrganizationId,
      t.operatorOrganizationId,
    ),
    index("operator_visit_mark_list_idx").on(
      t.profileId,
      t.operatorOrganizationId,
      t.recordedAt,
      t.id,
    ),
    foreignKey({
      name: "operator_visit_manufacturer_scope_fk",
      columns: [t.profileId, t.manufacturerOrganizationId],
      foreignColumns: [
        manufacturerProfile.id,
        manufacturerProfile.organizationId,
      ],
    }),
    foreignKey({
      name: "operator_visit_file_owner_fk",
      columns: [t.fileObjectId, t.operatorOrganizationId],
      foreignColumns: [fileObject.id, fileObject.organizationId],
    }),
    foreignKey({
      name: "operator_visit_file_version_fk",
      columns: [t.fileVersionId, t.fileObjectId],
      foreignColumns: [fileVersion.id, fileVersion.fileObjectId],
    }),
    check(
      "operator_visit_file_pin_ck",
      sql`(${t.fileObjectId} is null and ${t.fileVersionId} is null and ${t.fileVersionNumber} is null) or (${t.fileObjectId} is not null and ${t.fileVersionId} is not null and ${t.fileVersionNumber} is not null and ${t.fileVersionNumber}>0)`,
    ),
    check(
      "operator_visit_decision_ck",
      sql`(${t.decision}='waiting' and ${t.decidedBy} is null and ${t.decidedAt} is null) or (${t.decision} in ('validated','rejected') and ${t.decidedBy} is not null and ${t.decidedAt} is not null and ${t.decidedAt}>${t.recordedAt})`,
    ),
  ],
);
/** Full audit + operation receipt is append-only; historical user org moves remain possible. */
export const operatorVisitOperation = pgTable(
  "operator_visit_operation",
  {
    id: uuid("id").primaryKey(),
    visitId: uuid("visit_id").notNull(),
    profileId: uuid("profile_id").notNull(),
    manufacturerOrganizationId: uuid("manufacturer_organization_id").notNull(),
    operatorOrganizationId: uuid("operator_organization_id").notNull(),
    actorId: uuid("actor_id")
      .notNull()
      .references(() => userAccounts.id),
    action: text("action").notNull(),
    idempotencyKey: uuid("idempotency_key").notNull(),
    requestFingerprint: text("request_fingerprint").notNull(),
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
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex("operator_visit_operation_actor_key_uq").on(
      t.actorId,
      t.idempotencyKey,
    ),
    uniqueIndex("operator_visit_operation_visit_transaction_uq").on(
      t.visitId,
      t.transactionId,
    ),
    uniqueIndex("operator_visit_operation_audit_uq").on(t.auditEntryId),
    index("operator_visit_operation_history_idx").on(
      t.profileId,
      t.visitId,
      t.recordedAt,
      t.id,
    ),
    foreignKey({
      name: "operator_visit_operation_scope_fk",
      columns: [
        t.visitId,
        t.profileId,
        t.manufacturerOrganizationId,
        t.operatorOrganizationId,
      ],
      foreignColumns: [
        operatorVisitMark.id,
        operatorVisitMark.profileId,
        operatorVisitMark.manufacturerOrganizationId,
        operatorVisitMark.operatorOrganizationId,
      ],
    }),
    check(
      "operator_visit_operation_action_ck",
      sql`${t.action} in ('operator_visit.created','operator_visit.decided')`,
    ),
    check(
      "operator_visit_operation_fingerprint_ck",
      sql`${t.requestFingerprint} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "operator_visit_operation_before_ck",
      sql`(${t.action}='operator_visit.created')=(${t.beforeRecord} is null) and (${t.beforeRecord} is null)=(${t.beforeHash} is null)`,
    ),
  ],
);
