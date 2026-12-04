import { sql } from 'drizzle-orm';
import type { Database } from '../../database/database.module.js';
import { policyForTransaction } from '../../common/policy.js';
import type { AuthUser } from '../auth/auth.types.js';

/** SME-06: the installed migration chooses the one writer. A missing/denied policy never falls back to another role.
 * STR/KTRE keep this single writer: by the roles matrix technical documents are published by the SME only. */
export async function canPublishForecast(tx: Database, actor: AuthUser): Promise<boolean> {
  if (actor.organizationType !== 'imbc') return false;
  const mode = await tx.execute<{ current: boolean }>(sql`
    select to_regprocedure('public.forecast_assert_sme_publisher(uuid,uuid)') is not null as current`);
  const current = mode.rows[0]?.current;
  if (typeof current !== 'boolean' || actor.role !== (current ? 'expert' : 'administrator')) return false;
  return (await policyForTransaction(tx)).can(actor.role, current ? 'forecast.publish' : 'forecast.manage', 'f_forecast') === 'all';
}

/** P1-10 (решение владельца 05.12.2026), ADM-12…15: with 0124 the Demand Forecast is imported, published and restored
 * by the IMBC administrator (`forecast.manage`) and, as before, by the SME (`forecast.publish`). Before 0124 the
 * single writer of the installed migration applies. No new policy action is introduced (NFR-06). */
export async function canWriteForecast(tx: Database, actor: AuthUser): Promise<boolean> {
  if (actor.organizationType !== 'imbc') return false;
  const mode = await tx.execute<{ shared: boolean }>(sql`
    select to_regprocedure('public.forecast_assert_edition_writer(uuid,uuid)') is not null as shared`);
  const shared = mode.rows[0]?.shared;
  if (typeof shared !== 'boolean') return false;
  if (!shared) return canPublishForecast(tx, actor);
  const action = forecastWriterAction(actor.role);
  return action !== null && (await policyForTransaction(tx)).can(actor.role, action, 'f_forecast') === 'all';
}

/** The policy action that authorises a forecast write for the role; also the action recorded on a denial. */
export function forecastWriterAction(role: AuthUser['role']): 'forecast.publish' | 'forecast.manage' | null {
  return role === 'expert' ? 'forecast.publish' : role === 'administrator' ? 'forecast.manage' : null;
}
