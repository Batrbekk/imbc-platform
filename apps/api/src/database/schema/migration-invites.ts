import { sql } from 'drizzle-orm';
import { check, foreignKey, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { userAccounts } from './access.js';
import { locale } from './enums.js';
import { importApplyRun, importAttestation, importBatch, importTarget } from './initial-import.js';
import { auditEntries } from './platform.js';
import { manufacturerProfile } from './profile.js';

// Runtime types for SQL 42. The append-only and accepted-batch constraints are
// enforced by the accompanying SQL triggers, not by provider state or the API.
export const migrationInvitationRun = pgTable('migration_invitation_run', {
  id: uuid('id').primaryKey(),
  batchId: uuid('batch_id').notNull().references(() => importBatch.id),
  applyRunId: uuid('apply_run_id').notNull().references(() => importApplyRun.id),
  acceptanceId: uuid('acceptance_id').notNull().references(() => importAttestation.id),
  smeSealId: uuid('sme_seal_id').notNull().references(() => importAttestation.id),
  manifestSha256: text('manifest_sha256').notNull(),
  importTargetId: uuid('import_target_id').notNull().references(() => importTarget.id),
  profileId: uuid('profile_id').notNull(),
  organizationId: uuid('organization_id').notNull(),
  loginEmail: text('login_email').notNull(),
  companyName: text('company_name').notNull(),
  locale: locale('locale').notNull().default('kk'),
  planSha256: text('plan_sha256').notNull(),
  requestedBy: uuid('requested_by').notNull().references(() => userAccounts.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  auditEntryId: uuid('audit_entry_id').notNull().references(() => auditEntries.id),
}, (t) => [
  foreignKey({
    columns: [t.profileId, t.organizationId],
    foreignColumns: [manufacturerProfile.id, manufacturerProfile.organizationId],
  }),
  unique('migration_invitation_run_batch_id_profile_id_key').on(t.batchId, t.profileId),
  check('migration_invitation_run_check', sql`${t.manifestSha256} ~ '^[0-9a-f]{64}$' and ${t.planSha256} ~ '^[0-9a-f]{64}$'`),
  check('migration_invitation_run_login_email_check', sql`${t.loginEmail} = lower(${t.loginEmail})`),
]);

export const migrationInvitationRecipient = pgTable('migration_invitation_recipient', {
  id: uuid('id').primaryKey(),
  runId: uuid('run_id').notNull().references(() => migrationInvitationRun.id),
  email: text('email').notNull(),
  kind: text('kind', { enum: ['password', 'notice'] }).notNull(),
}, (t) => [
  unique('migration_invitation_recipient_run_id_email_key').on(t.runId, t.email),
  check('migration_invitation_recipient_kind_check', sql`${t.kind} in ('password','notice')`),
  check('migration_invitation_recipient_email_check', sql`${t.email} = lower(${t.email})`),
]);

export const migrationInvitationEvent = pgTable('migration_invitation_event', {
  id: uuid('id').primaryKey(),
  runId: uuid('run_id').notNull().references(() => migrationInvitationRun.id),
  kind: text('kind', { enum: ['provisioned', 'delivered'] }).notNull(),
  recipientId: uuid('recipient_id').references(() => migrationInvitationRecipient.id),
  accountId: uuid('account_id').notNull().references(() => userAccounts.id),
  auditEntryId: uuid('audit_entry_id').notNull().references(() => auditEntries.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check('migration_invitation_event_kind_check', sql`${t.kind} in ('provisioned','delivered')`),
  check('migration_invitation_event_check', sql`(${t.kind}='provisioned' and ${t.recipientId} is null) or (${t.kind}='delivered' and ${t.recipientId} is not null)`),
  uniqueIndex('migration_invitation_provision_once').on(t.runId).where(sql`${t.kind}='provisioned'`),
  uniqueIndex('migration_invitation_delivery_once').on(t.recipientId).where(sql`${t.kind}='delivered'`),
]);
