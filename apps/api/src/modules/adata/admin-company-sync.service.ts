/**
 * Reviewed reader of attempt metadata for the administrator (state, times, failure code; never `value`), kept in the
 * Adata module by the GEN-11 boundary (`test/adata-boundary.test.ts`). The controller lives in the admin module.
 */
import {
  adminAdataBulkSyncInputSchema,
  adminAdataBulkSyncPreviewSchema,
  adminAdataBulkSyncResultSchema,
  adminCompanySyncSchema,
  adminIntegrationsSchema,
  isValidBin,
  type AdminAdataBulkSyncPreview,
  type AdminAdataBulkSyncResult,
  type AdminCompanySync,
  type AdminIntegrations,
} from '@imbc/contracts';
import { createHash, createHmac } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import type pg from 'pg';
import type { PgBoss } from 'pg-boss';
import { z } from 'zod';
import { ActorDenied, actorTransaction, isUuid, notFound } from '../../common/actor-transaction.js';
import { AuditService } from '../../common/audit.service.js';
import { policyForTransaction } from '../../common/policy.js';
import { parseOrThrow, ProblemException } from '../../common/problem.js';
import { parseResponse } from '../../common/response.js';
import { ENV, type Env } from '../../config/env.js';
import { DB, PG_POOL, type Database } from '../../database/database.module.js';
import { QUEUE } from '../../infra/infra.module.js';
import { QUEUES, type AdataPrefillJob } from '../../jobs/queues.js';
import { lastAdataObservation } from './attempt-status.js';
import { lockAdataBudget, adataQueueUsage, lockAdataAdmission, allowancePeriodStart } from './allowance.js';
import { checksumValid, quarterStart } from './adata-dispatcher.js';
import type { AuthUser } from '../auth/auth.types.js';

export const ADMIN_SYNC_ROUTE = '/api/v1/admin/portal/manufacturers/:profileId/sync';
export const ADMIN_SYNC_AUDIT_ACTION = 'external_sync.requested';
export const ADMIN_BULK_SYNC_ROUTE = '/api/v1/admin/portal/integrations/adata/sync';
/** One numbers-only audit event per accepted bulk run; private replay and queue priority are stored separately. */
export const ADMIN_BULK_SYNC_AUDIT_ACTION = 'external_sync.bulk_requested';
export const ADMIN_BULK_SYNC_AUDIT_OBJECT = 'adata_bulk_sync';

const countChanged = (preview: AdminAdataBulkSyncPreview) =>
  new ProblemException(409, 'adata_bulk_count_changed', 'Состав компаний, квота или срок подтверждения изменились. Проверьте новый предпросмотр.',
    undefined, { preview });
const keyReused = () =>
  new ProblemException(409, 'idempotency_conflict', 'Этот ключ запроса уже использован для другого запуска.');

type BulkCandidate = { profileId: string; organizationId: string; bin: string };
/** `= any(...)` over a list of ids: drizzle expands a JS array into separate parameters, a joined string stays one. */
const anyId = (column: SQL, ids: string[]) => sql`${column} = any(string_to_array(${ids.join(',')},',')::uuid[])`;

/**
 * Companies of the administrator's bulk run (owner decision 06.12.2026, IMBC-07): the quarterly scope — a valid BIN of a
 * live company, not deleted and not archived, a real (not mock) Adata check — without the quarter window, with the gates
 * of the one-company run: no attempt queued or polling, no SME journal run of the BIN, no answered snapshot the refresh
 * worker has not applied yet, no test-data latest attempt. Oldest last request first: a partial run (quota) reaches the
 * companies that waited longest.
 */
function bulkScope(): SQL {
  return sql`
    select p.id as "profileId",p.organization_id as "organizationId",o.bin
    from manufacturer_profile p
    join organizations o on o.id=p.organization_id and o.type='manufacturer'
    left join external_check c on c.profile_id=p.id and c.connector='adata'
    left join external_check_attempt l on l.id=c.latest_attempt_id and l.external_check_id=c.id
    where p.bin_check_digit_valid and ${checksumValid}
      and (c.id is null or (c.organization_id=p.organization_id and not c.is_mock))
      and (c.latest_attempt_id is null or (l.id is not null and not l.is_test_data))
      and not exists (select 1 from admin_organization_deletion x where x.organization_id=o.id)
      and not exists (select 1 from admin_registry_state r where r.profile_id=p.id and r.archived)
      and not exists (select 1 from external_check_attempt q where q.external_check_id=c.id and q.state in ('queued','polling'))
      and not exists (select 1 from sme_diligence_run j where j.bin=o.bin and j.state in ('queued','running'))
      and not exists (select 1 from diligence_refresh_outbox ob
        join diligence_source_snapshot s on s.id=ob.requested_snapshot_id
          and s.profile_id=ob.profile_id and s.organization_id=ob.organization_id
        where ob.profile_id=p.id and ob.organization_id=p.organization_id and ob.state='pending'
          and ob.applied_snapshot_id is distinct from ob.requested_snapshot_id and s.normalized_state='received')
    order by l.requested_at nulls first,p.id`;
}

const inProgress = () =>
  new ProblemException(409, 'sync_in_progress', 'Синхронизация этой компании уже выполняется. Дождитесь результата.');
const quotaExhausted = () =>
  new ProblemException(409, 'adata_quota_exhausted', 'Лимит запросов Adata в этом периоде исчерпан.');
const binInvalid = () => new ProblemException(409, 'bin_invalid', 'У компании нет действительного БИН для Adata.');
const scopeConflict = () =>
  new ProblemException(409, 'adata_scope_conflict', 'Сверьте БИН профиля и последнюю попытку Adata перед запуском');

type StatusRow = {
  state: string | null;
  requestedAt: string | null;
  completedAt: string | null;
  failure: string | null;
  running: boolean;
  hasScope: boolean;
  eoState: string | null;
  observedAt: string | null;
  lastAttemptAt: string | null;
  lastRequestedAt: string | null;
};
const iso = (column: string) => sql.raw(`to_char(${column} at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`);

/** Последняя попытка Adata и применение локальной копии e-Ondiris одной компании — без ответа Adata и контактов. */
async function readCompanySync(tx: Database, profileId: string): Promise<AdminCompanySync> {
  const row = (
    await tx.execute<StatusRow>(sql`
    select a.state::text as state,${iso('a.requested_at')} as "requestedAt",${iso('a.completed_at')} as "completedAt",
      a.failure,
      exists (select 1 from external_check_attempt q where q.external_check_id=c.id and q.state in ('queued','polling'))
        or coalesce(r.state='pending',false) as running,
      sc.bin is not null as "hasScope",r.state as "eoState",${iso('coalesce(r.applied_observed_at,sc.accepted_observed_at)')} as "observedAt",
      ${iso('r.last_attempt_at')} as "lastAttemptAt",
      (select ${iso('max(e.at)')} from audit_entries e where e.action=${ADMIN_SYNC_AUDIT_ACTION}
        and e.object_type='manufacturer_profile' and e.object_id=p.id::text and e.outcome='ok') as "lastRequestedAt"
    from manufacturer_profile p
    join organizations o on o.id=p.organization_id and o.type='manufacturer'
    left join external_check c on c.profile_id=p.id and c.connector='adata' and c.organization_id=p.organization_id
    left join external_check_attempt a on a.id=c.latest_attempt_id and a.external_check_id=c.id
    left join e_ondiris_sync_scope sc on sc.bin=o.bin
    left join e_ondiris_profile_refresh r on r.bin=o.bin
    where p.id=${profileId}::uuid`)
  ).rows[0];
  if (!row) throw notFound();
  return parseResponse(
    adminCompanySyncSchema,
    {
      profileId,
      running: row.running,
      adata: {
        state: row.state ?? 'none',
        requestedAt: row.requestedAt,
        completedAt: row.completedAt,
        // Only a short failure code leaves the reader; anything else is reported as `other`.
        failure: row.failure === null ? null : /^[a-z_]{1,40}$/u.test(row.failure) ? row.failure : 'other',
      },
      eOndiris: {
        // Ingestion writes the scope and its refresh request together; a scope without one is the applied local copy.
        state: row.hasScope ? (row.eoState ?? 'applied') : 'no_source',
        observedAt: row.hasScope ? row.observedAt : null,
        lastAttemptAt: row.hasScope ? row.lastAttemptAt : null,
      },
      lastRequestedAt: row.lastRequestedAt,
    },
    'синхронизация компании',
  );
}

/**
 * Решение владельца 30.11.2026 (delta v1.4, IMBC-07, EXT-02): администратор запускает синхронизацию одной компании.
 * Одна транзакция под блокировкой исполнителя (`external_sync.run`, GEN-08): попытка Adata `admin_sync` и задание
 * worker, повторное применение локальной копии e-Ondiris, запись аудита. Пока попытка в очереди или опрашивается,
 * второй запуск — 409. Квоту Adata резервирует только worker; здесь запуск отклоняется, если период уже занят.
 */
@Injectable()
export class AdminCompanySyncService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(DB) private readonly db: Database,
    @Inject(QUEUE) private readonly queue: PgBoss,
    @Inject(ENV) private readonly env: Env,
    private readonly audit: AuditService,
  ) {}

  private static administrator(actor: AuthUser) {
    if (actor.role !== 'administrator' || actor.organizationType !== 'imbc') throw new ActorDenied();
  }

  async read(actor: AuthUser, profileId: string): Promise<AdminCompanySync> {
    if (!isUuid(profileId)) throw notFound();
    AdminCompanySyncService.administrator(actor);
    return readCompanySync(this.db, profileId);
  }

  async request(actor: AuthUser, profileId: string, ip: string | null, now = new Date()): Promise<AdminCompanySync> {
    if (!isUuid(profileId)) throw notFound();
    return actorTransaction(
      this.pool,
      this.audit,
      actor,
      { route: ADMIN_SYNC_ROUTE, ip, action: 'external_sync.run', dataClass: 'e_administration' },
      async (tx, queueDb) => {
        AdminCompanySyncService.administrator(actor);
        await lockAdataAdmission(tx);
        // Lock order of every Adata writer: profile, organization, external check, attempt (adata.scheduler.ts).
        const target = (
          await tx.execute<{ organizationId: string }>(sql`
          select p.organization_id as "organizationId" from manufacturer_profile p
          join organizations o on o.id=p.organization_id and o.type='manufacturer'
          where p.id=${profileId}::uuid
            and not exists (select 1 from admin_organization_deletion x where x.organization_id=o.id)
          for no key update of p`)
        ).rows[0];
        if (!target) throw notFound();
        const bin = (
          await tx.execute<{ bin: string | null }>(sql`
          select bin from organizations where id=${target.organizationId} and type='manufacturer' for share`)
        ).rows[0]?.bin;
        if (!bin || !/^\d{12}$/u.test(bin) || !isValidBin(bin)) throw binInvalid();
        // An accepted SME journal intent owns its attempt until the matching report is recorded.
        if ((await tx.execute(sql`select 1 from sme_diligence_run where bin=${bin} and state in ('queued','running')`)).rows.length)
          throw inProgress();
        await tx.execute(sql`insert into external_check(profile_id,organization_id,connector)
          values (${profileId},${target.organizationId},'adata') on conflict(profile_id,connector) do nothing`);
        const check = (
          await tx.execute<{ id: string; organizationId: string; latestAttemptId: string | null; isMock: boolean }>(sql`
          select id,organization_id as "organizationId",latest_attempt_id as "latestAttemptId",is_mock as "isMock"
          from external_check where profile_id=${profileId} and connector='adata' for no key update`)
        ).rows[0];
        if (!check || check.isMock || check.organizationId !== target.organizationId) throw scopeConflict();
        if (check.latestAttemptId) {
          const previous = (
            await tx.execute<{ bin: string; isTestData: boolean }>(sql`
            select bin,is_test_data as "isTestData" from external_check_attempt
            where id=${check.latestAttemptId} and external_check_id=${check.id} for update`)
          ).rows[0];
          if (!previous || previous.isTestData) throw scopeConflict();
        }
        // A fresh statement after the attempt lock sees work committed meanwhile: never a second job.
        if (
          (await tx.execute(sql`select 1 from external_check_attempt
            where external_check_id=${check.id} and state in ('queued','polling') limit 1`)).rows.length
        )
          throw inProgress();
        // A real answer that the refresh worker has not yet applied reaches the projection before a rerun.
        if (
          (await tx.execute(sql`select 1 from diligence_refresh_outbox o
            join diligence_source_snapshot s on s.id=o.requested_snapshot_id
              and s.profile_id=o.profile_id and s.organization_id=o.organization_id
            where o.profile_id=${profileId} and o.organization_id=${target.organizationId} and o.state='pending'
              and o.applied_snapshot_id is distinct from o.requested_snapshot_id and s.normalized_state='received'`)).rows.length
        )
          throw inProgress();

        // e-Ondiris: same BIN -> scope -> outbox order as ingestion, after the profile lock as in applyBin.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('e-ondiris:bin:' || ${bin},0))`);
        const scope = (
          await tx.execute<{ bin: string }>(sql`select bin from e_ondiris_sync_scope where bin=${bin} for share`)
        ).rows[0];
        if (scope) {
          const outbox = (
            await tx.execute<{ state: string }>(sql`select state from e_ondiris_profile_refresh where bin=${bin} for update`)
          ).rows[0];
          if (outbox?.state === 'pending') throw inProgress();
        }

        // The worker still reserves the allowance atomically; reject here when the period is already taken.
        const period = allowancePeriodStart(now);
        await lockAdataBudget(tx);
        const usage = await adataQueueUsage(tx, period);
        if (usage.used + usage.queued >= this.env.ADATA_MONTHLY_LIMIT) throw quotaExhausted();

        const attemptId = (
          await tx.execute<{ id: string }>(sql`insert into external_check_attempt(external_check_id,trigger,state,bin)
          values (${check.id},'admin_sync','queued',${bin}) returning id`)
        ).rows[0]!.id;
        await tx.execute(sql`update external_check set latest_attempt_id=${attemptId} where id=${check.id}`);
        const job: AdataPrefillJob = { attemptId };
        if (!(await this.queue.send(QUEUES.adataPrefill, job, { db: queueDb, singletonKey: attemptId })))
          throw new Error('Administrator sync did not persist its queue job');
        if (scope)
          await tx.execute(sql`
            insert into e_ondiris_profile_refresh(bin,requested_observed_at,requested_scope_hash)
            select bin,accepted_observed_at,accepted_scope_hash from e_ondiris_sync_scope where bin=${bin}
            on conflict(bin) do update set requested_observed_at=excluded.requested_observed_at,
              requested_scope_hash=excluded.requested_scope_hash,state='pending',last_attempt_at=null`);
        await this.audit.record(
          {
            userId: actor.id,
            organizationId: target.organizationId,
            action: ADMIN_SYNC_AUDIT_ACTION,
            objectType: 'manufacturer_profile',
            objectId: profileId,
            diff: { attemptId, trigger: 'admin_sync', eOndiris: scope ? 'requested' : 'no_source' },
            ip,
          },
          tx,
        );
        return readCompanySync(tx, profileId);
      },
    );
  }

  private async bulkActor(tx: Database, actor: AuthUser, writing = false) {
    AdminCompanySyncService.administrator(actor);
    const ok = (await tx.execute(sql`select 1 from user_accounts u join organizations o on o.id=u.organization_id
      where u.id=${actor.id} and u.state='active' and u.role='administrator'
      and o.id=${actor.organizationId} and o.type='imbc' ${writing ? sql`for share of o`:sql``}`)).rows.length;
    if (!ok || (await policyForTransaction(tx)).can('administrator','external_sync.run','e_administration') === null)
      throw new ActorDenied();
  }

  private async bulkState(tx: Database, actor: AuthUser, now: Date, issued = now.getTime()) {
    const candidates = (await tx.execute<BulkCandidate>(bulkScope())).rows.filter((c) => isValidBin(c.bin));
    const period = allowancePeriodStart(now), limit = Math.max(0, this.env.ADATA_MONTHLY_LIMIT);
    const { used, queued } = await adataQueueUsage(tx, period);
    const remaining = Math.max(0, limit - used - queued);
    const willQueue = Math.min(candidates.length, remaining);
    // A count cannot bind consent to a specific ordered set. Never expose BINs or use them as an unsalted public digest.
    const digest = createHmac('sha256', this.env.SESSION_SECRET).update(JSON.stringify([
      'adata/bulk/v1', actor.id, actor.organizationId, issued, period, limit, used, remaining,
      candidates.map(c=>[c.profileId,c.organizationId,c.bin]),
    ])).digest('hex');
    const preview: AdminAdataBulkSyncPreview = {
      eligible: candidates.length, willQueue, remaining, limit, used, confirmation: issued+'.'+digest,
    };
    return { candidates, preview };
  }

  /** A single consistent, read-only snapshot. No ticket registration, connector or queue write. */
  async bulkPreview(actor: AuthUser, now = new Date()): Promise<AdminAdataBulkSyncPreview> {
    return this.db.transaction(async (tx) => {
      await this.bulkActor(tx, actor);
      return parseResponse(adminAdataBulkSyncPreviewSchema, (await this.bulkState(tx, actor, now)).preview, 'синхронизация Adata');
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
  }

  /**
   * Запуск Adata по всем компаниям (решение владельца 06.12.2026, IMBC-07, EXT-02). Одна транзакция: исполнитель с
   * `external_sync.run` под блокировкой (GEN-08), блокировка очереди Adata — общая с квартальным прогоном, пересчёт под
   * блокировками строк; число не совпало с предпросмотром — 409 и новое число. Попытки `admin_sync` и задания worker
   * ставятся как при запуске по одной компании; единицу `adata_allowance` резервирует worker при отправке запроса.
   * Повтор с тем же Idempotency-Key возвращает первый ответ и ничего не ставит. В аудит — одно событие с числами.
   */
  async bulkRequest(
    actor: AuthUser,
    input: unknown,
    idempotencyKey: unknown,
    ip: string | null,
    now = new Date(),
  ): Promise<AdminAdataBulkSyncResult> {
    const { expectedCount, confirmation } = parseOrThrow(adminAdataBulkSyncInputSchema, input);
    const key = parseOrThrow(z.uuid(), idempotencyKey);
    return actorTransaction(
      this.pool,
      this.audit,
      actor,
      { route: ADMIN_BULK_SYNC_ROUTE, ip, action: 'external_sync.run', dataClass: 'e_administration' },
      async (tx, queueDb) => {
        await this.bulkActor(tx, actor, true);
        const hash = createHash('sha256').update(confirmation).digest('hex');
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('adata-bulk-key:' || ${key}::text,0))`);
        const prior = (await tx.execute<{actor: string; org: string; hash: string; queued:number;
          remaining:number; limit:number; used:number}>(sql`
          select actor_id actor, organization_id org, confirmation_hash hash, queued, remaining, quota_limit "limit", used
          from adata_bulk_receipt where request_key=${key}`)).rows[0];
        if (prior) {
          if (prior.actor!==actor.id || prior.org!==actor.organizationId || prior.queued!==expectedCount || prior.hash!==hash)
            throw keyReused();
          const { queued, remaining, limit, used } = prior;
          return parseResponse(adminAdataBulkSyncResultSchema, { queued, remaining, limit, used, replayed: true }, 'синхронизация Adata');
        }
        await lockAdataAdmission(tx);
        const issued = Number(confirmation.split('.')[0]);
        const current = () => this.bulkState(tx, actor, now, issued);
        const changed = async () => countChanged((await this.bulkState(tx,actor,now)).preview);
        const first = await current();
        if (issued > now.getTime() || now.getTime()-issued >= 10*60*1000 ||
            first.preview.willQueue !== expectedCount || first.preview.confirmation !== confirmation) throw await changed();
        const chosen = first.candidates.slice(0, expectedCount).map((c) => c.profileId);

        // Lock order of every Adata writer: profile, organization, external check, attempt (adata.scheduler.ts).
        await tx.execute(sql`select p.id from manufacturer_profile p
          join organizations o on o.id=p.organization_id and o.type='manufacturer'
          where ${anyId(sql`p.id`, chosen)} order by p.id for no key update of p for share of o`);
        await tx.execute(sql`insert into external_check(profile_id,organization_id,connector)
          select p.id,p.organization_id,'adata'::connector_code from manufacturer_profile p where ${anyId(sql`p.id`, chosen)}
          on conflict(profile_id,connector) do nothing`);
        await tx.execute(sql`select c.id from external_check c
          where c.connector='adata' and ${anyId(sql`c.profile_id`, chosen)} order by c.id for no key update`);
        await tx.execute(sql`select a.id from external_check c
          join external_check_attempt a on a.id=c.latest_attempt_id and a.external_check_id=c.id
          where c.connector='adata' and ${anyId(sql`c.profile_id`, chosen)} order by a.id for update of a`);

        // Fresh statements after the locks see work committed meanwhile (a one-company run, an SME journal run).
        await lockAdataBudget(tx);
        const locked = await current();
        if (locked.preview.confirmation !== confirmation) throw await changed();

        const attempts = (
          await tx.execute<{ id: string; checkId: string }>(sql`
          insert into external_check_attempt(external_check_id,trigger,state,bin)
          select c.id,'admin_sync'::external_check_trigger,'queued'::external_check_state,o.bin from external_check c
          join manufacturer_profile p on p.id=c.profile_id and p.organization_id=c.organization_id
          join organizations o on o.id=p.organization_id and o.type='manufacturer'
          where c.connector='adata' and not c.is_mock and ${anyId(sql`c.profile_id`, chosen)}
          returning id,external_check_id as "checkId"`)
        ).rows;
        if (attempts.length !== expectedCount) throw new Error('Administrator bulk sync did not stage every attempt');
        await tx.execute(sql`update external_check c set latest_attempt_id=x.id
          from unnest(string_to_array(${attempts.map((a) => a.id).join(',')},',')::uuid[],
                      string_to_array(${attempts.map((a) => a.checkId).join(',')},',')::uuid[]) as x(id,check_id)
          where c.id=x.check_id`);
        for (const { id: attemptId } of attempts) {
          const job: AdataPrefillJob = { attemptId };
          if (!(await this.queue.send(QUEUES.adataPrefill, job, { db: queueDb, singletonKey: attemptId })))
            throw new Error('Administrator bulk sync did not persist its queue job');
        }
        const result = {
          queued: expectedCount,
          remaining: locked.preview.remaining - expectedCount,
          limit: locked.preview.limit,
          used: locked.preview.used,
        };
        await tx.execute(sql`insert into adata_bulk_receipt(request_key,actor_id,organization_id,confirmation_hash,
          queued,remaining,quota_limit,used) values(${key},${actor.id},${actor.organizationId},${hash},
          ${result.queued},${result.remaining},${result.limit},${result.used})`);
        // Protect this batch AND unpaid work already waiting. Workers ignore terminal, recycled and old-period claims.
        await tx.execute(sql`insert into adata_bulk_priority(request_key,period_start,attempt_id,journal_id,requested_at)
          select ${key}::uuid,${allowancePeriodStart(now)}::date,a.id,null::uuid,a.requested_at
            from external_check_attempt a join external_check c on c.id=a.external_check_id
            where c.connector='adata' and a.state='queued' and a.request_sent_at is null
          union all select ${key}::uuid,${allowancePeriodStart(now)}::date,null::uuid,j.id,null::timestamptz
            from sme_diligence_run j where j.profile_id is null and j.attempt_id is null and j.state='queued' and j.sent_at is null
          on conflict do nothing`);
        await this.audit.record(
          {
            userId: actor.id,
            organizationId: actor.organizationId,
            action: ADMIN_BULK_SYNC_AUDIT_ACTION,
            objectType: ADMIN_BULK_SYNC_AUDIT_OBJECT,
            objectId: key,
            diff: result,
            ip,
          },
          tx,
        );
        return parseResponse(adminAdataBulkSyncResultSchema, { ...result, replayed: false }, 'синхронизация Adata');
      },
    );
  }

  /** Состояние интеграций, квартальный прогон (последний и следующий) и квота Adata текущего периода. */
  async integrations(actor: AuthUser, now = new Date()): Promise<AdminIntegrations> {
    AdminCompanySyncService.administrator(actor);
    return this.db.transaction(async (tx) => {
      if (!(await policyForTransaction(tx)).can(actor.role, 'external_sync.run', 'e_administration')) throw new ActorDenied();
      const period = allowancePeriodStart(now), next = quarterStart(now, 1);
      const { rows } = await tx.execute<{ value: unknown }>(sql`
        with adata as (${lastAdataObservation}),
        eo as (select max(accepted_observed_at) as at from e_ondiris_sync_scope where provenance='provider'),
        run as (select * from adata_quarterly_run order by quarter_start desc limit 1)
        select jsonb_build_object('asOf',${iso('transaction_timestamp()')},
          'integrations',jsonb_build_array(
            jsonb_build_object('provider','adata','state',coalesce((select status from adata),'unobserved'),'observedAt',(select ${iso('at')} from adata)),
            jsonb_build_object('provider','e_ondiris','state',(select case when at is null then 'unobserved' else 'accepted' end from eo),
              'observedAt',(select ${iso('at')} from eo))),
          'quarterly',jsonb_build_object('enabled',${this.env.ADATA_QUARTERLY_SYNC_ENABLED === true}::boolean,
            'lastRun',(select jsonb_build_object('quarterStart',quarter_start::text,'startedAt',${iso('started_at')},
              'completedAt',${iso('completed_at')},'dispatched',dispatched,'remaining',remaining) from run),
            'nextRunAt',${iso(`((DATE '${next}')::timestamp at time zone 'Asia/Almaty')`)}),
          'allowance',jsonb_build_object('periodStart',${period}::text,
            'used',coalesce((select used from adata_allowance where period_start=${period}::date),0),
            'limit',${this.env.ADATA_MONTHLY_LIMIT}::int)) value`);
      return parseResponse(adminIntegrationsSchema, rows[0]?.value, 'интеграции');
    });
  }
}

