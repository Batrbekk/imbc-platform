import {sql} from 'drizzle-orm';
import {pgTable,uuid,text,timestamp,jsonb,uniqueIndex,index,foreignKey,check} from 'drizzle-orm/pg-core';
import {id} from './_shared.js';
import {organizations,userAccounts} from './access.js';
import {manufacturerProfile} from './profile.js';
import {auditEntries} from './platform.js';
/** Canonical singular DBML operator_note; legacy plural operator_notes is not migrated or reused. */
export const operatorNote=pgTable('operator_note',{id:id(),operatorOrganizationId:uuid('operator_organization_id').notNull().references(()=>organizations.id),
 profileId:uuid('profile_id').notNull(),manufacturerOrganizationId:uuid('manufacturer_organization_id').notNull(),authorId:uuid('author_id').notNull(),
 body:text('body').notNull(),createdAt:timestamp('created_at',{withTimezone:true}).notNull().defaultNow(),deletedAt:timestamp('deleted_at',{withTimezone:true})},t=>[
 uniqueIndex('operator_note_id_profile_owners_uq').on(t.id,t.profileId,t.manufacturerOrganizationId,t.operatorOrganizationId),
 index('operator_note_list_idx').on(t.profileId,t.operatorOrganizationId,t.createdAt,t.id),
 foreignKey({name:'operator_note_manufacturer_scope_fk',columns:[t.profileId,t.manufacturerOrganizationId],foreignColumns:[manufacturerProfile.id,manufacturerProfile.organizationId]}),
 foreignKey({name:'operator_note_author_fk',columns:[t.authorId],foreignColumns:[userAccounts.id]}),
 check('operator_note_body_ck',sql`operator_note_valid_body(${t.body})`),
 check('operator_note_clock_ck',sql`${t.deletedAt} is null or ${t.deletedAt}>${t.createdAt}`),
]);
export const operatorNoteOperation=pgTable('operator_note_operation',{id:uuid('id').primaryKey(),noteId:uuid('note_id').notNull(),profileId:uuid('profile_id').notNull(),
 manufacturerOrganizationId:uuid('manufacturer_organization_id').notNull(),operatorOrganizationId:uuid('operator_organization_id').notNull(),actorId:uuid('actor_id').notNull(),
 action:text('action').notNull(),idempotencyKey:uuid('idempotency_key').notNull(),requestFingerprint:text('request_fingerprint').notNull(),
 transactionId:text('transaction_id').notNull().default(sql`pg_current_xact_id()::text`),auditEntryId:uuid('audit_entry_id').notNull().references(()=>auditEntries.id),
 beforeRecord:jsonb('before_record'),afterRecord:jsonb('after_record').notNull(),responseReceipt:jsonb('response_receipt').notNull(),
 beforeHash:text('before_hash'),afterHash:text('after_hash').notNull(),responseHash:text('response_hash').notNull(),recordedAt:timestamp('recorded_at',{withTimezone:true}).notNull()},t=>[
 uniqueIndex('operator_note_operation_actor_key_uq').on(t.actorId,t.idempotencyKey),uniqueIndex('operator_note_operation_note_transaction_uq').on(t.noteId,t.transactionId),
 uniqueIndex('operator_note_operation_audit_uq').on(t.auditEntryId),index('operator_note_operation_history_idx').on(t.profileId,t.noteId,t.recordedAt,t.id),
 foreignKey({name:'operator_note_operation_scope_fk',columns:[t.noteId,t.profileId,t.manufacturerOrganizationId,t.operatorOrganizationId],
  foreignColumns:[operatorNote.id,operatorNote.profileId,operatorNote.manufacturerOrganizationId,operatorNote.operatorOrganizationId]}),
 foreignKey({name:'operator_note_operation_actor_fk',columns:[t.actorId],foreignColumns:[userAccounts.id]}),
 check('operator_note_operation_action_ck',sql`${t.action} in ('operator_note.created','operator_note.deleted')`),
 check('operator_note_operation_fingerprint_ck',sql`${t.requestFingerprint} ~ '^[0-9a-f]{64}$'`),
 check('operator_note_operation_before_ck',sql`(${t.action}='operator_note.created')=(${t.beforeRecord} is null) and (${t.beforeRecord} is null)=(${t.beforeHash} is null)`),
]);
