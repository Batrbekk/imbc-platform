import {checkAssignedWork} from '../sme-tasks/sme-task-lock.js';
import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import type { PgBoss } from 'pg-boss';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  portalDiligenceViewSchema,
  portalDiligenceRequestSchema,
  portalDiligenceTasksSchema,
  portalDiligenceCompletionSchema,
  portalDiligenceReportSchema,
  portalDiligencePublicationSchema,
  portalDiligencePreviewSchema,
  portalDiligenceRequestInputSchema,
  type Action,
  type PortalDiligenceView,
} from '@imbc/contracts';
import { ActorDenied, actorTransaction, lockActor, notFound, isUuid } from '../../common/actor-transaction.js';
import { policyForTransaction } from '../../common/policy.js';
import { AuditService } from '../../common/audit.service.js';
import { ProblemException, parseOrThrow } from '../../common/problem.js';
import { PG_POOL, type Database } from '../../database/database.module.js';
import type { QueueDb } from '../../database/transaction.js';
import { QUEUE } from '../../infra/infra.module.js';
import type { AuthUser } from '../auth/auth.types.js';
import { inquiryStore } from '../operator-requests/thread-store.js';
import { queueThreadNotice } from '../operator-requests/thread-notice.js';
import { diligenceCompanyFacts, reportPersonnelChecks, sanitizeDiligenceReport } from './portal-diligence-projection.js';
const id = (v: string) => {
  if (!isUuid(v)) throw notFound();
  return v;
};
const conflict = () => new ProblemException(409, 'diligence_conflict', 'Обновите проверку или состояние задачи');
const fieldTime = (f: ReturnType<typeof sql>) => sql`to_char(${f} at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const roles = {
  operator: 'operator',
  observer: 'observer',
  administrator: 'imbc',
  expert: 'imbc',
  director: 'imbc',
} as const;
const viewQuery = z.strictObject({ reportId: z.uuid().optional() });
const queueQuery = z.strictObject({
  task: z.uuid().optional(),
  status: z.enum(['pending', 'completed']).default('pending'),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(2000000).default(0),
});
const reportDto = sql`r.projection || jsonb_build_object('id',r.id,'checkedAt',r.checked_on)`;
const taskDto = (internal: boolean) =>
  sql`jsonb_build_object('id',t.id,'threadId',t.thread_id,'status',case when t.completed_at is null then 'pending' else 'completed' end,'createdAt',t.requested_at,'completedAt',t.completed_at,'reportId',${internal ? sql`t.report_id` : sql`null`})`;
/** IMBC staff read every profile, also one outside the catalogue projection. */
const staffReader = (role: string) => role === 'expert' || role === 'director' || role === 'administrator';
/**
 * Who reads the risk level and the four tabs of a published report. IMBC-09 kept them for IMBC staff; delta v1.4
 * (owner decisions 30.11.2026): the administrator, then the operator and the observer read them too, as in the
 * approved design (`showDueDiligence`, roles-matrix 28.11). The operator and the observer still reach only a profile
 * of their visible catalogue projection (OPR-01: a red profile is not there); the manufacturer has no access at all.
 */
const fullReader = (role: string) => staffReader(role) || role === 'operator' || role === 'observer';
type Source = {
  id: string;
  bin: string;
  name: string;
  checked: string | null;
  enhanced: boolean | null;
  version: string | null;
};
@Injectable()
export class PortalDiligenceService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    private readonly audit: AuditService,
    @Inject(QUEUE) private readonly boss: PgBoss,
  ) {}
  private work<T>(
    a: AuthUser,
    act: Action,
    ip: string | null,
    path: string,
    fn: (tx: Database, q: QueueDb) => Promise<T>,
  ) {
    return actorTransaction(this.pool, this.audit, a, { action: act, route: path, ip }, async (tx, q) => {
      const u = (
        await tx.execute<{ role: string; org: string; ot: string }>(
          sql`select u.role,u.organization_id org,o.type ot from user_accounts u join organizations o on o.id=u.organization_id where u.id=${a.id} and u.state='active' for share of o`,
        )
      ).rows[0];
      if (
        !u ||
        !(a.role in roles) ||
        a.role !== u.role ||
        a.organizationId !== u.org ||
        u.ot !== a.organizationType ||
        roles[a.role as keyof typeof roles] !== u.ot
      )
        throw new ActorDenied();
      return fn(tx, q);
    });
  }
  private async profile(tx: Database, a: AuthUser, pid: string) {
    const staff = staffReader(a.role);
    if (a.role === 'operator' || a.role === 'observer')
      await lockActor(tx, a.id, undefined, 'catalog.search', 'a_register');
    else if (a.role === 'administrator') await lockActor(tx, a.id, undefined, 'external_checks.read', 'c_imbc');
    else if (staff) await lockActor(tx, a.id, undefined, 'imbc_records.read', 'c_imbc');
    const p = (
      await tx.execute<Source>(sql`select p.id,o.bin,coalesce(nullif(c.name_ru,''),o.name) name,d.checked_on::text checked,
 case when d.profile_id is not null then d.enhanced='done' end enhanced,${fieldTime(sql`d.updated_at`)} version
 from manufacturer_profile p join organizations o on o.id=p.organization_id and o.type='manufacturer'
 left join catalog_visible c on c.profile_id=p.id left join due_diligence_record d on d.profile_id=p.id and d.organization_id=o.id
 where p.id=${pid} and (${staff}::boolean or(c.profile_id is not null and catalog_projection_current(c.profile_id))) for share of p,o`)
    ).rows[0];
    if (!p || !p.bin || !/^\d{12}$/.test(p.bin)) throw notFound();
    return p;
  }
  private async task(tx: Database, taskId: string, internal: boolean) {
    const v = (
      await tx.execute<{ v: unknown }>(
        sql`select ${taskDto(internal)} v from portal_diligence_task t where t.id=${taskId}`,
      )
    ).rows[0];
    if (!v) throw notFound();
    return portalDiligenceRequestSchema.parse(v.v);
  }
  private async replay(tx: Database, a: AuthUser, key: string, input: unknown) {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended('portal-dd:'||${a.id}::text||':'||${key}::text,0))`,
    );
    const sha = (await tx.execute<{ v: string }>(sql`select request_record_hash(${JSON.stringify(input)}::jsonb) v`))
      .rows[0]!.v;
    const prev = (
      await tx.execute<{ sha: string; task: string | null; report: string | null }>(
        sql`select input_sha sha,task_id task,report_id report from portal_diligence_command where actor=${a.id} and key=${key}`,
      )
    ).rows[0];
    if (prev && prev.sha !== sha) throw conflict();
    return { prev, sha };
  }
  private async record(
    tx: Database,
    a: AuthUser,
    key: string,
    hash: string,
    task: string | null,
    report: string | null,
  ) {
    await tx.execute(
      sql`insert into portal_diligence_command(actor,key,input_sha,task_id,report_id)values(${a.id},${key},${hash},${task},${report})`,
    );
  }
  async read(a: AuthUser, pid: string, params: unknown, ip: string | null, withStaffChecks = false) {
    id(pid);
    const { reportId } = parseOrThrow(viewQuery, params);
    return this.work(a, 'portal_diligence.read_summary', ip, '/v1/profiles/:id/portal-diligence', async (tx) => {
      const p = await this.profile(tx, a, pid),
        full = fullReader(a.role);
      if (reportId && !full) throw new ActorDenied();
      let report: PortalDiligenceView['report'] = null;
      let reports: PortalDiligenceView['reports'] = [];
      if (full) {
        reports = (
          await tx.execute<{ id: string; checkedAt: string }>(
            sql`select id,checked_on::text "checkedAt" from portal_diligence_report where profile_id=${pid} and bin=${p.bin} order by checked_on desc,published_at desc,id desc`,
          )
        ).rows;
        const wanted = reportId ?? reports[0]?.id;
        if (wanted) {
          const found = (
            await tx.execute<{ v: unknown }>(
              sql`select ${reportDto} v from portal_diligence_report r where r.id=${wanted} and r.profile_id=${pid} and r.bin=${p.bin}`,
            )
          ).rows[0];
          if (!found) throw notFound();
          report = portalDiligenceReportSchema.parse(found.v);
          if (withStaffChecks && (a.role === 'expert' || a.role === 'director') &&
              (await policyForTransaction(tx)).can(a.role, 'imbc_records.read', 'c_imbc') === 'all')
            report = {...report, staffChecks: await reportPersonnelChecks(tx, wanted, pid, p.bin)};
        }
      }
      const current =
        a.role === 'operator'
          ? (
              await tx.execute<{ v: unknown }>(
                sql`select ${taskDto(false)} v from portal_diligence_task t where t.profile_id=${pid} and t.organization_id=${a.organizationId} order by t.requested_at desc,t.id desc limit 1`,
              )
            ).rows[0]
          : undefined;
      const request = current ? portalDiligenceRequestSchema.parse(current.v) : null;
      const policy = await policyForTransaction(tx);
      const write = a.role === 'expert' && !!policy.can('expert', 'imbc_records.edit', 'c_imbc');
      return portalDiligenceViewSchema.parse({
        profileId: pid,
        access: full ? 'report' : 'summary',
        checkedAt: p.checked,
        enhanced: p.enhanced,
        reports,
        report,
        request,
        canRequest: a.role === 'operator' && !!policy.can('operator', 'inquiry.write') && request?.status !== 'pending',
        publication: {
          sourceVersion: write ? p.version : null,
          canPublish: write && !!p.version,
        },
      });
    });
  }
  async tasks(a: AuthUser, params: unknown, ip: string | null) {
    const q = parseOrThrow(queueQuery, params);
    return this.work(a, 'imbc_records.edit', ip, '/v1/portal-diligence/tasks', async (tx) => {
      if (a.role !== 'expert') throw new ActorDenied();
      const cond = q.status === 'pending' ? sql`t.completed_at is null` : sql`t.completed_at is not null`;
      const found = (
        await tx.execute<{ v: unknown }>(
          sql`with matching as materialized(select (${taskDto(true)}||jsonb_build_object('profileId',p.id,'companyName',o.name,'bin',t.bin,'subject',th.item->>'subject','authorName',th.item->>'authorName','organizationName',th.item->>'counterpartyName','eligibleReportIds',case when t.completed_at is not null then '[]'::jsonb else (select coalesce(jsonb_agg(r.id order by r.published_at desc,r.id desc),'[]') from portal_diligence_report r where r.profile_id=t.profile_id and r.bin=t.bin and r.source_at>=t.requested_at and r.published_at>=t.requested_at and r.checked_on>=(t.requested_at at time zone 'Asia/Almaty')::date and not exists(select 1 from portal_diligence_task earlier where earlier.report_id=r.id)) end)) item,t.requested_at,t.id from portal_diligence_task t join manufacturer_profile p on p.id=t.profile_id join organizations o on o.id=p.organization_id left join lateral(select ir.item from portal_inquiry_rows(${a.id},${a.organizationId},t.thread_id) ir limit 1) th on true where ${cond} and ${q.task?sql`t.id=${q.task}::uuid`:sql`true`}),page as(select * from matching order by requested_at,id limit ${q.limit} offset ${q.offset}) select jsonb_build_object('total',(select count(*)from matching),'items',(select coalesce(jsonb_agg(item order by requested_at,id),'[]') from page)) v`,
        )
      ).rows[0];
      return portalDiligenceTasksSchema.parse(found!.v);
    });
  }
  async request(a: AuthUser, pid: string, input: unknown, k: unknown, ip: string | null) {
    id(pid);
    const p = parseOrThrow(portalDiligenceRequestInputSchema, input),
      key = parseOrThrow(z.uuid(), k);
    return this.work(a, 'inquiry.write', ip, '/v1/profiles/:id/portal-diligence/requests', async (tx, q) => {
      if (a.role !== 'operator') throw new ActorDenied();
      const profile = await this.profile(tx, a, pid);
      const { prev, sha } = await this.replay(tx, a, key, { op: 'request', pid, p });
      if (prev?.task) return this.task(tx, prev.task, false);
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended('dd-task:'||${a.organizationId}::text||':'||${pid}::text,0))`,
      );
      if (
        (
          await tx.execute(
            sql`select id from portal_diligence_task where profile_id=${pid} and organization_id=${a.organizationId} and completed_at is null`,
          )
        ).rowCount
      )
        throw conflict();
      const thread = await inquiryStore.create(
        tx,
        a,
        {
          counterparty: 'imbc',
          profileId: pid,
          subject: p.subject,
          body: p.body,
          attachmentIds: p.attachmentIds,
          anonymous: false,
        },
        randomUUID(),
        (e) => queueThreadNotice(tx, q, this.boss, a, e),
      );
      const t = (
        await tx.execute<{ id: string }>(
          sql`insert into portal_diligence_task(thread_id,profile_id,bin,organization_id,requested_by) values(${thread.thread.id},${pid},${profile.bin},${a.organizationId},${a.id})returning id`,
        )
      ).rows[0]!;
      await this.record(tx, a, key, sha, t.id, null);
      await this.audit.record(
        {
          action: 'diligence.requested',
          userId: a.id,
          organizationId: a.organizationId,
          objectType: 'diligence_task',
          objectId: t.id,
          outcome: 'ok',
          ip,
          diff: { threadId: thread.thread.id },
        },
        tx,
      );
      return this.task(tx, t.id, false);
    });
  }
  /**
   * The version publishing would store, built from the canonical source and the Adata Main facts only. The values are
   * never typed by a person (owner 06.12.2026). Reads only stored receipts: no provider call, no Adata quota.
   */
  private async build(tx: Database, pid: string, bin: string) {
    const source = (
      await tx.execute<{
        version: string;
        checkedAt: string;
        risk: string;
        evidence: unknown;
        evaluation: unknown;
        attempt: string | null;
      }>(
        sql`select ${fieldTime(sql`d.updated_at`)} version,d.checked_on::text "checkedAt",d.result::text risk,s.evidence,s.evaluation,s.attempt_id attempt from due_diligence_record d left join diligence_source_snapshot s on s.id=d.source_snapshot_id and s.profile_id=d.profile_id and s.normalized_state='received' where d.profile_id=${pid} for share of d`,
      )
    ).rows[0];
    const facts = source ? await diligenceCompanyFacts(tx, pid, bin, source.attempt) : undefined;
    return { source, facts };
  }
  async preview(a: AuthUser, pid: string, ip: string | null) {
    id(pid);
    return this.work(a, 'imbc_records.edit', ip, '/v1/profiles/:id/portal-diligence/preview', async (tx) => {
      if (a.role !== 'expert') throw new ActorDenied();
      const profile = await this.profile(tx, a, pid);
      const { source, facts } = await this.build(tx, pid, profile.bin);
      if (!source) throw notFound();
      const { id: _, ...report } = sanitizeDiligenceReport(
        { ...source, id: randomUUID(), companyName: profile.name, bin: profile.bin },
        facts,
      );
      return portalDiligencePreviewSchema.parse({ sourceVersion: source.version, report });
    });
  }
  async publish(a: AuthUser, pid: string, input: unknown, k: unknown, ip: string | null) {
    id(pid);
    // Owner 06.12.2026: the report has no values typed by hand. An older client sending `manual` gets an exact reason.
    if (input !== null && typeof input === 'object' && !Array.isArray(input) && Object.hasOwn(input, 'manual'))
      throw new ProblemException(
        422,
        'diligence_manual_not_accepted',
        'Отчёт формируется только из данных Adata: ручные значения не принимаются',
      );
    const p = parseOrThrow(portalDiligencePublicationSchema, input),
      key = parseOrThrow(z.uuid(), k);
    return this.work(a, 'imbc_records.edit', ip, '/v1/profiles/:id/portal-diligence/reports', async (tx) => {
      if (a.role !== 'expert') throw new ActorDenied();
      const profile = await this.profile(tx, a, pid);
      const { prev, sha } = await this.replay(tx, a, key, { op: 'publish', pid, p });
      const receipt = async (rid: string) =>
        portalDiligenceReportSchema.parse(
          (
            await tx.execute<{ v: unknown }>(
              sql`select ${reportDto} v from portal_diligence_report r where r.id=${rid} and r.profile_id=${pid}`,
            )
          ).rows[0]?.v,
        );
      if (prev?.report) return receipt(prev.report);
      const { source, facts } = await this.build(tx, pid, profile.bin);
      if (!source || source.version !== p.expectedSourceVersion) throw conflict();
      const published = sanitizeDiligenceReport(
        { ...source, id: randomUUID(), companyName: profile.name, bin: profile.bin },
        facts,
      );
      const { id: reportId, checkedAt, ...projection } = published;
      const digest = (
        await tx.execute<{ sha: string }>(sql`select request_record_hash(${JSON.stringify(projection)}::jsonb) sha`)
      ).rows[0]!.sha;
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('dd-publish:'||${pid}::text,0))`);
      let pk = (
        await tx.execute<{ id: string }>(
          sql`select id from portal_diligence_report where profile_id=${pid} and source_at=${source.version}::timestamptz and content_sha=${digest}`,
        )
      ).rows[0]?.id;
      if (!pk) {
        pk = reportId;
        await tx.execute(
          sql`insert into portal_diligence_report(id,profile_id,bin,checked_on,source_at,published_by,projection,content_sha) values(${pk},${pid},${profile.bin},${checkedAt},${source.version}::timestamptz,${a.id},${JSON.stringify(projection)}::jsonb,${digest})`,
        );
        await this.audit.record(
          {
            action: 'diligence.report_published',
            userId: a.id,
            organizationId: a.organizationId,
            objectType: 'diligence_report',
            objectId: pk,
            outcome: 'ok',
            ip,
            diff: { profileId: pid },
          },
          tx,
        );
      }
      await this.record(tx, a, key, sha, null, pk);
      return receipt(pk);
    });
  }
  async complete(a: AuthUser, tid: string, input: unknown, k: unknown, ip: string | null) {
    id(tid);
    const p = parseOrThrow(portalDiligenceCompletionSchema, input),
      key = parseOrThrow(z.uuid(), k);
    return this.work(a, 'imbc_records.edit', ip, '/v1/portal-diligence/tasks/:id/complete', async (tx, q) => {
      if (a.role !== 'expert') throw new ActorDenied();
      await lockActor(tx, a.id, undefined, 'inquiry.write');
      const { prev, sha } = await this.replay(tx, a, key, { op: 'complete', tid, p });
      if (prev?.task) return this.task(tx, prev.task, true);
      // A report fulfils one task only. Serialize two different organizations choosing the same publication.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('dd-report-use:'||${p.reportId}::text,0))`);
      const t = (
        await tx.execute<{ thread: string; profile: string; ready: boolean }>(
          sql`select t.thread_id thread,t.profile_id profile,t.completed_at is null and exists(select 1 from portal_diligence_report r where r.id=${p.reportId} and r.profile_id=t.profile_id and r.bin=t.bin and r.source_at>=t.requested_at and r.published_at>=t.requested_at and r.checked_on>=(t.requested_at at time zone 'Asia/Almaty')::date and not exists(select 1 from portal_diligence_task earlier where earlier.report_id=r.id)) ready from portal_diligence_task t where t.id=${tid} for no key update of t`,
        )
      ).rows[0];
      if (!t) throw notFound();
      await checkAssignedWork(tx,a,'due_diligence',tid);
      if (!t.ready) throw conflict();
      await inquiryStore.append(tx, a, t.thread, { body: p.body, attachmentIds: [] }, randomUUID(), undefined, (e) =>
        queueThreadNotice(tx, q, this.boss, a, e),
      );
      await tx.execute(
        sql`update portal_diligence_task set report_id=${p.reportId},resolved_by=${a.id},completed_at=clock_timestamp() where id=${tid}`,
      );
      await this.record(tx, a, key, sha, tid, null);
      await this.audit.record(
        {
          action: 'diligence.request_completed',
          userId: a.id,
          organizationId: a.organizationId,
          objectType: 'diligence_task',
          objectId: tid,
          outcome: 'ok',
          ip,
          diff: { threadId: t.thread, reportId: p.reportId },
        },
        tx,
      );
      return this.task(tx, tid, true);
    });
  }
}
