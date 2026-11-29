import { Inject, Injectable } from '@nestjs/common';
import {
  isValidBin,
  smeDiligenceRunInputSchema,
  smeDiligenceFiltersSchema,
  smeDiligenceCompaniesQuerySchema,
  smeDiligenceCompaniesSchema,
} from '@imbc/contracts';
import { z } from 'zod';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import type { PgBoss } from 'pg-boss';
import { PG_POOL, type Database } from '../../database/database.module.js';
import { QUEUE } from '../../infra/infra.module.js';
import { type QueueDb } from '../../database/transaction.js';
import { actorTransaction, ActorDenied, notFound, isUuid } from '../../common/actor-transaction.js';
import { policyForTransaction } from '../../common/policy.js';
import { type AuthUser } from '../auth/auth.types.js';
import { AuditService } from '../../common/audit.service.js';
import { parseOrThrow, ProblemException } from '../../common/problem.js';
import { journalView, journalDetail } from './sme-journal-store.js';
import { enqueueKnownDiligence } from './diligence-run.service.js';
export const journalConflict = () =>
  new ProblemException(409, 'diligence_conflict', 'Проверка или назначение изменились, обновите журнал.');
export async function ensureJournalActor(tx: Database, a: AuthUser, write: boolean) {
  const actual = (
    await tx.execute<{ name: string | null }>(
      sql`select u.full_name name from user_accounts u join organizations o on o.id=u.organization_id where u.id=${a.id} and u.organization_id=${a.organizationId} and u.role='expert' and u.state='active' and o.type='imbc' for share of o`,
    )
  ).rows[0];
  const policy = await policyForTransaction(tx);
  if (
    !actual ||
    a.role !== 'expert' ||
    a.organizationType !== 'imbc' ||
    policy.can('expert', write ? 'external_checks.run' : 'imbc_records.read', 'c_imbc') !== 'all'
  )
    throw new ActorDenied();
  return actual.name;
}
export async function assignedRequest(tx: Database, a: string, id: string, profile: string, bin: string) {
  const t = (
    await tx.execute<{ thread: string }>(
      sql`select thread_id thread from portal_diligence_task where id=${id}::uuid and profile_id=${profile}::uuid and bin=${bin} and completed_at is null for no key update`,
    )
  ).rows[0];
  if (!t) throw journalConflict();
  const owner = (
    await tx.execute<{ owner: string | null }>(
      sql`select owner_id owner from sme_task_event where diligence_task_id=${id}::uuid order by revision desc limit 1`,
    )
  ).rows[0]?.owner;
  if (owner !== a) throw new ActorDenied();
  return t.thread;
}
@Injectable()
export class SmeJournalService {
  constructor(
    @Inject(PG_POOL) private pool: pg.Pool,
    private audit: AuditService,
    @Inject(QUEUE) private queue: PgBoss,
  ) {}
  private work<T>(
    a: AuthUser,
    ip: string | null,
    write: boolean,
    route: string,
    fn: (tx: Database, q: QueueDb, name: string | null) => Promise<T>,
  ) {
    return actorTransaction(
      this.pool,
      this.audit,
      a,
      {
        action: write ? 'external_checks.run' : 'imbc_records.read',
        dataClass: 'c_imbc',
        ip,
        route: '/v1/portal-diligence/journal' + route,
      },
      async (tx, q) => fn(tx, q, await ensureJournalActor(tx, a, write)),
    );
  }
  page(a: AuthUser, input: unknown, ip: string | null) {
    const filter = parseOrThrow(smeDiligenceFiltersSchema, input);
    return this.work(a, ip, false, '', (tx) => journalView(tx, filter));
  }
  detail(a: AuthUser, id: string, ip: string | null) {
    if (!isUuid(id)) throw notFound();
    return this.work(a, ip, false, '/:id', (tx) => journalDetail(tx, id));
  }
  companies(a: AuthUser, input: unknown, ip: string | null) {
    const p = parseOrThrow(smeDiligenceCompaniesQuerySchema, input);
    return this.work(a, ip, false, '/companies', async (tx) =>
      smeDiligenceCompaniesSchema.parse({
        items: (
          await tx.execute(
            sql`select p.id "profileId",o.bin,o.name from manufacturer_profile p join organizations o on o.id=p.organization_id where o.type='manufacturer' and o.bin ~ '^[0-9]{12}$' and (strpos(lower(o.name),lower(${p.q}))>0 or strpos(o.bin,${p.q})>0) order by lower(o.name),p.id limit ${p.limit}`,
          )
        ).rows,
      }),
    );
  }
  start(a: AuthUser, input: unknown, k: unknown, ip: string | null) {
    const p = parseOrThrow(smeDiligenceRunInputSchema, input),
      key = parseOrThrow(z.uuid(), k);
    return this.work(a, ip, true, '', async (tx, q, expertName) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended('sme-dd-key:'||${a.id}::text||':'||${key}::text,0))`,
      );
      const hash = (await tx.execute<{ v: string }>(sql`select request_record_hash(${JSON.stringify(p)}::jsonb) v`))
        .rows[0]!.v;
      const prior = (
        await tx.execute<{ id: string; hash: string }>(
          sql`select id,input_sha hash from sme_diligence_run where actor_id=${a.id} and idempotency_key=${key}`,
        )
      ).rows[0];
      if (prior) {
        if (hash !== prior.hash) throw journalConflict();
        return journalDetail(tx, prior.id);
      }
      const selection = p.selection,
        known = (
          await tx.execute<{ id: string; bin: string | null; name: string }>(
            sql`select p.id,o.bin,o.name from manufacturer_profile p join organizations o on o.id=p.organization_id and o.type='manufacturer' where ${selection.mode === 'profile' ? sql`p.id=${selection.profileId}::uuid` : sql`o.bin=${selection.bin}`} for share of o`,
          )
        ).rows[0];
      if (!known && selection.mode === 'profile') throw notFound();
      const bin = known?.bin ?? (selection.mode === 'bin' ? selection.bin : null),
        name = known?.name ?? (selection.mode === 'bin' ? selection.companyName : undefined);
      if (!bin || !isValidBin(bin) || !name)
        throw new ProblemException(
          400,
          'invalid_request',
          'Для проверки укажите действительный БИН и наименование компании.',
        );
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('sme-dd-bin:'||${bin}::text,0))`);
      if (
        (await tx.execute(sql`select id from sme_diligence_run where bin=${bin} and state in ('queued','running')`))
          .rows.length
      )
        throw journalConflict();
      if (p.request) {
        if (!known) throw journalConflict();
        await assignedRequest(tx, a.id, p.request.id, known.id, bin);
      }
      const attempt = known ? await enqueueKnownDiligence(tx, q, this.queue, this.audit, a, known.id, ip, true) : null;
      const id = (
        await tx.execute<{ id: string }>(
          sql`insert into sme_diligence_run(actor_id,idempotency_key,input_sha,profile_id,bin,company_name,expert_name,basis,task_id,reply,attempt_id) values(${a.id},${key},${hash},${known?.id ?? null},${bin},${name},${expertName},${p.basis},${p.request?.id ?? null},${p.request?.reply ?? null},${attempt}) returning id`,
        )
      ).rows[0]!.id;
      await this.audit.record(
        {
          userId: a.id,
          organizationId: a.organizationId,
          action: 'diligence.journal_started',
          objectType: 'sme_diligence_run',
          objectId: id,
          ip,
          diff: { linkedCompany: !!known, fromRequest: !!p.request },
        },
        tx,
      );
      return journalDetail(tx, id);
    });
  }
}
