import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Database } from '../../database/database.module.js';
import type { AuthUser } from '../auth/auth.types.js';
import { agarClock, agarViews, normalizeAgarRow, type AgarNativeRow } from '../agar-cdp/agar-cdp-store.js';
import { sha, type ManufacturerPlan } from './import-plan.js';
/** The current SME imports a historical product fact; no historical request/decision actor is invented. */
export async function writeMigratedAgar(
  tx: Database,
  actor: AuthUser,
  scope: { profileId: string; organizationId: string; organizationName: string },
  identity: string,
  plan: NonNullable<ManufacturerPlan['products'][number]['agar']>,
  ip: string | null,
) {
  const at = await agarClock(tx, null),
    id = randomUUID(),
    after = await normalizeAgarRow(tx, {
      id,
      product_line_identity_id: identity,
      profile_id: scope.profileId,
      organization_id: scope.organizationId,
      kind: plan.kind,
      status: plan.status,
      execution_percent: plan.executionPercent,
      report_file_id: null,
      report_file_version_id: null,
      comment: plan.comment,
      requested_by_manufacturer: false,
      recorded_by: null,
      source: 'migration',
      created_at: at,
      updated_at: at,
    } as AgarNativeRow);
  const [view] = await agarViews(tx, { ...scope, canEdit: true }, [after]),
    operationId = randomUUID(),
    fingerprint = sha(after);
  const diff = {
    operationId,
    actor: { type: 'user', id: actor.id },
    before: null,
    after,
    beforeView: null,
    afterView: view,
    requestFingerprint: fingerprint,
  };
  const audit = (
    await tx.execute<{
      id: string;
    }>(sql`insert into audit_entries(at,user_id,organization_id,action,object_type,object_id,outcome,diff,ip)
  values(${at}::timestamptz,${actor.id},${scope.organizationId},'agar_cdp.migrated','agar_cdp_record',${id},'ok',${JSON.stringify(diff)}::jsonb,${ip}::inet)returning id`)
  ).rows[0]!.id;
  await tx.execute(sql`insert into agar_cdp_operation(id,record_id,profile_id,organization_id,actor_id,action,idempotency_key,request_fingerprint,audit_entry_id,
  before_record,after_record,response_receipt,before_record_hash,after_record_hash,response_hash,recorded_at)
  values(${operationId},${id},${scope.profileId},${scope.organizationId},${actor.id},'agar_cdp.migrated',${randomUUID()},${fingerprint},${audit},
   null,${JSON.stringify(after)}::jsonb,${JSON.stringify(view)}::jsonb,null,'derive','derive',${at}::timestamptz)`);
  await tx.execute(sql`select set_config('imbc.agar_cdp_operation_id',${operationId},true)`);
  await tx.execute(
    sql`insert into agar_cdp_record select * from jsonb_populate_record(null::agar_cdp_record,${JSON.stringify(after)}::jsonb)`,
  );
  return id;
}
