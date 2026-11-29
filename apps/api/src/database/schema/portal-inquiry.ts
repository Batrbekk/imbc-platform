import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  customType,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { id } from './_shared.js';
import { organizations, userAccounts } from './access.js';
import { manufacturerProfile } from './profile.js';
import { imbcRequest, operatorRequest } from './operator-requests.js';

const instant = (name: string) => timestamp(name, { withTimezone: true, precision: 6 });
const xid8 = customType<{ data: string }>({ dataType: () => 'xid8' });
const snapshot = customType<{ data: string }>({ dataType: () => 'pg_snapshot' });

export const portalInquiry = pgTable(
  'portal_inquiry',
  {
    id: id(),
    number: bigint('number', { mode: 'number' }).generatedAlwaysAsIdentity().notNull(),
    origin: text('origin').notNull(),
    recipient: text('recipient').notNull(),
    creator: uuid('creator')
      .notNull()
      .references(() => userAccounts.id),
    operatorOrg: uuid('operator_org').references(() => organizations.id),
    manufacturerOrg: uuid('manufacturer_org').references(() => organizations.id),
    profileId: uuid('profile_id'),
    sectionKind: text('section_kind'),
    subject: text('subject').notNull(),
    anonymous: boolean('anonymous').notNull(),
    oldImbc: uuid('old_imbc').references(() => imbcRequest.id),
    oldManufacturer: uuid('old_manufacturer').references(() => operatorRequest.id),
    replied: boolean('replied').notNull().default(false),
    version: integer('version').notNull().default(1),
    lastActor: uuid('last_actor')
      .references(() => userAccounts.id),
    changedXid: xid8('changed_xid')
      .notNull()
      .default(sql`pg_current_xact_id()`),
    createdAt: instant('created_at').notNull().defaultNow(),
    updatedAt: instant('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('portal_inquiry_number_uq').on(t.number),
    uniqueIndex('portal_inquiry_old_imbc_uq').on(t.oldImbc),
    uniqueIndex('portal_inquiry_old_manufacturer_uq').on(t.oldManufacturer),
    index('portal_inquiry_op_date').on(t.operatorOrg, t.updatedAt, t.id),
    index('portal_inquiry_mfr_date').on(t.manufacturerOrg, t.updatedAt, t.id),
    index('portal_inquiry_all_date').on(t.updatedAt, t.id),
    foreignKey({
      columns: [t.profileId, t.manufacturerOrg],
      foreignColumns: [manufacturerProfile.id, manufacturerProfile.organizationId],
    }),
    check(
      'portal_inquiry_shape_ck',
      sql`origin IN ('operator','manufacturer','expert') AND recipient IN ('operator','manufacturer','expert') AND origin<>recipient AND (operator_org IS NOT NULL)=('operator' IN (origin,recipient)) AND (profile_id IS NULL OR manufacturer_org IS NOT NULL) AND ('manufacturer' NOT IN (origin,recipient) OR manufacturer_org IS NOT NULL) AND (NOT anonymous OR (origin='operator' AND recipient='manufacturer')) AND num_nonnulls(old_imbc,old_manufacturer)<=1 AND version>0 AND (last_actor IS NOT NULL OR (old_imbc IS NOT NULL OR old_manufacturer IS NOT NULL)) AND length(btrim(subject)) BETWEEN 1 AND 256`,
    ),
  ],
);
export const portalInquiryMessage = pgTable(
  'portal_inquiry_message',
  {
    id: id(),
    inquiryId: uuid('inquiry_id')
      .notNull()
      .references(() => portalInquiry.id),
    ordinal: integer('ordinal').notNull(),
    sender: uuid('sender')
      .references(() => userAccounts.id),
    senderRole: text('sender_role').notNull(),
    body: text('body').notNull(),
    sentAt: instant('sent_at').notNull().defaultNow(),
    legacyReply: boolean('legacy_reply').notNull().default(false),
  },
  (t) => [
    uniqueIndex('portal_inquiry_message_order').on(t.inquiryId, t.ordinal),
    uniqueIndex('portal_inquiry_one_legacy_reply')
      .on(t.inquiryId)
      .where(sql`legacy_reply`),
    uniqueIndex('portal_inquiry_message_parent').on(t.inquiryId, t.id),
    check(
      'portal_inquiry_message_ck',
      sql`ordinal>0 AND sender_role IN ('operator','manufacturer','expert') AND (sender IS NOT NULL OR (legacy_reply AND ordinal>1)) AND length(trim(body)) BETWEEN 1 AND 20000`,
    ),
  ],
);
export const portalInquiryRead = pgTable(
  'portal_inquiry_read',
  {
    inquiryId: uuid('inquiry_id')
      .notNull()
      .references(() => portalInquiry.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => userAccounts.id),
    version: integer('version').notNull(),
    isRead: boolean('is_read').notNull(),
  },
  (t) => [primaryKey({ columns: [t.inquiryId, t.userId] })],
);
export const portalInquiryAttachment = pgTable(
  'portal_inquiry_attachment',
  {
    id: id(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => userAccounts.id),
    ownerOrg: uuid('owner_org')
      .notNull()
      .references(() => organizations.id),
    name: text('name').notNull(),
    mime: text('mime').notNull(),
    size: integer('size').notNull(),
    storageKey: text('storage_key').notNull(),
    sha256: text('sha256').notNull(),
    messageId: uuid('message_id').references(() => portalInquiryMessage.id),
    createdAt: instant('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('portal_inquiry_attachment_key').on(t.storageKey),
    index('portal_inquiry_attachment_message').on(t.messageId),
    check(
      'portal_inquiry_attachment_ck',
      sql`size BETWEEN 1 AND 26214400 AND sha256 ~ '^[0-9a-f]{64}$' AND length(name) BETWEEN 1 AND 255 AND length(mime) BETWEEN 1 AND 160`,
    ),
  ],
);
export const portalInquiryCommand = pgTable(
  'portal_inquiry_command',
  {
    actor: uuid('actor')
      .notNull()
      .references(() => userAccounts.id),
    key: uuid('key').notNull(),
    input: jsonb('input').notNull(),
    threadId: uuid('thread_id')
      .notNull()
      .references(() => portalInquiry.id),
    messageId: uuid('message_id')
      .notNull()
      .references(() => portalInquiryMessage.id),
  },
  (t) => [primaryKey({ columns: [t.actor, t.key] })],
);
export const portalInquiryListSnapshot = pgTable(
  'portal_inquiry_list_snapshot',
  {
    actor: uuid('actor')
      .notNull()
      .references(() => userAccounts.id),
    asOf: instant('as_of').notNull(),
    snapshot: snapshot('snapshot').notNull(),
  },
  (t) => [primaryKey({ columns: [t.actor, t.asOf] }), index('portal_inquiry_snapshot_expiry').on(t.asOf)],
);
