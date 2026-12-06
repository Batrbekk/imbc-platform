import { plannedSurveyView, inspectionHistory, savePlannedSite, selectPlannedSite } from './survey-planned.js';
import { fieldView, lockField, finishField } from './survey-field-store.js';
import { verifiedSurveyReceipt } from './survey-receipt.js';
import { parseSurveyInput } from './survey-parse.js';
import { assertAssessmentWriter, saveSurveyAssessment, withSurveyAssessments } from './survey-assessment.js';
import { createHash, randomUUID } from 'node:crypto';
import {
  siteSurveyCreateSchema,
  siteSurveyUpdateSchema,
  siteSurveyIdempotencyKeySchema,
  siteSurveyListQuerySchema,
  siteSurveyListReadSchema,
  siteSurveyRecordViewSchema,
  siteSurveyHistoryQuerySchema,
  siteSurveyHistorySchema,
  smeSurveyFieldInputSchema,
  smePlannedSurveyInputSchema,
  type SmePlannedSurveyInput,
  type SmeSurveyFieldInput,
  type SiteSurveyCreate,
  type SiteSurveyRecordView,
  type SiteSurveyListRead,
  type SiteSurveyHistory,
} from '@imbc/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { isUuid, notFound } from '../../common/actor-transaction.js';
import { AuditService } from '../../common/audit.service.js';
import { ProblemException } from '../../common/problem.js';
import { parseResponse } from '../../common/response.js';
import { PG_POOL, type Database } from '../../database/database.module.js';
import type { AuthUser } from '../auth/auth.types.js';
import { profileSurveyTier } from './effective-survey.js';
import { selectedTierSql } from '../profiles/profile-tier.js';
import { captureSurveyReport } from './survey-report.js';
import { runSurveyAction, type SurveyScope } from './survey-scope.js';
import {
  lockedSurveyRecord,
  normalizeSurveyRecord,
  surveyClock,
  surveyViews,
  surveySummary,
  type SurveyStoredRecord,
} from './survey-store.js';
import {
  replaceSurveyRecord,
  SITE_SURVEY_PUBLICATION,
  type SurveyPublication,
  type SurveyMutationHook,
} from './survey-operation.js';

const ROUTE = 'v1/profiles/:profileId/site-surveys';
const conflict = () => new ProblemException(409, 'conflict', 'Ключ операции уже использован для другого обследования.');
const changed = () => new ProblemException(409, 'conflict', 'Обследование изменилось. Обновите запись.');
const canonical = (body: SiteSurveyCreate) => ({
  ...body,
  reportFileId: body.reportFileId.toLowerCase(),
});
const fieldRecord = (f: SmePlannedSurveyInput) => ({
  visitStartedOn: f.visitStartedOn,
  visitEndedOn: f.visitEndedOn,
  result: f.result,
  expiresOn: f.expiresOn,
  comment: f.comment,
  reportFileId: f.reportFileId?.toLowerCase() ?? null,
});
type FieldOrigin =
  { kind: 'requested'; requestId: string; f: SmeSurveyFieldInput } | { kind: 'planned'; f: SmePlannedSurveyInput };
export const surveyCreateFingerprint = (body: SiteSurveyCreate) =>
  createHash('sha256')
    .update(
      JSON.stringify({
        visitStartedOn: body.visitStartedOn,
        visitEndedOn: body.visitEndedOn,
        result: body.result,
        expiresOn: body.expiresOn,
        comment: body.comment,
        reportFileId: body.reportFileId.toLowerCase(),
      }),
    )
    .digest('hex');

@Injectable()
export class SiteSurveyService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    private readonly audit: AuditService,
    @Inject(SITE_SURVEY_PUBLICATION)
    private readonly publication: SurveyPublication,
  ) {}
  list(actor: AuthUser, profileId: string, query: unknown, ip: string | null = null): Promise<SiteSurveyListRead> {
    const filter = parseSurveyInput(siteSurveyListQuerySchema, query);
    return runSurveyAction(
      this.pool,
      this.audit,
      actor,
      { mode: 'staff_read', profileId, route: ROUTE, ip },
      async (tx, _queueDb, scope) => {
        const payload = (
          await tx.execute<{
            records: SurveyStoredRecord[];
            total: string;
          }>(sql`
        with filtered as(select * from site_survey_record where profile_id=${scope!.profileId} and organization_id=${scope!.organizationId}),
        page as(select * from filtered order by visit_started_on desc,recorded_at desc,id desc limit ${filter.limit} offset ${filter.offset})
        select coalesce((select jsonb_agg(to_jsonb(p) order by visit_started_on desc,recorded_at desc,id desc) from page p),'[]'::jsonb) as records,
          (select count(*) from filtered)::text as total`)
        ).rows[0]!;
        const summary = await surveySummary(tx, scope!);
        const selected = (await tx.execute<{ tier: string | null }>(sql`select ${selectedTierSql(sql`${scope!.profileId}::uuid`)}::text as tier`)).rows[0]?.tier;
        return parseResponse(
          siteSurveyListReadSchema,
          {
            ...scope,
            summary,
            tier: profileSurveyTier(scope!.profileStatus === 'verified', summary.siteSurveyed,
              selected === 'tier_3' ? 3 : selected === 'tier_2' ? 2 : selected === 'tier_1' ? 1 : null),
            canEdit: actor.role === 'expert',
            items: await withSurveyAssessments(tx, actor, await surveyViews(tx, scope!, payload.records)),
            total: Number(payload.total),
            ...filter,
          },
          'обследования',
        );
      },
    );
  }
  read(actor: AuthUser, profileId: string, recordId: string, ip: string | null = null): Promise<SiteSurveyRecordView> {
    if (!isUuid(recordId)) throw notFound();
    return runSurveyAction(
      this.pool,
      this.audit,
      actor,
      { mode: 'staff_read', profileId, route: ROUTE + '/:recordId', ip },
      async (tx, _queueDb, scope) => {
        const row = await lockedSurveyRecord(tx, scope!, recordId);
        if (!row) throw notFound();
        return (await withSurveyAssessments(tx, actor, await surveyViews(tx, scope!, [row])))[0]!;
      },
    );
  }
  field(actor: AuthUser, profileId: string, requestId: string, ip: string | null) {
    return runSurveyAction(
      this.pool,
      this.audit,
      actor,
      { mode: 'staff_read', profileId, route: ROUTE + '/requests/:requestId/field', ip },
      (tx, _q, scope) => fieldView(tx, actor, scope!, requestId),
    );
  }
  planned(actor: AuthUser, profileId: string, ip: string | null) {
    return runSurveyAction(
      this.pool,
      this.audit,
      actor,
      { mode: 'staff_edit', profileId, route: ROUTE + '/planned', ip },
      (tx, _q, scope) => plannedSurveyView(tx, scope!),
    );
  }
  fieldHistory(actor: AuthUser, profileId: string, raw: unknown, ip: string | null) {
    const page = parseSurveyInput(siteSurveyListQuerySchema, raw);
    return runSurveyAction(
      this.pool,
      this.audit,
      actor,
      { mode: 'staff_read', profileId, route: ROUTE + '/field-history', ip },
      (tx, _q, scope) => inspectionHistory(tx, scope!, page),
    );
  }
  recordPlanned(actor: AuthUser, profileId: string, raw: unknown, key: unknown, ip: string | null) {
    const f = parseSurveyInput(smePlannedSurveyInputSchema, raw);
    return this.createCaptured(actor, profileId, fieldRecord(f), key, ip, undefined, { kind: 'planned', f });
  }
  recordField(actor: AuthUser, profileId: string, requestId: string, raw: unknown, key: unknown, ip: string | null) {
    const f = parseSurveyInput(smeSurveyFieldInputSchema, raw);
    return this.createCaptured(actor, profileId, fieldRecord(f), key, ip, undefined, {
      kind: 'requested',
      requestId,
      f,
    });
  }
  create(
    actor: AuthUser,
    profileId: string,
    body: unknown,
    idempotency: unknown,
    ip: string | null = null,
    hook?: SurveyMutationHook,
  ) {
    return this.createCaptured(
      actor,
      profileId,
      canonical(parseSurveyInput(siteSurveyCreateSchema, body)),
      idempotency,
      ip,
      hook,
    );
  }
  private createCaptured(
    actor: AuthUser,
    profileId: string,
    input: Omit<SiteSurveyCreate, 'reportFileId'> & { reportFileId: string | null },
    idempotency: unknown,
    ip: string | null,
    hook?: SurveyMutationHook,
    origin?: FieldOrigin,
  ): Promise<SiteSurveyRecordView> {
    const key = parseSurveyInput(siteSurveyIdempotencyKeySchema, idempotency).toLowerCase();
    const field = origin?.kind === 'requested' ? origin : undefined,
      planned = origin?.kind === 'planned' ? origin.f : undefined;
    // «Оценка IMBC» (B12): входит в отпечаток, только когда задана, — отпечатки прежних запросов не меняются.
    const assessment = origin?.f.assessmentPercent ?? null,
      scored = assessment === null ? [] : [{ assessmentPercent: assessment }];
    const fingerprint = field
      ? createHash('sha256')
          .update(
            JSON.stringify([
              'sme-survey-field:v1',
              field.requestId,
              field.f.expectedRevision,
              field.f.site.siteId,
              field.f.site.revisionId,
              input,
              ...scored,
            ]),
          )
          .digest('hex')
      : planned
        ? createHash('sha256')
            .update(JSON.stringify(['planned-site-inspection:v1', planned.site.siteId, planned.site.revisionId, input, ...scored]))
            .digest('hex')
        : surveyCreateFingerprint({ ...input, reportFileId: input.reportFileId! });
    return runSurveyAction(
      this.pool,
      this.audit,
      actor,
      {
        mode: 'staff_edit',
        profileId,
        route: field ? ROUTE + '/requests/:requestId/field' : planned ? ROUTE + '/planned' : ROUTE,
        ip,
      },
      async (tx, _queueDb, scope) => {
        const replay = await this.replayCreate(tx, scope!, actor.id, key, fingerprint);
        if (field) await lockField(tx, actor, scope!, field.requestId, field.f, replay?.id);
        if (planned) await selectPlannedSite(tx, scope!, planned, replay?.id);
        if (assessment !== null) await assertAssessmentWriter(tx, actor);
        if (replay) return replay;
        const observation = await this.publication.observeBeforeMutation(tx, scope!);
        const at = await surveyClock(tx, null);
        const version = await captureSurveyReport(tx, scope!, input.reportFileId, null);
        if (!version && ((!field && !planned) || input.result === 'yes'))
          throw new ProblemException(
            400,
            'site_survey_report_required',
            'Для положительного результата требуется подписанный PDF.',
          );
        if (
          (field || planned) &&
          version &&
          !(
            await tx.execute(
              sql`select id from file_version where id=${version}::uuid and detected_media_type='application/pdf'`,
            )
          ).rows[0]
        )
          throw new ProblemException(400, 'site_survey_report_required', 'Приложите подписанный PDF.');
        const after = await normalizeSurveyRecord(tx, {
          id: randomUUID(),
          profile_id: scope!.profileId,
          organization_id: scope!.organizationId,
          visit_started_on: input.visitStartedOn,
          visit_ended_on: input.visitEndedOn,
          result: input.result,
          file_object_id: input.reportFileId,
          file_version_id: version,
          expires_on: input.expiresOn,
          comment: input.comment,
          source: 'expert',
          recorded_by: actor.id,
          recorded_at: at,
          updated_at: at,
        });
        const receipt = (await surveyViews(tx, scope!, [after]))[0]!;
        await replaceSurveyRecord(tx, {
          actorId: actor.id,
          ip,
          before: null,
          after,
          beforeView: null,
          afterView: receipt,
          idempotencyKey: key,
          requestFingerprint: fingerprint,
          hook,
        });
        if (planned) await savePlannedSite(tx, scope!, after.id, planned.site);
        if (field) await finishField(tx, this.audit, actor, scope!, field.requestId, after.id, field.f.site, ip);
        if (assessment !== null) await saveSurveyAssessment(tx, this.audit, actor, scope!, after.id, assessment, ip);
        await this.publication.refreshAfterMutation(tx, scope!, observation);
        await hook?.('projection', tx);
        return receipt;
      },
    );
  }
  update(
    actor: AuthUser,
    profileId: string,
    recordId: string,
    body: unknown,
    ip: string | null = null,
    hook?: SurveyMutationHook,
  ): Promise<SiteSurveyRecordView> {
    if (!isUuid(recordId)) throw notFound();
    const input = parseSurveyInput(siteSurveyUpdateSchema, body);
    return runSurveyAction(
      this.pool,
      this.audit,
      actor,
      { mode: 'staff_edit', profileId, route: ROUTE + '/:recordId', ip },
      async (tx, _queueDb, scope) => {
        const before = await lockedSurveyRecord(tx, scope!, recordId);
        if (!before) throw notFound();
        const matches = (
          await tx.execute<{ matches: boolean }>(
            sql`select ${before.updated_at}::timestamptz=${input.expectedUpdatedAt}::timestamptz as matches`,
          )
        ).rows[0]!.matches;
        if (!matches) throw changed();
        const observation = await this.publication.observeBeforeMutation(tx, scope!);
        const beforeView = (await surveyViews(tx, scope!, [before]))[0]!;
        const fileId = input.reportFileId?.toLowerCase() ?? null;
        // Before site-bound inspections existed, all expert records had to keep their signed attachment.
        const available = (
          await tx.execute<{ present: boolean }>(
            sql`select to_regclass('public.sme_inspection_site') is not null as present`,
          )
        ).rows[0]!.present;
        const plannedAvailable = (
          await tx.execute<{ ok: boolean }>(
            sql`select to_regclass('public.sme_planned_inspection_site') is not null as ok`,
          )
        ).rows[0]!.ok;
        const linked =
          (plannedAvailable &&
            !!(await tx.execute(sql`select 1 from sme_planned_inspection_site where result_id=${recordId}::uuid`)).rows
              .length) ||
          (available &&
            (
              await tx.execute(
                sql`select 1 from sme_inspection_site where result_id=${recordId}::uuid and kind='result'`,
              )
            ).rows.length === 1);
        if (linked) {
          const today = (
            await tx.execute<{ v: string }>(sql`select (clock_timestamp() at time zone 'Asia/Almaty')::date::text v`)
          ).rows[0]!.v;
          if (
            input.visitStartedOn > today ||
            (input.visitEndedOn && input.visitEndedOn > today) ||
            (input.expiresOn && input.expiresOn < (input.visitEndedOn ?? input.visitStartedOn))
          )
            throw new ProblemException(400, 'invalid_request', 'Проверьте дату обследования и срок его действия.');
        }
        const retainedUnsigned =
          linked &&
          before.result === 'no' &&
          before.file_object_id === null &&
          input.result === 'no' &&
          fileId === null;
        const version = retainedUnsigned ? null : await captureSurveyReport(tx, scope!, fileId, before);
        if (
          linked &&
          version &&
          !(
            await tx.execute(
              sql`select 1 from file_version where id=${version}::uuid and detected_media_type='application/pdf'`,
            )
          ).rows.length
        )
          throw new ProblemException(400, 'site_survey_report_required', 'Приложите подписанный PDF.');
        const after = await normalizeSurveyRecord(tx, {
          ...before,
          visit_started_on: input.visitStartedOn,
          visit_ended_on: input.visitEndedOn,
          result: input.result,
          expires_on: input.expiresOn,
          comment: input.comment,
          file_object_id: fileId,
          file_version_id: version,
          updated_at: await surveyClock(tx, before),
        });
        const receipt = (await surveyViews(tx, scope!, [after]))[0]!;
        await replaceSurveyRecord(tx, {
          actorId: actor.id,
          ip,
          before,
          after,
          beforeView,
          afterView: receipt,
          idempotencyKey: null,
          requestFingerprint: null,
          hook,
        });
        await this.publication.refreshAfterMutation(tx, scope!, observation);
        await hook?.('projection', tx);
        return receipt;
      },
    );
  }
  history(
    actor: AuthUser,
    profileId: string,
    recordId: string,
    query: unknown,
    ip: string | null = null,
  ): Promise<SiteSurveyHistory> {
    if (!isUuid(recordId)) throw notFound();
    const filter = parseSurveyInput(siteSurveyHistoryQuerySchema, query);
    return runSurveyAction(
      this.pool,
      this.audit,
      actor,
      {
        mode: 'staff_read',
        profileId,
        route: ROUTE + '/:recordId/history',
        ip,
      },
      async (tx, _queueDb, scope) => {
        if (!(await lockedSurveyRecord(tx, scope!, recordId))) throw notFound();
        if (
          filter.beforeId &&
          !(
            await tx.execute(sql`select a.id from site_survey_operation op join audit_entries a on a.id=op.audit_entry_id
        where a.id=${filter.beforeId} and op.survey_record_id=${recordId} and op.profile_id=${scope!.profileId} and op.organization_id=${scope!.organizationId}`)
          ).rows.length
        )
          throw notFound();
        const rows = (
          await tx.execute<{
            id: string;
            at: string;
            action: string;
            actorName: string | null;
            viewContractVersion: number;
            valid: boolean;
            diff: {
              before: SurveyStoredRecord | null;
              after: SurveyStoredRecord;
              beforeView: unknown;
              afterView: unknown;
            };
          }>(sql`
        select a.id,to_char(a.at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at,a.action,actor.full_name as "actorName",a.diff,
          op.view_contract_version as "viewContractVersion",
          a.diff->>'operationId'=op.id::text and a.diff#>>'{actor,id}'=op.actor_id::text
          and encode(sha256(convert_to((a.diff->'after')::text,'UTF8')),'hex')=op.after_record_hash
          and (case when a.diff->'before'='null'::jsonb then op.before_record_hash is null else
            encode(sha256(convert_to((a.diff->'before')::text,'UTF8')),'hex')=op.before_record_hash end) as valid
        from site_survey_operation op join audit_entries a on a.id=op.audit_entry_id
        left join user_accounts actor on actor.id=a.user_id
        where op.survey_record_id=${recordId} and op.profile_id=${scope!.profileId} and op.organization_id=${scope!.organizationId}
          and a.object_type='site_survey_record' and a.object_id=op.survey_record_id::text and a.organization_id=op.organization_id
          and a.user_id=op.actor_id and a.action=op.action and a.outcome='ok'
        ${filter.beforeId ? sql`and (a.at,a.id)<(select at,id from audit_entries where id=${filter.beforeId})` : sql``}
        order by a.at desc,a.id desc limit ${filter.limit + 1}`)
        ).rows;
        const page = rows.slice(0, filter.limit);
        const items = [];
        for (const row of page) {
          if (!row.valid) throw new Error('Survey history has no exact sealed audit');
          items.push({
            id: row.id,
            at: row.at,
            action: row.action,
            actorName: row.actorName,
            before:
              row.diff.before === null
                ? null
                : await verifiedSurveyReceipt(
                    tx,
                    scope!,
                    row.viewContractVersion,
                    row.diff.before,
                    row.diff.beforeView,
                  ),
            after: await verifiedSurveyReceipt(tx, scope!, row.viewContractVersion, row.diff.after, row.diff.afterView),
          });
        }
        return parseResponse(
          siteSurveyHistorySchema,
          {
            items,
            nextCursor: rows.length > filter.limit ? page.at(-1)!.id : null,
          },
          'история обследования',
        );
      },
    );
  }
  private async replayCreate(
    tx: Database,
    scope: SurveyScope,
    actorId: string,
    key: string,
    fingerprint: string,
  ): Promise<SiteSurveyRecordView | null> {
    const row = (
      await tx.execute<{
        profileId: string;
        organizationId: string;
        fingerprint: string;
        action: string;
        recordId: string;
        recordedAt: string;
        updatedAt: string;
        valid: boolean;
        viewContractVersion: number;
        diff: { after: SurveyStoredRecord; afterView: unknown };
      }>(sql`
      select op.profile_id as "profileId",op.organization_id as "organizationId",op.request_fingerprint as fingerprint,op.action,op.survey_record_id as "recordId",op.view_contract_version as "viewContractVersion",a.diff,
        to_char((a.diff#>>'{after,recorded_at}')::timestamptz at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "recordedAt",
        to_char((a.diff#>>'{after,updated_at}')::timestamptz at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "updatedAt",
        a.user_id=op.actor_id and a.action=op.action and a.organization_id=op.organization_id and a.outcome='ok'
        and a.object_type='site_survey_record' and a.object_id=op.survey_record_id::text
        and a.diff->>'operationId'=op.id::text and a.diff#>>'{actor,id}'=op.actor_id::text
        and a.diff->>'requestFingerprint'=op.request_fingerprint
        and a.diff#>>'{after,id}'=op.survey_record_id::text
        and a.diff#>>'{after,profile_id}'=op.profile_id::text
        and a.diff#>>'{after,organization_id}'=op.organization_id::text
        and a.diff->'before'='null'::jsonb and op.before_record_hash is null
        and encode(sha256(convert_to((a.diff->'after')::text,'UTF8')),'hex')=op.after_record_hash as valid
      from site_survey_operation op left join audit_entries a on a.id=op.audit_entry_id
      where op.actor_id=${actorId} and op.idempotency_key=${key}
        `)
    ).rows[0];
    if (!row) return null;
    if (
      row.action !== 'site_survey.created' ||
      row.profileId !== scope.profileId ||
      row.organizationId !== scope.organizationId ||
      row.fingerprint !== fingerprint
    )
      throw conflict();
    if (!row.valid) throw new Error('Survey creation replay has no exact sealed audit');
    return verifiedSurveyReceipt(tx, scope, row.viewContractVersion, row.diff.after, row.diff.afterView);
  }
}
