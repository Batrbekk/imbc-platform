import { sql } from 'drizzle-orm';
import type { PgBoss } from 'pg-boss';
import type { Database } from '../../database/database.module.js';
import type { QueueDb } from '../../database/transaction.js';
import { enqueueNotification, notifyJobSchema } from '../../notifications/enqueue.js';
import type { AuthUser } from '../auth/auth.types.js';

export async function queueThreadNotice(
  tx: Database,
  queue: QueueDb,
  boss: PgBoss,
  actor: AuthUser,
  event: { messageId: string },
) {
  const { rows } = await tx.execute<{ job: unknown }>(
    sql`select portal_inquiry_notice_job(${actor.id},${actor.organizationId},${event.messageId}) job`,
  );
  if (rows[0]?.job) await enqueueNotification(boss, notifyJobSchema.parse(rows[0].job), queue);
}
