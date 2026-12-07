import { isValidBin, type DiligenceRead } from '@imbc/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import type { PgBoss } from 'pg-boss';
import { z } from 'zod';
import { actorTransaction, isUuid, notFound } from '../../common/actor-transaction.js';
import { AuditService } from '../../common/audit.service.js';
import { lockAdataBudget } from '../adata/allowance.js';
import { policyForTransaction } from '../../common/policy.js';
import { ProblemException } from '../../common/problem.js';
import type { QueueDb } from '../../database/transaction.js';
import { PG_POOL, type Database } from '../../database/database.module.js';
import { QUEUE } from '../../infra/infra.module.js';
import { QUEUES } from '../../jobs/queues.js';
import type { AuthUser } from '../auth/auth.types.js';
import { lockDiligenceScope, readDiligence } from './diligence.service.js';
const rerunBody = z.strictObject({});
const scopeConflict = () =>
  new ProblemException(409, 'adata_scope_conflict', 'Сверьте БИН профиля и последнюю попытку Adata перед повтором');

/** Explicit SME intent schedules the same Adata read used by Main prefill; no provider request on GET. */
@Injectable()
export class DiligenceRunService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    private readonly audit: AuditService,
    @Inject(QUEUE) private readonly queue: PgBoss,
  ) {}
  async request(actor: AuthUser, profileId: string, body: unknown, ip: string | null): Promise<DiligenceRead> {
    rerunBody.parse(body);
    if (!isUuid(profileId)) throw notFound();
    return actorTransaction(
      this.pool,
      this.audit,
      actor,
      { action: 'external_checks.run', route: 'v1/profiles/:profileId/due-diligence/runs', ip },
      async (tx, queueDb) => {
        await enqueueKnownDiligence(tx, queueDb, this.queue, this.audit, actor, profileId, ip);
        return readDiligence(tx, await lockDiligenceScope(tx, actor, profileId, false));
      },
    );
  }
}

/** The standard producer check and explicit SME journal share one provider attempt, quota and canonical publication path. */
export async function enqueueKnownDiligence(
  tx: Database,
  queueDb: QueueDb,
  queue: PgBoss,
  audit: AuditService,
  actor: AuthUser,
  profileId: string,
  ip: string | null,
  newRun = false,
): Promise<string | null> {
  const busy = () => {
    if (newRun) throw new ProblemException(409, 'diligence_conflict', 'По этому БИН уже выполняется проверка.');
    return null;
  };
  const scope = await lockDiligenceScope(tx, actor, profileId, false);
  if (
    actor.role !== 'expert' ||
    (await policyForTransaction(tx)).can(actor.role, 'external_checks.run', 'c_imbc') !== 'all'
  )
    throw new ProblemException(403, 'forbidden', 'Нет прав на повторную внешнюю проверку');
  const target = (
    await tx.execute<{ bin: string | null }>(
      sql`select bin from organizations where id=${scope.organizationId} for share`,
    )
  ).rows[0];
  if (!target?.bin) throw new ProblemException(409, 'bin_missing', 'Для проверки нужен БИН профиля');
  if (!/^\d{12}$/u.test(target.bin) || !isValidBin(target.bin)) throw scopeConflict();
  // An accepted journal intent owns its attempt until the matching report is recorded.
  const installed = (await tx.execute(sql`select to_regclass('public.sme_diligence_run') is not null ok`)).rows[0]?.ok;
  if (
    installed &&
    (await tx.execute(sql`select 1 from sme_diligence_run where bin=${target.bin} and state in ('queued','running')`))
      .rows.length
  )
    return busy();
  await tx.execute(sql`insert into external_check(profile_id,organization_id,connector) values (${profileId},${scope.organizationId},'adata')
          on conflict(profile_id,connector) do nothing`);
  const check = (
    await tx.execute<{
      id: string;
      latestAttemptId: string | null;
      isMock: boolean;
    }>(sql`select id,latest_attempt_id as "latestAttemptId",is_mock as "isMock"
          from external_check where profile_id=${profileId} and organization_id=${scope.organizationId} and connector='adata' for no key update`)
  ).rows[0];
  if (!check || check.isMock) throw scopeConflict();
  const previous = check.latestAttemptId
    ? (
        await tx.execute<{
          id: string;
          bin: string;
          isTestData: boolean;
          state: string;
          requestSentAt: string | null;
        }>(sql`
          select id,bin,state,is_test_data as "isTestData",request_sent_at::text as "requestSentAt" from external_check_attempt
          where id=${check.latestAttemptId} and external_check_id=${check.id} for update`)
      ).rows[0]
    : undefined;
  if ((check.latestAttemptId && !previous) || (previous && previous.bin !== target.bin)) throw scopeConflict();
  const reusable =
    !newRun &&
    previous &&
    ['not_configured', 'quota_exhausted'].includes(previous.state) &&
    previous.requestSentAt === null;
  if (previous?.isTestData && (reusable || ['queued', 'polling'].includes(previous.state))) throw scopeConflict();
  if (previous && ['queued', 'polling'].includes(previous.state)) return busy();
  // Older writers could leave an earlier attempt active even though the pointer
  // moved. Do not spend a second allowance while any scoped attempt is live.
  if (
    (
      await tx.execute(sql`select 1 from external_check_attempt
              where external_check_id=${check.id} and state in ('queued','polling') limit 1`)
    ).rows.length > 0
  )
    return busy();
  // The terminal attempt and its receipt/outbox commit together. After waiting on
  // the attempt lock, a fresh statement must see a real result that the refresh
  // worker has not yet applied. Never supersede it with a new provider request.
  if (
    previous?.state === 'received' &&
    (
      await tx.execute(sql`select 1 from diligence_refresh_outbox o
              join diligence_source_snapshot s on s.id=o.requested_snapshot_id
                and s.profile_id=o.profile_id and s.organization_id=o.organization_id
              where o.profile_id=${scope.profileId} and o.organization_id=${scope.organizationId}
                and o.state='pending' and o.applied_snapshot_id is distinct from o.requested_snapshot_id
                and s.attempt_id=${previous.id} and s.terminal_state='received' and s.normalized_state='received'`)
    ).rows.length > 0
  )
    return busy();
  await lockAdataBudget(tx);
  let attemptId: string,
    requeued = false;
  if (reusable) {
    attemptId = previous.id;
    requeued = true;
    await tx.execute(sql`update external_check_attempt set state='queued',requested_at=clock_timestamp(),completed_at=null,
            failure=null,value=null,poll_token=null where id=${attemptId} and external_check_id=${check.id}`);
  } else {
    attemptId = (
      await tx.execute<{ id: string }>(sql`insert into external_check_attempt(external_check_id,trigger,state,bin)
            values (${check.id},'sme_rerun','queued',${target.bin}) returning id`)
    ).rows[0]!.id;
    await tx.execute(sql`update external_check set latest_attempt_id=${attemptId} where id=${check.id}`);
  }
  await queue.send(QUEUES.adataPrefill, { attemptId }, { db: queueDb, singletonKey: attemptId });
  await audit.record(
    {
      userId: actor.id,
      organizationId: scope.organizationId,
      action: 'due_diligence.run_requested',
      objectType: 'external_check_attempt',
      objectId: attemptId,
      diff: { profileId, trigger: 'sme_rerun', requeued },
      ip,
    },
    tx,
  );
  return attemptId;
}
