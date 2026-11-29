import { sql } from 'drizzle-orm';
import { pgTable, uuid, text, jsonb, check } from 'drizzle-orm/pg-core';
import { portalInquiryMessage } from './portal-inquiry.js';

/** NOT-07/08/13/14: immutable recipient snapshot for the first business event. */
export const portalInquiryNotice = pgTable(
  'portal_inquiry_notice',
  {
    messageId: uuid('message_id')
      .primaryKey()
      .references(() => portalInquiryMessage.id),
    rule: text('rule').notNull(),
    contacts: jsonb('contacts').notNull(),
  },
  (t) => [
    check(
      'portal_inquiry_notice_rule_ck',
      sql`rule IN ('NOT-07','NOT-08','NOT-13','NOT-14') AND jsonb_typeof(contacts)='array'`,
    ),
  ],
);
