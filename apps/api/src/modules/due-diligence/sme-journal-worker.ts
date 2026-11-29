import { Inject, Injectable } from '@nestjs/common';
import type pg from 'pg';
import { sql } from 'drizzle-orm';
import type { PgBoss } from 'pg-boss';
import { PG_POOL, type Database } from '../../database/database.module.js';
import { withQueueTransaction, type QueueDb } from '../../database/transaction.js';
import { ENV, type Env } from '../../config/env.js';
import { QUEUE } from '../../infra/infra.module.js';
import { AuditService } from '../../common/audit.service.js';
import { policyForTransaction } from '../../common/policy.js';
import { ActorDenied } from '../../common/actor-transaction.js';
import { ProblemException } from '../../common/problem.js';
import type { AuthUser } from '../auth/auth.types.js';
import { allowancePeriodStart, reserveAllowance } from '../adata/allowance.js';
import { AdataCallError, pollCompanyInfo, type AdataTiming } from '../adata/adata.client.js';
import { ADATA_CLIENT_FACTORY, ADATA_TIMING, type AdataClientFactory } from '../../worker/adata-prefill.job.js';
import { normalizedDiligenceReceipt } from './source-receipt.js';
import { evaluateReceivedDiligence } from './scoring.js';
import { sanitizeDiligenceReport } from './portal-diligence-projection.js';
import { assignedRequest } from './sme-journal.service.js';
import { inquiryStore } from '../operator-requests/thread-store.js';
import { queueThreadNotice } from '../operator-requests/thread-notice.js';
type Reason =
  | 'not_configured'
  | 'quota_exhausted'
  | 'unavailable'
  | 'no_answer'
  | 'malformed'
  | 'modules_not_connected'
  | 'scope_changed';
type Run = {
  id: string;
  actor_id: string;
  profile_id: string | null;
  bin: string;
  company_name: string;
  task_id: string | null;
  reply: string | null;
  state: string;
  attempt_id: string | null;
  sent_at: string | null;
  poll_token: string | null;
};
type Current = { run: Run; actor: AuthUser; thread: string | null };
const mapReason = (v: string): Reason =>
  ['not_configured', 'quota_exhausted', 'no_answer', 'malformed', 'modules_not_connected', 'scope_changed'].includes(v)
    ? (v as Reason)
    : v === 'module_off'
      ? 'modules_not_connected'
      : 'unavailable';
const dbTime = sql`to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
/** Recovery is local. A profile run never invokes a second provider path. Unmatched BINs have no prefill or catalog side effects. */
@Injectable()
export class SmeJournalWorker {
  constructor(
    @Inject(PG_POOL) private pool: pg.Pool,
    private audit: AuditService,
    @Inject(QUEUE) private boss: PgBoss,
    @Inject(ENV) private env: Env,
    @Inject(ADATA_CLIENT_FACTORY) private factory: AdataClientFactory,
    @Inject(ADATA_TIMING) private timing: AdataTiming,
  ) {}
  async refreshPending(limit = 20) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('Invalid journal batch');
    const installed = (await this.pool.query("select to_regclass('public.sme_diligence_run') is not null ok")).rows[0]
      ?.ok;
    if (!installed) return { processed: 0 };
    const { rows } = await this.pool.query<{ id: string }>(
      `select j.id from sme_diligence_run j left join external_check_attempt a on a.id=j.attempt_id where j.state in ('queued','running') and (j.profile_id is null or a.state not in ('queued','polling')) order by j.started_at,j.id limit $1`,
      [limit],
    );
    let processed = 0,
      failed = 0;
    // A database/provider error may contain private parameters. Never persist it as pg-boss job output or stall unrelated runs.
    for (const r of rows) {
      try {
        await this.process(r.id);
        processed++;
      } catch {
        failed++;
      }
    }
    return { processed, failed };
  }
  private fail(tx: Database, id: string, code: Reason) {
    return tx.execute(
      sql`update sme_diligence_run set state='failed',finished_at=clock_timestamp(),failure=${code},poll_token=null where id=${id} and state in ('queued','running')`,
    );
  }
  private async locked(tx: Database, id: string): Promise<Current | null> {
    const run = (
      await tx.execute<Run>(
        sql`select id,actor_id,profile_id,bin,company_name,task_id,reply,state,attempt_id,sent_at::text,poll_token from sme_diligence_run where id=${id} and state in ('queued','running') for no key update`,
      )
    ).rows[0];
    if (!run) return null;
    const actor = (
      await tx.execute<AuthUser & Record<string, unknown>>(
        sql`select u.id,u.email,u.full_name "fullName",u.role,u.organization_id "organizationId",o.type "organizationType",u.locale from user_accounts u join organizations o on o.id=u.organization_id where u.id=${run.actor_id} and u.state='active' and u.role='expert' and o.type='imbc' for share of u,o`,
      )
    ).rows[0];
    const p = await policyForTransaction(tx);
    const known = (
      await tx.execute<{ id: string }>(
        sql`select p.id from organizations o join manufacturer_profile p on p.organization_id=o.id where o.type='manufacturer' and o.bin=${run.bin} for share of o`,
      )
    ).rows[0];
    if (
      !actor ||
      p.can('expert', 'external_checks.run', 'c_imbc') !== 'all' ||
      p.can('expert', 'imbc_records.edit', 'c_imbc') !== 'all' ||
      (known?.id ?? null) !== run.profile_id ||
      (run.task_id && !p.can('expert', 'inquiry.write'))
    ) {
      await this.fail(tx, id, 'scope_changed');
      return null;
    }
    let thread: string | null = null;
    if (run.task_id && run.profile_id) {
      try {
        thread = await assignedRequest(tx, actor.id, run.task_id, run.profile_id, run.bin);
      } catch (e) {
        if (!(e instanceof ActorDenied || e instanceof ProblemException)) throw e;
        await this.fail(tx, id, 'scope_changed');
        return null;
      }
    }
    return { run, actor, thread };
  }
  private async done(
    tx: Database,
    q: QueueDb,
    c: Current,
    src: { at: string; day: string; risk: string; evidence: unknown; evaluation: unknown },
  ) {
    const { actor, run, thread } = c;
    const report = sanitizeDiligenceReport(
      {
        id: run.id,
        bin: run.bin,
        companyName: run.company_name,
        checkedAt: src.day,
        risk: src.risk,
        evidence: src.evidence,
        evaluation: src.evaluation,
      },
      undefined,
    );
    const { id, checkedAt, ...projection } = report;
    await tx.execute(
      sql`insert into portal_diligence_report(id,profile_id,bin,checked_on,source_at,published_by,projection,content_sha) values(${id},${run.profile_id},${run.bin},${checkedAt},${src.at},${actor.id},${JSON.stringify(projection)}::jsonb,request_record_hash(${JSON.stringify(projection)}::jsonb))`,
    );
    if (thread && run.task_id && run.reply) {
      await inquiryStore.append(tx, actor, thread, { body: run.reply, attachmentIds: [] }, id, undefined, (e) =>
        queueThreadNotice(tx, q, this.boss, actor, e),
      );
      await tx.execute(
        sql`update portal_diligence_task set report_id=${id},resolved_by=${actor.id},completed_at=clock_timestamp() where id=${run.task_id}`,
      );
      await this.audit.record(
        {
          userId: actor.id,
          organizationId: actor.organizationId,
          action: 'diligence.request_completed',
          objectType: 'diligence_task',
          objectId: run.task_id,
          diff: { threadId: thread, reportId: id },
        },
        tx,
      );
    }
    await tx.execute(
      sql`update sme_diligence_run set state='succeeded',report_id=${id},finished_at=clock_timestamp(),poll_token=null where id=${run.id}`,
    );
    await this.audit.record(
      {
        userId: actor.id,
        organizationId: actor.organizationId,
        action: 'diligence.journal_completed',
        objectType: 'sme_diligence_run',
        objectId: run.id,
        diff: { reportId: id, linkedCompany: !!run.profile_id },
      },
      tx,
    );
  }
  private async known(tx: Database, q: QueueDb, c: Current) {
    const { run } = c;
    const source = (
      await tx.execute<{
        state: string;
        normalized: string | null;
        at: string | null;
        day: string | null;
        risk: string | null;
        pinned: boolean;
        latest: boolean;
        evidence: unknown;
        evaluation: unknown;
      }>(sql`select a.state,s.normalized_state normalized,to_char(s.completed_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "at",(s.completed_at at time zone 'Asia/Almaty')::date::text as "day",d.result risk,d.source_snapshot_id=s.id pinned,ck.latest_attempt_id=a.id latest,s.evidence,s.evaluation from external_check_attempt a join external_check ck on ck.id=a.external_check_id and ck.profile_id=${run.profile_id} and ck.connector='adata'
    left join diligence_source_snapshot s on s.attempt_id=a.id and s.profile_id=ck.profile_id and s.organization_id=ck.organization_id and s.completed_at=a.completed_at and s.terminal_state=a.state::text and not s.is_test_data
    left join due_diligence_record d on d.profile_id=ck.profile_id and d.organization_id=ck.organization_id where a.id=${run.attempt_id} and a.bin=${run.bin} and not a.is_test_data and not ck.is_mock`)
    ).rows[0];
    if (!source || !source.latest) {
      await this.fail(tx, run.id, 'scope_changed');
      return;
    }
    if (source.state === 'queued' || source.state === 'polling') {
      if (run.state === 'queued' && source.state === 'polling')
        await tx.execute(sql`update sme_diligence_run set state='running' where id=${run.id}`);
      return;
    }
    if (source.normalized !== 'received' || source.state !== 'received') {
      await this.fail(tx, run.id, mapReason(source.normalized ?? source.state));
      return;
    }
    // The canonical refresh seals the effective risk (including an SME-held red) before any publication.
    if (source.pinned && source.at && source.day && source.risk)
      await this.done(tx, q, c, {
        at: source.at,
        day: source.day,
        risk: source.risk,
        evidence: source.evidence,
        evaluation: source.evaluation,
      });
  }
  async process(id: string) {
    const token = this.env.ADATA_API_TOKEN;
    const op = await withQueueTransaction(this.pool, async (tx, q) => {
      const c = await this.locked(tx, id);
      if (!c) return null;
      const r = c.run;
      if (r.profile_id) {
        await this.known(tx, q, c);
        return null;
      }
      if (!token) {
        await this.fail(tx, id, 'not_configured');
        return null;
      }
      if (r.state === 'queued') {
        if (!(await reserveAllowance(tx, allowancePeriodStart(new Date()), this.env.ADATA_MONTHLY_LIMIT))) {
          await this.fail(tx, id, 'quota_exhausted');
          return null;
        }
        const at = (
          await tx.execute<{ v: string }>(
            sql`update sme_diligence_run set state='running',sent_at=clock_timestamp() where id=${id} returning sent_at::text v`,
          )
        ).rows[0]!.v;
        return { bin: r.bin, name: r.company_name, sent: new Date(at).getTime(), poll: null as string | null };
      }
      if (!r.poll_token) {
        if (r.sent_at && Date.now() - new Date(r.sent_at).getTime() > this.timing.requestTimeoutMs + 1000)
          await this.fail(tx, id, 'unavailable');
        return null;
      }
      // A concurrent worker may already be polling this paid request. Only recover the saved token after the first polling window.
      if (
        r.sent_at &&
        Date.now() < new Date(r.sent_at).getTime() + this.timing.deadlineMs + this.timing.requestTimeoutMs
      )
        return null;
      return { bin: r.bin, name: r.company_name, sent: new Date(r.sent_at!).getTime(), poll: r.poll_token };
    });
    if (!op || !token) return;
    const provider = this.factory(token, this.timing);
    let poll = op.poll;
    const failed = async (reason: Reason) =>
      withQueueTransaction(this.pool, async (tx) => {
        await this.fail(tx, id, reason);
      });
    if (!poll) {
      try {
        poll = (await provider.startCompanyInfo(op.bin)).pollToken;
      } catch (e) {
        await failed(mapReason(e instanceof AdataCallError ? e.failure : 'unavailable'));
        return;
      }
      if (poll.length > 4096 || /[\u0000-\u001f\u007f]/u.test(poll)) {
        await failed('malformed');
        return;
      }
      const current = await withQueueTransaction(
        this.pool,
        async (tx) =>
          (
            await tx.execute(
              sql`update sme_diligence_run set poll_token=${poll} where id=${id} and state='running' and poll_token is null returning id`,
            )
          ).rows.length,
      );
      if (!current) return;
    }
    let read;
    try {
      const deadline = op.sent + this.timing.deadlineMs;
      if (deadline > Date.now())
        read = await pollCompanyInfo(provider, poll, { deadlineAt: deadline, timing: this.timing });
      else {
        const last = await provider.checkCompanyInfo(poll);
        read = last.ready ? last : { ready: false as const, failure: 'timeout' };
      }
    } catch {
      await failed('unavailable');
      return;
    }
    if (!read.ready) {
      await failed(mapReason(read.failure));
      return;
    }
    const normalized = normalizedDiligenceReceipt(read.data, { bin: op.bin, companyName: op.name, isTestData: false });
    if (normalized.state !== 'received' || !normalized.automaticResult) {
      await failed(mapReason(normalized.state));
      return;
    }
    const risk = normalized.automaticResult,
      evaluation = evaluateReceivedDiligence(normalized.evidence);
    await withQueueTransaction(this.pool, async (tx, q) => {
      const c = await this.locked(tx, id);
      if (!c) return;
      const date = (
        await tx.execute<{ at: string; day: string }>(
          sql`select t as "at",(t::timestamptz at time zone 'Asia/Almaty')::date::text as "day" from (select ${dbTime} t) x`,
        )
      ).rows[0]!;
      await this.done(tx, q, c, { ...date, risk, evidence: normalized.evidence, evaluation });
    });
  }
}
