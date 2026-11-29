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
    body: text('body').notNull().default(''),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    foreignKey({
      name: 'private_work_entry_owner_fk',
      columns: [t.relationId, t.operatorOrganizationId],
      foreignColumns: [operatorCompanyRelations.id, operatorCompanyRelations.operatorOrganizationId],
    }),
    foreignKey({
      name: 'private_work_entry_author_fk',
      columns: [t.authorUserId, t.operatorOrganizationId],
      foreignColumns: [userAccounts.id, userAccounts.organizationId],
    }),
    uniqueIndex('private_work_entry_scope_uq').on(t.id, t.relationId, t.authorUserId),
    index('private_work_history_idx')
      .on(t.relationId, t.kind, t.eventDate, t.createdAt, t.id)
      .where(sql`${t.deletedAt} is null`),
    check(
      'private_work_entry_kind_ck',
      sql`${t.kind} in ('cooperation','visit','note') and (${t.kind}='cooperation')=(${t.cooperationValue} is not null)`,
    ),
    check(
      'private_work_entry_text_ck',
      sql`case when ${t.kind}='note' then length(trim(${t.body}))>0 and length(${t.body})<=2000 else length(${t.body})<=1000 end`,
    ),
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
  },
  (t) => [
    foreignKey({
      name: 'private_work_file_relation_fk',
      columns: [t.relationId, t.operatorOrganizationId],
      foreignColumns: [operatorCompanyRelations.id, operatorCompanyRelations.operatorOrganizationId],
    }),
    foreignKey({
      name: 'private_work_file_uploader_fk',
      columns: [t.uploader, t.operatorOrganizationId],
      foreignColumns: [userAccounts.id, userAccounts.organizationId],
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
