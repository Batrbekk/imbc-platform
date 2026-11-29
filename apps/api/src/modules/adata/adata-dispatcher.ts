import { ADATA_ATTEMPT_AUDIT_OBJECT } from './attempt-status.js';
import { isValidBin } from '@imbc/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import type pg from 'pg';
import type { PgBoss } from 'pg-boss';
import { AuditService } from '../../common/audit.service.js';
import { ENV, type Env } from '../../config/env.js';
import { PG_POOL, type Database } from '../../database/database.module.js';
import { boundLockWaits } from '../../database/lock-waits.js';
import { withQueueTransaction, type QueueDb } from '../../database/transaction.js';
import { QUEUE } from '../../infra/infra.module.js';
import { PLATFORM_TZ, QUEUES, type AdataPrefillJob } from '../../jobs/queues.js';
import { allowancePeriodStart } from './allowance.js';

export const ADATA_DISPATCH_BATCH = 10;
type Trigger = 'import' | 'quarterly';
type Candidate = {
  profileId: string;
  organizationId: string;
  bin: string;
  trigger: Trigger;
  retryId: string | null;
};
type DispatchTime = { instant: string; period: string };

const pendingAnswered = (profileId: SQL | string, organizationId: SQL | string, attemptId: SQL | string) => sql`exists (
  select 1 from diligence_refresh_outbox o join diligence_source_snapshot s
    on s.id=o.requested_snapshot_id and s.profile_id=o.profile_id and s.organization_id=o.organization_id
  where o.profile_id=${profileId} and o.organization_id=${organizationId}
    and o.state='pending' and s.attempt_id=${attemptId} and s.normalized_state='received')`;

// Match contracts/src/bin.ts. Filter before LIMIT and keep the shared TS check after row locks.
const checksumValid = sql`case when o.bin ~ '^[0-9]{12}$' then (
  select (case when r1<>10 then r1 else r2 end)=right(o.bin,1)::int from (
    select mod(sum(substr(o.bin,n,1)::int*n),11) r1,
           mod(sum(substr(o.bin,n,1)::int*((n+1)%11+1)),11) r2
    from generate_series(1,11) digits(n)
  ) weights
) else false end`;

/** The last real check is independent of NOT-31 and of the external check's latest attempt pointer. */
async function eligible(tx: Database, at: DispatchTime, limit: number, profileId?: string): Promise<Candidate[]> {
  const { rows } = await tx.execute<Candidate>(sql`
    with evidence as (
      select p.id profile_id,p.organization_id,o.bin,c.id check_id,c.latest_attempt_id,
        (select max(s.completed_at)
         from diligence_source_snapshot s join external_check_attempt a on a.id=s.attempt_id
         where s.profile_id=p.id and s.organization_id=p.organization_id and a.external_check_id=c.id
           and a.bin=o.bin and a.completed_at=s.completed_at and s.terminal_state='received'
           and a.state='received' and a.request_sent_at is not null and a.request_sent_at<=s.completed_at
           and s.normalized_state='received' and not s.is_test_data and not a.is_test_data
           -- A legacy snapshot stays immutable when replay finds no usable answers.
           and not exists (
             select 1 from audit_entries e where e.object_type='diligence_source_snapshot' and e.object_id=s.id::text
               and e.organization_id=s.organization_id and e.action='due_diligence.source_replayed'
               and e.outcome='ok' and e.diff @> '{"operationId":null,"automaticResult":null}'::jsonb)) last_verified,
        (select r.applied_at from import_target t join import_apply_run r on r.batch_id=t.batch_id
         where r.source_kind='manufacturer' and t.target_kind='manufacturer_profile'
           and t.target_id=p.id and t.organization_id=p.organization_id and t.scope_key=o.bin
           and p.source='migration' and p.migrated
           and p.migration_flags->>'sourceBatchId'=r.batch_id::text
         limit 1) imported_at
      from manufacturer_profile p
      join organizations o on o.id=p.organization_id and o.type='manufacturer'
      left join external_check c on c.profile_id=p.id and c.connector='adata'
      where p.bin_check_digit_valid and ${checksumValid}
        and (c.id is null or (c.organization_id=p.organization_id and not c.is_mock))
        ${profileId ? sql`and p.id=${profileId}::uuid` : sql``}
    ), due as (
      select e.*,
        case when last_verified is null then 'import' else 'quarterly' end trigger,
        case when last_verified is null then imported_at
             else (((last_verified at time zone ${PLATFORM_TZ})::date + interval '3 months')
                     at time zone ${PLATFORM_TZ}) end since
      from evidence e
    )
    select d.profile_id as "profileId",d.organization_id as "organizationId",d.bin,d.trigger,a.id as "retryId"
    from due d
    join manufacturer_profile p on p.id=d.profile_id and p.organization_id=d.organization_id
    join organizations o on o.id=d.organization_id and o.bin=d.bin
    left join lateral (
      select a.id,a.bin,a.request_sent_at,a.state,a.completed_at,a.is_test_data
      from external_check_attempt a
      where a.external_check_id=d.check_id and a.trigger::text=d.trigger
        and (d.trigger='import' or a.requested_at>=d.since)
      order by a.requested_at desc,a.id desc limit 1
    ) a on true
    where d.since<=${at.instant}::timestamptz
      and not ${pendingAnswered(sql`d.profile_id`, sql`d.organization_id`, sql`d.latest_attempt_id`)}
      and not exists (
        select 1 from external_check_attempt pending where pending.external_check_id=d.check_id
          and pending.state in ('queued','polling'))
      -- A recorded start may have consumed quota even when it did not produce a receipt.
      and not exists (
        select 1 from external_check_attempt sent where sent.external_check_id=d.check_id
          and sent.request_sent_at is not null
          and (sent.request_sent_at>=d.since or (d.trigger='import' and sent.trigger='import')))
      -- A staged automatic attempt with different scope stays quarantined for SME reconciliation.
      and (a.id is null or (a.bin=d.bin and not a.is_test_data and a.request_sent_at is null and (
        (a.state='not_configured' and a.completed_at<=${at.instant}::timestamptz-interval '1 hour')
        or (a.state='quota_exhausted' and a.completed_at<(${at.period}::date::timestamp at time zone ${PLATFORM_TZ})))))
    order by d.since,d.profile_id limit ${limit}
      ${profileId ? sql`` : sql`for no key update of p skip locked for share of o skip locked`}`);
  return rows;
}

@Injectable()
export class AdataDispatcher {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(QUEUE) private readonly queue: PgBoss,
    @Inject(ENV) private readonly env: Env,
    private readonly audit: AuditService,
  ) {}

  async run(now = new Date()): Promise<number> {
    if (this.env.PROCESS_ROLE !== 'worker' || !this.env.ADATA_AUTOMATIC_DISPATCH_ENABLED ||
        !this.env.ADATA_API_TOKEN || this.env.ADATA_MONTHLY_LIMIT <= 0) return 0;
    const at = { instant: now.toISOString(), period: allowancePeriodStart(now) };
    return withQueueTransaction(this.pool, async (tx, queueDb) => {
      await boundLockWaits(tx);
      const lock = (await tx.execute<{ acquired: boolean }>(sql`
        select pg_try_advisory_xact_lock(2146711149,0) acquired`)).rows[0];
      if (!lock?.acquired) return 0;

      // Allowance is reserved only by the provider worker, which still enforces the hard limit.
      // Leave room for already queued manual and automatic requests in the shared Adata queue.
      const { rows: [usage] } = await tx.execute<{ occupied: number }>(sql`
        select (coalesce((select used from adata_allowance where period_start=${at.period}::date),0)
          + (select count(*) from external_check_attempt a join external_check c on c.id=a.external_check_id
             where c.connector='adata' and a.state='queued' and a.request_sent_at is null))::int occupied`);
      const capacity = Math.min(ADATA_DISPATCH_BATCH, this.env.ADATA_MONTHLY_LIMIT - usage!.occupied);
      if (capacity <= 0) return 0;

      let count = 0;
      // Let PostgreSQL skip busy and invalid profiles before counting the bounded candidates.
      for (const selected of await eligible(tx, at, ADATA_DISPATCH_BATCH * 3)) {
        if (count >= capacity) break;
        // Candidate selection takes the same profile lock as password/login and explicit SME producers.
        // A fresh statement also sees attempts committed while the batch selection was in progress.
        const [current] = await eligible(tx, at, 1, selected.profileId);
        if (!current || !isValidBin(current.bin)) continue;
        if (await this.enqueue(tx, queueDb, current, at)) count++;
      }
      return count;
    });
  }

  private async enqueue(tx: Database, queueDb: QueueDb, scope: Candidate, at: DispatchTime): Promise<boolean> {
    await tx.execute(sql`insert into external_check(profile_id,organization_id,connector)
      values (${scope.profileId},${scope.organizationId},'adata') on conflict(profile_id,connector) do nothing`);
    const check = (await tx.execute<{ id: string; latestAttemptId: string | null }>(sql`
      select id,latest_attempt_id as "latestAttemptId" from external_check
      where profile_id=${scope.profileId} and organization_id=${scope.organizationId} and connector='adata' and not is_mock
      for no key update`)).rows[0];
    if (!check) return false;
    if (check.latestAttemptId) {
      await tx.execute(sql`select id from external_check_attempt
        where id=${check.latestAttemptId} and external_check_id=${check.id} for update`);
      // Pending answered evidence (including red) must reach the canonical projection before a rerun.
      const pending = (await tx.execute<{ pending: boolean }>(sql`
        select ${pendingAnswered(scope.profileId, scope.organizationId, check.latestAttemptId)} pending`)).rows[0]?.pending;
      if (pending) return false;
    }

    const result = scope.retryId
      ? await tx.execute<{ id: string }>(sql`
          update external_check_attempt set state='queued',requested_at=${at.instant}::timestamptz,completed_at=null
          where id=${scope.retryId} and external_check_id=${check.id}
            and bin=${scope.bin} and not is_test_data and request_sent_at is null and state in ('not_configured','quota_exhausted')
          returning id`)
      : await tx.execute<{ id: string }>(sql`
          insert into external_check_attempt(external_check_id,trigger,state,bin,requested_at)
          values(${check.id},${scope.trigger}::external_check_trigger,'queued',${scope.bin},${at.instant}::timestamptz)
          returning id`);
    const attemptId = result.rows[0]?.id;
    if (!attemptId) return false;
    await tx.execute(sql`update external_check set latest_attempt_id=${attemptId} where id=${check.id}`);
    const job: AdataPrefillJob = { attemptId };
    if (!await this.queue.send(QUEUES.adataPrefill, job, { db: queueDb, singletonKey: attemptId }))
      throw new Error('Adata dispatcher did not persist its queue job');
    await this.audit.record({
      organizationId: scope.organizationId,
      action: 'adata.read_requested',
      objectType: ADATA_ATTEMPT_AUDIT_OBJECT,
      objectId: attemptId,
      diff: { origin: scope.trigger, requeued: scope.retryId !== null },
    }, tx);
    return true;
  }
}
