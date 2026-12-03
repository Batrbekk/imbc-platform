import { Inject, Injectable } from '@nestjs/common';
import type pg from 'pg';
import { sql } from 'drizzle-orm';
import {
  smeTaskKindSchema,
  smeTaskListQuerySchema,
  smeTaskSurveyResultSchema,
  smeTaskActionSchema,
  smeAssignTaskSchema,
} from '@imbc/contracts';
import { PG_POOL, type Database } from '../../database/database.module.js';
import { AuditService } from '../../common/audit.service.js';
import { isUuid, notFound } from '../../common/actor-transaction.js';
import { ProblemException, parseOrThrow } from '../../common/problem.js';
import { runReviewAction } from '../reviews/review-scope.js';
import type { AuthUser } from '../auth/auth.types.js';
import { conflict, eventRef, forbidden, taskDetail, taskList, taskOverview } from './sme-task-store.js';

const source = (raw: string, id: string) => {
  if (!isUuid(id) || !smeTaskKindSchema.safeParse(raw).success) throw notFound();
  return smeTaskKindSchema.parse(raw);
};
type Role = 'expert' | 'administrator';
@Injectable()
export class SmeTasksService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    private readonly audit: AuditService,
  ) {}
  private work<T>(
    a: AuthUser,
    role: Role,
    route: string,
    ip: string | null,
    run: (tx: Database) => Promise<T>,
    targetId?: string,
    read = false,
  ) {
    return runReviewAction(
      this.pool,
      this.audit,
      a,
      { role, action: role === 'expert' ? 'review.take' : 'review.assign', route, ip, targetId, read },
      run,
    );
  }
  // P1-12: the SME overview reads `overview` and the nav count `tasks` at once; both held the actor row
  // FOR NO KEY UPDATE, so the heavier one made the other exceed lock_timeout (2 s) — 503 `busy`. Reads share it.
  list(a: AuthUser, role: Role, params: unknown, ip: string | null) {
    const q = parseOrThrow(smeTaskListQuerySchema, params);
    return this.work(a, role, 'v1/sme/tasks', ip, (tx) => taskList(tx, a, q), undefined, true);
  }
  overview(a: AuthUser, ip: string | null) {
    return this.work(a, 'expert', 'v1/sme/overview', ip, (tx) => taskOverview(tx, a), undefined, true);
  }
  detail(a: AuthUser, role: Role, raw: string, id: string, ip: string | null) {
    const kind = source(raw, id);
    return this.work(a, role, 'v1/sme/tasks/:kind/:id', ip, (tx) => taskDetail(tx, a, kind, id), undefined, true);
  }
  change(
    a: AuthUser,
    raw: string,
    id: string,
    action: 'claim' | 'release' | 'assign' | 'complete',
    input: unknown,
    ip: string | null,
  ) {
    const kind = source(raw, id);
    const p =
      action === 'assign'
        ? parseOrThrow(smeAssignTaskSchema, input)
        : action === 'complete'
          ? parseOrThrow(smeTaskSurveyResultSchema, input)
          : parseOrThrow(smeTaskActionSchema, input);
    const owner = action === 'release' ? null : 'expertId' in p ? String(p.expertId) : a.id,
      // REV-01: пустой комментарий назначения — `null` (sme_task_event_comment_ck допускает только null или 1…2000 знаков).
      note = 'comment' in p && typeof p.comment === 'string' && p.comment ? p.comment : null;
    return this.work(
      a,
      action === 'assign' ? 'administrator' : 'expert',
      'v1/sme/tasks/:kind/:id/' + action,
      ip,
      async (tx) => {
        const profile = kind === 'initial_profile' || kind === 'profile_changes';
        if (profile) {
          // Use the identical profile-before-assignment order as ReviewAssignmentService and the workbench.
          const locked = (
            await tx.execute(
              sql`select p.id from manufacturer_profile p join review_assignment ra on ra.profile_id=p.id and ra.organization_id=p.organization_id where ra.id=${id}::uuid for no key update of p`,
            )
          ).rows[0];
          if (!locked) throw notFound();
          await tx.execute(sql`select id from review_assignment where id=${id}::uuid for update`);
        } else if (kind === 'agar_assessment')
          await tx.execute(sql`select id from agar_cdp_record where id=${id}::uuid for no key update`);
        else if (kind === 'due_diligence')
          await tx.execute(sql`select id from portal_diligence_task where id=${id}::uuid for no key update`);
        else await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('sme-survey:'||${id}::text,0))`);
        const data = await taskDetail(tx, a, kind, id),
          before = data.task;
        if (before.revision !== p.expectedRevision || before.closedAt) throw conflict();
        if (action === 'claim' && before.owner !== null) throw conflict();
        if ((action === 'release' || action === 'complete') && before.owner?.id !== a.id) throw forbidden();
        if (action === 'assign') {
          if (owner === before.owner?.id) throw conflict();
          const ok = (
            await tx.execute(
              sql`select u.id from user_accounts u join organizations o on o.id=u.organization_id where u.id=${owner}::uuid and u.role='expert' and u.state='active' and o.type='imbc' and u.organization_id=${a.organizationId}::uuid for share of u,o`,
            )
          ).rows[0];
          if (!ok)
            throw new ProblemException(400, 'review_expert_unavailable', 'Выберите действующего специалиста IMBC.');
        }
        let resultId: string | null = null;
        if (action === 'complete') {
          if (kind !== 'site_inspection' || !('resultId' in p)) throw notFound();
          resultId = String(p.resultId);
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtextextended('sme-survey-result:'||${resultId}::text,0))`,
          );
          if (!(await taskDetail(tx, a, kind, id)).surveyResults.some((r) => r.id === resultId)) throw conflict();
        }
        if (profile) {
          await tx.execute(
            sql`select set_config('imbc.sme_actor',${a.id},true),set_config('imbc.sme_note',${note ?? ''},true)`,
          );
          await tx.execute(
            sql`update review_assignment set expert_id=${owner}::uuid,assigned_by=case when ${owner}::uuid is null then null else ${a.id}::uuid end,assigned_at=case when ${owner}::uuid is not null then greatest(clock_timestamp(),received_at) end where id=${id}::uuid`,
          );
          await tx.execute(
            sql`update manufacturer_profile set assigned_expert_id=${owner}::uuid,updated_at=clock_timestamp() where id=${before.profileId}::uuid`,
          );
        } else {
          await tx.execute(
            sql`insert into sme_task_event(${eventRef(kind)},action,actor_id,previous_owner_id,owner_id,comment,survey_result_id,occurred_at)values(${id}::uuid,${action},${a.id}::uuid,${before.owner?.id ?? null}::uuid,${owner}::uuid,${note},${resultId}::uuid,clock_timestamp())`,
          );
        }
        const after = await taskDetail(tx, a, kind, id);
        await this.audit.record(
          {
            userId: a.id,
            organizationId: a.organizationId,
            action: 'sme_task.' + action,
            objectType: 'sme_task',
            objectId: id,
            diff: { kind, previousOwnerId: before.owner?.id ?? null, ownerId: owner, revision: after.task.revision },
            ip,
          },
          tx,
        );
        return after;
      },
      action === 'assign' ? (owner ?? undefined) : undefined,
    );
  }
}
