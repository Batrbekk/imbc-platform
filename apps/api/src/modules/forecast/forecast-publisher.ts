import { sql } from 'drizzle-orm';
import type { Database } from '../../database/database.module.js';
import { policyForTransaction } from '../../common/policy.js';
import type { AuthUser } from '../auth/auth.types.js';

/** SME-06: the installed migration chooses the one writer. A missing/denied policy never falls back to another role. */
export async function canPublishForecast(tx: Database, actor: AuthUser): Promise<boolean> {
  if (actor.organizationType !== 'imbc') return false;
  const mode = await tx.execute<{ current: boolean }>(sql`
    select to_regprocedure('public.forecast_assert_sme_publisher(uuid,uuid)') is not null as current`);
  const current = mode.rows[0]?.current;
  if (typeof current !== 'boolean' || actor.role !== (current ? 'expert' : 'administrator')) return false;
  return (await policyForTransaction(tx)).can(actor.role, current ? 'forecast.publish' : 'forecast.manage', 'f_forecast') === 'all';
}
