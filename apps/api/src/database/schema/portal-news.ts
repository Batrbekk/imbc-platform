import { sql } from 'drizzle-orm';
import {
  pgTable, date,
  uuid,
  text,
  jsonb,
  integer,
  timestamp,
  uniqueIndex,
  index,
  check,
  primaryKey,
  boolean,
} from 'drizzle-orm/pg-core';
import { id } from './_shared.js';
import { manufacturerProfile } from './profile.js';
import { organizations, userAccounts } from './access.js';
import { role } from './enums.js';
const at = (name: string) => timestamp(name, { withTimezone: true, precision: 6 });
export const portalNewsItem = pgTable(
  'portal_news_item',
  {
    id: id(),
    source: text('source').notNull().default('manual'),
    trigger: text('trigger_type').notNull().default('manual'),
    eventKey: text('event_key'),
    category: text('category').notNull(),
    profileId: uuid('profile_id').references(() => manufacturerProfile.id),
    target: text('target_section'),
    title: jsonb('title_i18n').notNull(),
    body: jsonb('body_i18n').notNull(),
    state: text('state').notNull(),
    version: integer('version').notNull().default(1),
    publishedBy: uuid('published_by').references(() => userAccounts.id),
    publishedAt: at('published_at'),
    updatedAt: at('updated_at').notNull().defaultNow(),
    archivedAt: at('archived_at'),
  },
  (t) => [
    uniqueIndex('portal_news_event_key_uq').on(t.eventKey),
    index('portal_news_reader_page_idx')
      .on(t.publishedAt, t.id)
      .where(sql`state='published' and archived_at is null`),
    check(
      'portal_news_copy_ck',
      sql`portal_news_valid_copy(title_i18n,240) AND portal_news_valid_copy(body_i18n,10000)`,
    ),
    check(
      'portal_news_shape_ck',
      sql`category in ('audits','products','company') and trigger_type in ('manual','profile','products','site','agar','project','forecast','str')
 and ((source='manual' and trigger_type='manual' and event_key is null) or (source='auto' and trigger_type<>'manual' and event_key is not null))
 and (target_section is null or (profile_id is not null and target_section in ('about','products','docs'))) and state in ('published','hidden') and (state<>'published' or published_at is not null) and version>0`,
    ),
  ],
);
export const portalNewsCommand = pgTable(
  'portal_news_command',
  {
    actor: uuid('actor')
      .notNull()
      .references(() => userAccounts.id),
    key: uuid('key').notNull(),
    inputSha: text('input_sha').notNull(),
    itemId: uuid('item_id')
      .notNull()
      .references(() => portalNewsItem.id),
    receipt: jsonb('receipt').notNull(),
  },
  (t) => [primaryKey({ columns: [t.actor, t.key] })],
);

/** Watermark for the public projection. Rebuilding the identical graph or installing this release never fabricates news. */
export const portalNewsCatalogCursor = pgTable('portal_news_catalog_cursor', {
  profileId: uuid('profile_id')
    .primaryKey()
    .references(() => manufacturerProfile.id, { onDelete: 'cascade' }),
  productsRevision: uuid('products_revision'),
});

/** OP-07 news digest choice: no row means weekly in the cabinet, no email. */
export const portalNewsDigest = pgTable(
  'portal_news_digest',
  {
    userId: uuid('user_id').notNull().references(() => userAccounts.id),
    orgId: uuid('org_id').notNull().references(() => organizations.id),
    role: role('role').notNull(),
    enabled: boolean('enabled').notNull(),
    frequency: text('frequency').notNull(),
    emailSince: timestamp('email_since',{withTimezone:true}),
    emailThrough: date('email_through'),
    version: integer('version').notNull().default(1),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'portal_news_digest_pk', columns: [t.userId, t.orgId, t.role] }),
    check('portal_news_digest_ck', sql`${t.frequency} in ('immediate','weekly','monthly') and ${t.version}>0`),
  ],
);
