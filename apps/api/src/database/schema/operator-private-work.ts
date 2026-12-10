import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { id, createdAt } from './_shared.js';
import { organizations, userAccounts } from './access.js';
import { manufacturerProfile } from './profile.js';

// OP-03: the newest live event is the personal status; only canonical SME approval contributes to public N.
export const operatorCompanyRelations = pgTable(
  'operator_company_relations',
  {
    id: id(),
    operatorOrganizationId: uuid('operator_organization_id')
      .notNull()
      .references(() => organizations.id),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => manufacturerProfile.id),
  },
  (t) => [
    uniqueIndex('private_work_company_owner_uq').on(t.operatorOrganizationId, t.profileId),
    uniqueIndex('private_work_relation_scope_uq').on(t.id, t.operatorOrganizationId),
  ],
);
export const operatorRelationEntries = pgTable(
  'operator_relation_entries',
  {
    id: id(),
    relationId: uuid('relation_id').notNull(),
    operatorOrganizationId: uuid('operator_organization_id').notNull(),
    kind: text('kind').notNull(),
    authorUserId: uuid('author_user_id').notNull(),
    eventDate: date('event_date').notNull(),
    cooperationValue: boolean('cooperation_value'),
    engagementStage: text('engagement_stage'),
    body: text('body').notNull().default(''),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    version: integer('version').notNull().default(1),
    /** «Перенесено из»: the earlier record this entry was moved from (owner's decision 30.11.2026, migration 0107). */
    migratedFrom: text('migrated_from'),
    migratedFromId: uuid('migrated_from_id'),
  },
  (t) => [
    foreignKey({
      name: 'private_work_entry_owner_fk',
      columns: [t.relationId, t.operatorOrganizationId],
      foreignColumns: [operatorCompanyRelations.id, operatorCompanyRelations.operatorOrganizationId],
    }),
    // Migration 0107: the account only; the author's organisation is checked when the entry is written
    // (trigger operator_work_entry_author_scope), so a later organisation change keeps the history, as on the earlier pages.
    foreignKey({
      name: 'private_work_entry_author_fk',
      columns: [t.authorUserId],
      foreignColumns: [userAccounts.id],
    }),
    uniqueIndex('private_work_entry_scope_uq').on(t.id, t.relationId, t.authorUserId),
    index('private_work_history_idx')
      .on(t.relationId, t.kind, t.eventDate, t.createdAt, t.id)
      .where(sql`${t.deletedAt} is null`),
    check('operator_engagement_stage_ck', sql`${t.engagementStage} is null or (${t.kind}='cooperation' and ${t.engagementStage} in ('none','avl','trial_orders','contract') and ${t.cooperationValue}=(${t.engagementStage}<>'none'))`),
    check(
      'private_work_entry_kind_ck',
      sql`${t.kind} in ('cooperation','visit','note') and (${t.kind}='cooperation')=(${t.cooperationValue} is not null)`,
    ),
    check(
      'private_work_entry_text_ck',
      sql`case when ${t.kind}='note' then length(trim(${t.body}))>0 and length(${t.body})<=case when ${t.migratedFrom} is null then 2000 else 10000 end else length(${t.body})<=1000 end`,
    ),
    check(
      'private_work_entry_origin_ck',
      sql`(${t.migratedFrom} is null)=(${t.migratedFromId} is null) and (${t.migratedFrom} is null or (${t.migratedFrom}='operator_note' and ${t.kind}='note') or (${t.migratedFrom}='operator_visit_mark' and ${t.kind}='visit') or (${t.migratedFrom}='works_with_mark_change' and ${t.kind}='cooperation'))`,
    ),
    uniqueIndex('private_work_entry_origin_uq')
      .on(t.migratedFrom, t.migratedFromId)
      .where(sql`${t.migratedFrom} is not null`),
    check('private_work_version_ck', sql`${t.version}>0`),
  ],
);
export const operatorRelationFiles = pgTable(
  'operator_relation_files',
  {
    id: id(),
    relationId: uuid('relation_id').notNull(),
    operatorOrganizationId: uuid('operator_organization_id').notNull(),
    uploader: uuid('uploader').notNull(),
    entryId: uuid('entry_id'),
    name: text('name').notNull(),
    mediaType: text('media_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    digest: text('digest').notNull(),
    createdAt: createdAt(),
    removedAt: timestamp('removed_at', { withTimezone: true }),
    /** A moved earlier visit file keeps its private object; null — the section's own key `operator-work/<id>`. */
    storageKey: text('storage_key'),
  },
  (t) => [
    foreignKey({
      name: 'private_work_file_relation_fk',
      columns: [t.relationId, t.operatorOrganizationId],
      foreignColumns: [operatorCompanyRelations.id, operatorCompanyRelations.operatorOrganizationId],
    }),
    // Migration 0107: as for the entry author (trigger operator_work_file_uploader_scope).
    foreignKey({
      name: 'private_work_file_uploader_fk',
      columns: [t.uploader],
      foreignColumns: [userAccounts.id],
    }),
    foreignKey({
      name: 'private_work_file_entry_fk',
      columns: [t.entryId, t.relationId, t.uploader],
      foreignColumns: [
        operatorRelationEntries.id,
        operatorRelationEntries.relationId,
        operatorRelationEntries.authorUserId,
      ],
    }),
    index('private_work_file_entry_idx').on(t.entryId),
    uniqueIndex('private_work_file_origin_uq')
      .on(t.entryId, t.storageKey)
      .where(sql`${t.storageKey} is not null`),
    check(
      'private_work_file_storage_key_ck',
      sql`${t.storageKey} is null or (${t.entryId} is not null and length(${t.storageKey}) between 1 and 512)`,
    ),
    check(
      'private_work_file_integrity_ck',
      sql`${t.sizeBytes} between 1 and 26214400 and ${t.digest} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);
export const operatorRelationOperations = pgTable(
  'operator_relation_operations',
  {
    id: id(),
    actor: uuid('actor')
      .notNull()
      .references(() => userAccounts.id),
    operationKey: uuid('operation_key').notNull(),
    fingerprint: text('fingerprint').notNull(),
    receipt: jsonb('receipt').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('private_work_actor_key_uq').on(t.actor, t.operationKey),
    check('private_work_operation_digest_ck', sql`${t.fingerprint} ~ '^[a-f0-9]{64}$'`),
  ],
);
