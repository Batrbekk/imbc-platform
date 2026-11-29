import { sql } from 'drizzle-orm';
import { pgTable, uuid, text, jsonb, timestamp, integer, index, check, primaryKey } from 'drizzle-orm/pg-core';
import { id } from './_shared.js';
import { role } from './enums.js';
import { userAccounts } from './access.js';
export const helpArticles = pgTable(
  'help_articles',
  {
    id: id(),
    category: text('category').notNull(),
    title: jsonb('title_i18n').notNull(),
    content: jsonb('content_i18n').notNull(),
    state: text('state').notNull().default('draft'),
    version: integer('version').notNull().default(1),
    updatedBy: uuid('updated_by_user_id').references(() => userAccounts.id),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    source: text('source').notNull().default('editorial'),
    sortOrder: integer('sort_order').notNull().default(10000),
  },
  (t) => [
    check(
      'help_article_shape',
      sql`version>0 and category in ('catalogue','profile','analytics','inquiries','access','tasks','development','documents') and state in ('draft','published','hidden') and source in ('reference','editorial') and (source='reference' or updated_by_user_id is not null) and jsonb_typeof(title_i18n)='object' and jsonb_typeof(content_i18n)='object' and (state<>'published' or (portal_news_valid_copy(title_i18n,240) and portal_news_valid_copy(content_i18n,12000)))`,
    ),
    index('help_visible_order')
      .on(t.sortOrder, t.id)
      .where(sql`state='published' and deleted_at is null`),
  ],
);
export const helpArticleRoles = pgTable(
  'help_article_roles',
  {
    articleId: uuid('article_id')
      .notNull()
      .references(() => helpArticles.id),
    audience: role('role').notNull(),
  },
  (t) => [primaryKey({ columns: [t.articleId, t.audience] }), index('help_roles_reader').on(t.audience, t.articleId)],
);
export const helpContact = pgTable(
  'portal_help_contact',
  {
    id: integer('id').primaryKey(),
    email: text('support_email'),
    version: integer('version').notNull(),
    updatedBy: uuid('updated_by_user_id')
      .notNull()
      .references(() => userAccounts.id),
  },
  () => [check('help_contact_singleton', sql`id=1 and version>0`)],
);
