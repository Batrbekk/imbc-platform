import { sql } from 'drizzle-orm';
import { boolean, check, foreignKey, index, jsonb, pgTable, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { updateStatus } from './enums.js';
import { manufacturerProfile } from './profile.js';

/**
 * MIG-09/10, решение владельца 01.12.2026 (0115): отметка тестовой публикации профиля начального импорта на стенде.
 * revert узнаёт по ней свои профили и точную опубликованную редакцию; строки не удаляются, откат ставит revertedAt.
 */
export const testPublication = pgTable(
  'test_publication',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    profileId: uuid('profile_id').notNull(),
    organizationId: uuid('organization_id').notNull(),
    runId: uuid('run_id').notNull(),
    publishedAt: timestamp('published_at', { withTimezone: true }).notNull(),
    verifiedAt: timestamp('verified_at', { withTimezone: true }).notNull(),
    /** Section kind → section_revision id, published by this run. */
    revisions: jsonb('revisions').notNull(),
    updateStatusBefore: updateStatus('update_status_before'),
    newsCursorSeeded: boolean('news_cursor_seeded').notNull().default(false),
    revertedAt: timestamp('reverted_at', { withTimezone: true }),
    revertRunId: uuid('revert_run_id'),
  },
  (t) => [
    foreignKey({
      name: 'test_publication_profile_fk',
      columns: [t.profileId, t.organizationId],
      foreignColumns: [manufacturerProfile.id, manufacturerProfile.organizationId],
    }),
    uniqueIndex('test_publication_active_uq')
      .on(t.profileId)
      .where(sql`${t.revertedAt} is null`),
    index('test_publication_run_idx').on(t.runId),
    check('test_publication_revisions_ck', sql`jsonb_typeof(${t.revisions})='object'`),
    check('test_publication_revert_ck', sql`(${t.revertedAt} is null)=(${t.revertRunId} is null)`),
  ],
);
