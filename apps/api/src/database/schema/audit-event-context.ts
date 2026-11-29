import { pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { auditEntries } from './platform.js';
import { role } from './enums.js';
/** AUD-01/02: immutable event-time identity; no retroactive attribution of old events. */
export const auditEventActorContext = pgTable('audit_event_actor_context', {
  eventId: uuid('event_id')
    .primaryKey()
    .references(() => auditEntries.id, { onDelete: 'cascade' }),
  actorRole: role('actor_role').notNull(),
  actorName: text('actor_name'),
  organizationName: text('organization_name').notNull(),
});
