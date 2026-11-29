import { sql } from 'drizzle-orm';
import type { Database } from '../../database/database.module.js';
import type { AuthUser } from '../auth/auth.types.js';
import type { SmeTaskKind } from '@imbc/contracts';
import { eventRef, forbidden } from './sme-task-store.js';
/** Called with the same canonical record locked by the specialized SME mutation and queue transfer. */
export async function checkAssignedWork(
  tx: Database,
  a: AuthUser,
  kind: Extract<SmeTaskKind, 'agar_assessment' | 'due_diligence'>,
  id: string,
) {
  // Existing native operations and pre-0079 migration checks retain their original contract.
  const exists = (await tx.execute(sql`select to_regclass('public.sme_task_event') is not null as installed`)).rows[0]
    ?.installed;
  if (!exists) return;
  const latest = (
    await tx.execute(
      sql`select owner_id from sme_task_event where ${eventRef(kind)}=${id}::uuid order by revision desc limit 1`,
    )
  ).rows[0];
  if (latest && latest.owner_id !== a.id) throw forbidden();
}
