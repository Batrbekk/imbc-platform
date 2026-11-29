import { readAgarField, mapAssessmentStatus, needsAssessment } from './sme-agar-field.js';
import { taskDetail } from '../sme-tasks/sme-task-store.js';
import { checkAssignedWork } from '../sme-tasks/sme-task-lock.js';
import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import {
  agarCdpExpertCreateSchema,
  agarCdpUpdateSchema,
  smeAgarDecisionInputSchema,
  agarCdpIdempotencyKeySchema,
  agarCdpListQuerySchema,
  agarCdpListSchema,
  agarCdpHistoryQuerySchema,
  agarCdpHistorySchema,
  ownAgarCdpStatusListSchema,
  ownAgarAssessmentStatusListSchema,
  type AgarCdpRecordView,
} from '@imbc/contracts';
import { isUuid } from '../../common/actor-transaction.js';
import { AuditService } from '../../common/audit.service.js';
import { ProblemException, parseOrThrow } from '../../common/problem.js';
import { parseResponse } from '../../common/response.js';
import { PG_POOL, type Database } from '../../database/database.module.js';
import type { AuthUser } from '../auth/auth.types.js';
import { runAgarAction, runAgarOwnStatusAction, agarNotFound, type AgarScope } from './agar-cdp-scope.js';
import {
  agarClock,
  agarViews,
  captureAgarReport,
  lockedAgarRecord,
  normalizeAgarRow,
  type AgarNativeRow,
} from './agar-cdp-store.js';
import { replaceAgarRecord, type AgarMutationHook } from './agar-cdp-operation.js';
import { refreshAgarFileCapabilities, sealedAgarView } from './agar-cdp-receipt.js';
import { agarProductOptions } from './agar-cdp-products.js';

/** Root supplies the real exact-Verified tier3 transaction writer; there is deliberately no default provider. */
export const AGAR_CDP_PROJECTION = Symbol('AGAR_CDP_PROJECTION');
export interface AgarCdpProjection {
  refresh(tx: Database, scope: AgarScope, before: AgarNativeRow | null, after: AgarNativeRow): Promise<void>;
}
const ROUTE = '/v1/profiles/:profileId/agar-cdp';
const conflict = () =>
  new ProblemException(409, 'conflict', 'Запись изменилась или ключ операции уже использован. Обновите запись.');
const percent = (v: string | null) =>
  v === null ? null : v.split('.')[0] + '.' + (v.split('.')[1] ?? '').padEnd(2, '0');
const fingerprint = (kind: string, profile: string, id: string | null, input: unknown) =>
  createHash('sha256')
    .update(JSON.stringify({ kind, profile: profile.toLowerCase(), id: id?.toLowerCase() ?? null, input }))
    .digest('hex');

@Injectable()
export class AgarCdpService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    private readonly audit: AuditService,
    @Inject(AGAR_CDP_PROJECTION) private readonly projection: AgarCdpProjection,
  ) {}
  protected async mutationHook(_phase: Parameters<AgarMutationHook>[0], _tx: Database): Promise<void> {}
  private run<T>(
    actor: AuthUser,
    p: string,
    edit: boolean,
    route: string,
    ip: string | null,
    work: (tx: Database, scope: AgarScope) => Promise<T>,
  ) {
    return runAgarAction(this.pool, this.audit, actor, { profileId: p, edit, route, ip }, work);
  }
  list(actor: AuthUser, p: string, query: unknown, ip: string | null = null) {
    return this.run(actor, p, false, ROUTE, ip, async (tx, scope) => {
      const page = parseOrThrow(agarCdpListQuerySchema, query);
      const result = (
        await tx.execute<{ records: AgarNativeRow[]; total: number }>(sql`
   with records as(select * from agar_cdp_record where profile_id=${scope.profileId} and organization_id=${scope.organizationId}
    ${page.productLineIdentityId ? sql`and product_line_identity_id=${page.productLineIdentityId.toLowerCase()}` : sql``}),
   page as(select * from records order by created_at desc,id desc limit ${page.limit} offset ${page.offset})
   select (select count(*)::int from records) as total,coalesce((select jsonb_agg(agar_cdp_native_row(to_jsonb(r)) order by created_at desc,id desc) from page r),'[]'::jsonb) as records`)
      ).rows[0]!;
      return parseResponse(
        agarCdpListSchema,
        {
          ...scope,
          items: await refreshAgarFileCapabilities(tx, scope, await agarViews(tx, scope, result.records), actor),
          total: result.total,
          offset: page.offset,
          limit: page.limit,
        },
        'записи AGAR/CDP',
      );
    });
  }
  productOptions(actor: AuthUser, p: string, query: unknown, ip: string | null = null) {
    return this.run(actor, p, false, ROUTE + '/product-options', ip, (tx, scope) =>
      agarProductOptions(tx, scope, query),
    );
  }
  read(actor: AuthUser, p: string, id: string, ip: string | null = null): Promise<AgarCdpRecordView> {
    return this.run(actor, p, false, ROUTE + '/:recordId', ip, async (tx, scope) => {
      if (!isUuid(id)) throw agarNotFound();
      const row = await lockedAgarRecord(tx, scope, id);
      if (!row) throw agarNotFound();
      return (await refreshAgarFileCapabilities(tx, scope, await agarViews(tx, scope, [row]), actor))[0]!;
    });
  }
  create(
    actor: AuthUser,
    p: string,
    body: unknown,
    idempotency: unknown,
    ip: string | null = null,
  ): Promise<AgarCdpRecordView> {
    return this.run(actor, p, true, ROUTE, ip, async (tx, scope) => {
      const parsed = parseOrThrow(agarCdpExpertCreateSchema, body),
        input = {
          ...parsed,
          productLineIdentityId: parsed.productLineIdentityId.toLowerCase(),
          reportFileId: parsed.reportFileId?.toLowerCase() ?? null,
          executionPercent: percent(parsed.executionPercent),
        };
      const key = parseOrThrow(agarCdpIdempotencyKeySchema, idempotency).toLowerCase(),
        hash = fingerprint('create', scope.profileId, null, input);
      const replay = await this.replay(tx, scope, actor.id, key, hash, 'agar_cdp.created', null, actor);
      if (replay) return replay;
      const established = (
        await tx.execute(sql`select i.id from product_line_identity i join product_line l on l.identity_id=i.id and l.organization_id=i.organization_id
    join section_revision r on r.id=l.section_revision_id and r.organization_id=l.organization_id
    join profile_section s on s.id=r.profile_section_id and s.organization_id=r.organization_id and s.kind='products'
    where i.id=${input.productLineIdentityId} and i.profile_id=${scope.profileId} and i.organization_id=${scope.organizationId}
     and s.profile_id=${scope.profileId} for share of i,l,r,s`)
      ).rows[0];
      if (!established) throw agarNotFound();
      if (
        (
          await tx.execute(
            sql`select id from agar_cdp_record where product_line_identity_id=${input.productLineIdentityId}`,
          )
        ).rows.length
      )
        throw new ProblemException(409, 'agar_cdp_record_exists', 'Для этого продукта уже есть запись AGAR/CDP.');
      const at = await agarClock(tx, null),
        version = await captureAgarReport(tx, scope, input.reportFileId, null);
      const after = await normalizeAgarRow(tx, {
        id: randomUUID(),
        profile_id: scope.profileId,
        organization_id: scope.organizationId,
        product_line_identity_id: input.productLineIdentityId,
        kind: 'agar',
        status: input.status,
        execution_percent: input.executionPercent,
        report_file_id: input.reportFileId,
        report_file_version_id: version,
        comment: input.comment,
        requested_by_manufacturer: false,
        recorded_by: actor.id,
        source: 'expert',
        created_at: at,
        updated_at: at,
      });
      return this.replace(tx, scope, actor, ip, null, after, key, hash);
    });
  }
  update(
    actor: AuthUser,
    p: string,
    id: string,
    body: unknown,
    idempotency: unknown,
    ip: string | null = null,
  ): Promise<AgarCdpRecordView> {
    return this.run(actor, p, true, ROUTE + '/:recordId', ip, async (tx, scope) => {
      if (!isUuid(id)) throw agarNotFound();
      const parsed = parseOrThrow(agarCdpUpdateSchema, body),
        input = {
          ...parsed,
          reportFileId: parsed.reportFileId?.toLowerCase() ?? null,
          executionPercent: percent(parsed.executionPercent),
        };
      const key = parseOrThrow(agarCdpIdempotencyKeySchema, idempotency).toLowerCase(),
        hash = fingerprint('update', scope.profileId, id, input);
      const replay = await this.replay(tx, scope, actor.id, key, hash, 'agar_cdp.updated', id, actor);
      if (replay) return replay;
      const before = await lockedAgarRecord(tx, scope, id);
      if (!before) throw agarNotFound();
      await checkAssignedWork(tx, actor, 'agar_assessment', id);
      if (await needsAssessment(tx, actor, id)) throw conflict();
      if (
        !(
          await tx.execute<{ matches: boolean }>(
            sql`select ${before.updated_at}::timestamptz=${input.expectedUpdatedAt}::timestamptz as matches`,
          )
        ).rows[0]!.matches
      )
        throw conflict();
      if (input.status === 'requested' && !before.requested_by_manufacturer)
        throw new ProblemException(400, 'agar_cdp_request_required', 'Нет сохранённого запроса производителя.');
      const version = await captureAgarReport(tx, scope, input.reportFileId, before);
      const after = await normalizeAgarRow(tx, {
        ...before,
        status: input.status,
        execution_percent: input.executionPercent,
        report_file_id: input.reportFileId,
        report_file_version_id: version,
        comment: input.comment,
        updated_at: await agarClock(tx, before),
      });
      return this.replace(tx, scope, actor, ip, before, after, key, hash);
    });
  }

  field(actor: AuthUser, p: string, id: string, ip: string | null = null) {
    if (!isUuid(id)) throw agarNotFound();
    return this.run(actor, p, false, ROUTE + '/:recordId/assessment', ip, (tx, scope) =>
      readAgarField(tx, scope, actor, id),
    );
  }
  decideField(actor: AuthUser, p: string, id: string, body: unknown, keyValue: unknown, ip: string | null = null) {
    if (!isUuid(id)) throw agarNotFound();
    const input = parseOrThrow(smeAgarDecisionInputSchema, body),
      key = parseOrThrow(agarCdpIdempotencyKeySchema, keyValue).toLowerCase();
    return this.run(actor, p, true, ROUTE + '/:recordId/assessment', ip, async (tx, scope) => {
      const before = await lockedAgarRecord(tx, scope, id);
      if (!before) throw agarNotFound();
      const view = await readAgarField(tx, scope, actor, id),
        hash = fingerprint('assessment', scope.profileId, id, input);
      const replay = await this.replay(tx, scope, actor.id, key, hash, 'agar_cdp.updated', id, actor);
      if (replay) {
        if (!view.decision) throw conflict();
        return view;
      }
      const task = (await taskDetail(tx, actor, 'agar_assessment', id)).task;
      if (
        view.decision ||
        task.closedAt ||
        task.status !== 'in_progress' ||
        task.owner?.id !== actor.id ||
        task.profileId !== scope.profileId ||
        task.productId !== before.product_line_identity_id ||
        task.revision !== input.expectedRevision ||
        before.updated_at !== input.expectedUpdatedAt ||
        !view.str ||
        !view.product.current ||
        view.product.productLineId !== input.productLineId ||
        view.str.documentId !== input.documentId
      )
        throw conflict();
      const version = await captureAgarReport(tx, scope, input.reportFileId, before);
      if (
        input.reportFileId &&
        (!version ||
          !(
            await tx.execute(
              sql`select 1 from file_version where id=${version}::uuid and detected_media_type='application/pdf' and storage_verified_at is not null`,
            )
          ).rows.length)
      )
        throw new ProblemException(400, 'invalid_request', 'Для оценки требуется доступный PDF.');
      const after = await normalizeAgarRow(tx, {
        ...before,
        status: mapAssessmentStatus[input.status] ?? before.status,
        report_file_id: input.reportFileId,
        report_file_version_id: version,
        updated_at: await agarClock(tx, before),
      });
      await this.replace(tx, scope, actor, ip, before, after, key, hash, input.status);
      await tx.execute(
        sql`select public.sme_agar_save_decision(${actor.id}::uuid,${actor.organizationId}::uuid,${scope.profileId}::uuid,${id}::uuid,${key}::uuid,${input.productLineId}::uuid,${input.documentId}::uuid,${input.status}::text,${input.plan}::text)`,
      );
      return readAgarField(tx, scope, actor, id);
    });
  }
  private async replace(
    tx: Database,
    scope: AgarScope,
    actor: AuthUser,
    ip: string | null,
    before: AgarNativeRow | null,
    after: AgarNativeRow,
    key: string,
    hash: string,
    assessmentStatus?: string,
  ) {
    const beforeView = before ? (await agarViews(tx, scope, [before]))[0]! : null,
      afterView = (await agarViews(tx, scope, [after]))[0]!;
    await replaceAgarRecord(tx, {
      actorId: actor.id,
      ip,
      before,
      after,
      beforeView,
      afterView,
      idempotencyKey: key,
      fingerprint: hash,
      assessmentStatus,
      hook: (phase, t) => this.mutationHook(phase, t),
    });
    await this.projection.refresh(tx, scope, before, after);
    await this.mutationHook('projection', tx);
    return (await refreshAgarFileCapabilities(tx, scope, [afterView], actor))[0]!;
  }
  history(actor: AuthUser, p: string, id: string, query: unknown, ip: string | null = null) {
    return this.run(actor, p, false, ROUTE + '/:recordId/history', ip, async (tx, scope) => {
      if (!isUuid(id) || !(await lockedAgarRecord(tx, scope, id))) throw agarNotFound();
      const page = parseOrThrow(agarCdpHistoryQuerySchema, query);
      if (
        page.beforeId &&
        !(
          await tx.execute(sql`select id from agar_cdp_operation where audit_entry_id=${page.beforeId}
   and record_id=${id} and profile_id=${scope.profileId} and organization_id=${scope.organizationId}`)
        ).rows.length
      )
        throw agarNotFound();
      const rows = (
        await tx.execute<{
          id: string;
          at: string;
          action: 'agar_cdp.created' | 'agar_cdp.updated' | 'agar_cdp.migrated' | 'agar_cdp.requested';
          actorId: string;
          actorName: string | null;
          before: unknown;
          after: unknown;
          beforeRow: AgarNativeRow | null;
          afterRow: AgarNativeRow;
          valid: boolean;
        }>(sql`
   select a.id,to_char(a.at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at,op.action,op.actor_id as "actorId",actor.full_name as "actorName",
    a.diff->'beforeView' as before,op.response_receipt as after,op.before_record as "beforeRow",op.after_record as "afterRow",
    op.before_record_hash is not distinct from agar_cdp_row_hash(op.before_record)
      and op.after_record_hash=agar_cdp_row_hash(op.after_record) and op.response_hash=agar_cdp_row_hash(op.response_receipt)
      and a.diff->'before' is not distinct from coalesce(op.before_record,'null'::jsonb)
      and a.diff->'after'=op.after_record and a.diff->'afterView'=op.response_receipt
      and a.diff->>'operationId'=op.id::text and a.diff->>'requestFingerprint'=op.request_fingerprint
      and a.user_id=op.actor_id and a.organization_id=op.organization_id and a.action=op.action and a.outcome='ok'
      and a.object_type='agar_cdp_record' and a.object_id=op.record_id::text as valid
    from agar_cdp_operation op join audit_entries a on a.id=op.audit_entry_id
   left join user_accounts actor on actor.id=op.actor_id where op.record_id=${id} and op.profile_id=${scope.profileId} and op.organization_id=${scope.organizationId}
   ${page.beforeId ? sql`and (a.at,a.id)<(select at,id from audit_entries where id=${page.beforeId})` : sql``}
   order by a.at desc,a.id desc limit ${page.limit + 1}`)
      ).rows;
      const selected = rows.slice(0, page.limit),
        originals: AgarCdpRecordView[] = [];
      for (const row of selected) {
        if (row.valid !== true) throw new Error('AGAR history has no exact immutable audit seal');
        if (row.beforeRow === null) {
          if (row.before !== null) throw new Error('AGAR creation history has an unexpected before view');
        } else originals.push(sealedAgarView(scope, row.before, row.beforeRow));
        originals.push(sealedAgarView(scope, row.after, row.afterRow));
      }
      const refreshed = await refreshAgarFileCapabilities(tx, scope, originals, actor);
      let cursor = 0;
      const items = selected.map((row) => ({
        id: row.id,
        at: row.at,
        action: row.action,
        actorId: row.actorId,
        actorName: row.actorName,
        before: row.beforeRow === null ? null : refreshed[cursor++]!,
        after: refreshed[cursor++]!,
      }));
      return parseResponse(
        agarCdpHistorySchema,
        { items, nextCursor: rows.length > page.limit ? items.at(-1)!.id : null },
        'история AGAR/CDP',
      );
    });
  }
  ownStatuses(actor: AuthUser, query: unknown, ip: string | null = null, withAssessment = false) {
    return runAgarOwnStatusAction(this.pool, this.audit, actor, ip, async (tx, scope) => {
      const page = parseOrThrow(agarCdpListQuerySchema.omit({ productLineIdentityId: true }), query);
      const payload = (
        await tx.execute<{ items: unknown[]; total: number }>(sql`
   with records as(select id,product_line_identity_id,kind,status from agar_cdp_record where profile_id=${scope.profileId} and organization_id=${scope.organizationId}),
   page as(select * from records order by id limit ${page.limit} offset ${page.offset})
   select (select count(*)::int from records) as total,coalesce((select jsonb_agg(jsonb_build_object('id',id,
    'productLineIdentityId',product_line_identity_id,'kind',kind,'status',status)
        ${
          withAssessment
            ? sql`||jsonb_build_object('assessmentStatus',(select a.diff->>'assessmentStatus' from agar_cdp_operation o join audit_entries a on a.id=o.audit_entry_id
         where o.record_id=page.id and o.profile_id=${scope.profileId}::uuid and o.organization_id=${scope.organizationId}::uuid
           and (a.diff?'assessmentStatus' or o.before_record->>'status' is distinct from o.after_record->>'status') order by o.recorded_at desc,o.id desc limit 1))`
            : sql``
        } order by id) from page),'[]'::jsonb) as items`)
      ).rows[0]!;
      return parseResponse(
        withAssessment ? ownAgarAssessmentStatusListSchema : ownAgarCdpStatusListSchema,
        { profileId: scope.profileId, ...payload, ...page },
        'свои статусы AGAR/CDP',
      );
    });
  }
  private async replay(
    tx: Database,
    scope: AgarScope,
    actorId: string,
    key: string,
    hash: string,
    action: string,
    id: string | null,
    actor: AuthUser,
  ): Promise<AgarCdpRecordView | null> {
    const op = (
      await tx.execute<{
        recordId: string;
        profileId: string;
        organizationId: string;
        fingerprint: string;
        action: string;
        receipt: unknown;
        afterRow: AgarNativeRow;
        valid: boolean;
      }>(sql`
   select op.record_id as "recordId",op.profile_id as "profileId",op.organization_id as "organizationId",op.request_fingerprint as fingerprint,
    op.action,op.response_receipt as receipt,op.after_record as "afterRow",op.response_hash=agar_cdp_row_hash(op.response_receipt)
    and op.after_record_hash=agar_cdp_row_hash(op.after_record) and a.diff->'after'=op.after_record and a.diff->'afterView'=op.response_receipt
    and a.diff->>'operationId'=op.id::text and a.diff->>'requestFingerprint'=op.request_fingerprint
    and a.user_id=op.actor_id and a.organization_id=op.organization_id and a.object_type='agar_cdp_record' and a.object_id=op.record_id::text
    and a.action=op.action and a.outcome='ok' as valid from agar_cdp_operation op join audit_entries a on a.id=op.audit_entry_id
   where op.actor_id=${actorId} and op.idempotency_key=${key}`)
    ).rows[0];
    if (!op) return null;
    if (
      op.action !== action ||
      op.profileId !== scope.profileId ||
      op.organizationId !== scope.organizationId ||
      op.fingerprint !== hash ||
      (id !== null && op.recordId.toLowerCase() !== id.toLowerCase())
    )
      throw conflict();
    if (!op.valid) throw new Error('AGAR receipt has no exact immutable audit seal');
    const receipt = sealedAgarView(scope, op.receipt, op.afterRow);
    if (receipt.id !== op.recordId) throw new Error('AGAR receipt scope mismatch');
    return (await refreshAgarFileCapabilities(tx, scope, [receipt], actor))[0]!;
  }
}
