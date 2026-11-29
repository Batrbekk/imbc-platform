import { z } from 'zod';
import { smeAgarFieldSchema, type SmeAgarField } from '@imbc/contracts';
import { sql } from 'drizzle-orm';
import { parseResponse } from '../../common/response.js';
import type { Database } from '../../database/database.module.js';
import type { AuthUser } from '../auth/auth.types.js';
import { agarNotFound, type AgarScope } from './agar-cdp-scope.js';
import { refreshAgarFileCapabilities, sealedAgarView } from './agar-cdp-receipt.js';
import type { AgarNativeRow } from './agar-cdp-store.js';
import { policyForTransaction } from '../../common/policy.js';
import { forbidden } from '../sme-tasks/sme-task-store.js';
import { assessmentFinished } from '../sme-tasks/sme-task-store.js';
const dataSchema = smeAgarFieldSchema.extend({
  decision: smeAgarFieldSchema.shape.decision
    .unwrap()
    .omit({ report: true })
    .extend({ operationId: z.uuid() })
    .nullable(),
});
export const mapAssessmentStatus = {
  under_assessment: null,
  recommendations_issued: 'recommendation_issued',
  in_implementation: 'recommendations_in_progress',
  ceased: 'paused',
} as const;
export async function readAgarField(tx: Database, scope: AgarScope, a: AuthUser, id: string): Promise<SmeAgarField> {
  if (a.role !== 'expert') throw agarNotFound();
  const policy = await policyForTransaction(tx);
  if (
    policy.can(a.role, 'forecast.read', 'f_forecast') !== 'all' ||
    policy.can(a.role, 'imbc_records.edit', 'c_imbc') !== 'all'
  )
    throw forbidden();
  const raw = (
    await tx.execute(
      sql`select public.sme_agar_field(${a.id}::uuid,${a.organizationId}::uuid,${scope.profileId}::uuid,${id}::uuid) as field`,
    )
  ).rows[0]?.field;
  if (!raw) throw agarNotFound();
  const data = parseResponse(dataSchema, raw, 'позиция оценки AGAR');
  if (!data.decision) return { ...data, decision: null };
  const { operationId, ...decision } = data.decision;
  const op = (
    await tx.execute<{
      receipt: unknown;
      afterRecord: AgarNativeRow;
    }>(sql`select op.response_receipt as receipt, op.after_record as "afterRecord" from agar_cdp_operation op join audit_entries au on au.id=op.audit_entry_id
  where op.id=${operationId}::uuid and op.profile_id=${scope.profileId}::uuid and op.organization_id=${scope.organizationId}::uuid and op.record_id=${id}::uuid
  and op.action='agar_cdp.updated' and op.after_record_hash=agar_cdp_row_hash(op.after_record) and op.response_hash=agar_cdp_row_hash(op.response_receipt)
  and au.action=op.action and au.user_id=op.actor_id and au.outcome='ok' and au.diff->>'operationId'=op.id::text and au.diff->'afterView'=op.response_receipt`)
  ).rows[0];
  if (!op) throw Error('Unsealed AGAR decision');
  const [view] = await refreshAgarFileCapabilities(tx, scope, [sealedAgarView(scope, op.receipt, op.afterRecord)], a);
  return smeAgarFieldSchema.parse({ ...data, decision: { ...decision, report: view!.report } });
}
export async function needsAssessment(tx: Database, a: AuthUser, id: string) {
  const installed = (await tx.execute(sql`select to_regclass('public.sme_agar_decision') is not null as installed`))
    .rows[0]?.installed;
  if (!installed) return false;
  return (
    (
      await tx.execute(
        sql`select 1 from sme_task_agar_sources(${a.id}::uuid,${a.organizationId}::uuid) e where e.record_id=${id}::uuid and not exists(select 1 from agar_cdp_operation op where op.record_id=e.record_id and ${assessmentFinished('op', sql`e.requested_at`)})`,
      )
    ).rows.length === 1
  );
}
