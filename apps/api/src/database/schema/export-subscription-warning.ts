import { sql } from 'drizzle-orm';
import { check, foreignKey, pgTable, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { id } from './_shared.js';
import { userAccounts } from './access.js';

/** One NOT-17 warning per exact inactivity cycle, even if the account changes its email address. */
export const exportSubscriptionPauseWarning = pgTable(
  'export_subscription_pause_warning',
  {
    id: id(),
    accountId: uuid('account_id').notNull(),
    cycleAnchor: timestamp('cycle_anchor', { withTimezone: true }).notNull(),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
    sentAt: timestamp('sent_at', { withTimezone: true }),
  },
  (table) => [
    foreignKey({ name: 'export_subscription_pause_warning_account_fk', columns: [table.accountId], foreignColumns: [userAccounts.id] }),
    unique('export_subscription_pause_warning_cycle_uq').on(table.accountId, table.cycleAnchor),
    check('export_subscription_pause_warning_sent_ck', sql`${table.sentAt} is null or ${table.nextAttemptAt} is null`),
  ],
);
