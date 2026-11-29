import {
  forecastAdminVersionDetailSchema,
  forecastAdminVersionPageSchema,
  forecastCorrectionEvidenceMaterialSchema,
  forecastCorrectionOptionsMaterialSchema,
  forecastEditionPreviewSchema,
  forecastEditionPublicationReceiptSchema,
  forecastEligibleReviewLineSchema,
  forecastPublishEditionSchema,
  forecastReviewPageSchema,
  forecastRowDecisionReceiptSchema,
  forecastRowDecisionSchema,
  forecastVersionIdSchema,
  type ForecastCorrectionChoice,
  type ForecastCorrectionOptionKind,
} from '@imbc/contracts';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import type pg from 'pg';
import { z } from 'zod';
import { busy } from '../../common/actor-transaction.js';
import { AuditService } from '../../common/audit.service.js';
import { policyForTransaction } from '../../common/policy.js';
import { parseOrThrow, ProblemException } from '../../common/problem.js';
import { PG_POOL, type Database } from '../../database/database.module.js';
import { boundLockWaits, lockWaitExceeded } from '../../database/lock-waits.js';
import { databaseErrorSummary } from '../../database/pg-errors.js';
import { withQueueTransaction } from '../../database/transaction.js';
import type { AuthUser } from '../auth/auth.types.js';

// Retained for existing internal QA and callers; the browser contract lives in @imbc/contracts.
export { forecastPublicationStatement, forecastResolutionStatement } from '@imbc/contracts';
const issuePage = z.array(
  z.strictObject({
    rowNumber: forecastEligibleReviewLineSchema.shape.rowNumber,
    decision: forecastRowDecisionReceiptSchema.shape.kind.nullable(),
    issues: z.array(
      z.strictObject({
        field: z.string().nullable(),
        problem: z.string(),
        sourceValues: z.record(z.string(), z.unknown()).nullable(),
        resolvedAt: z.string().nullable(),
      }),
    ),
  }),
);
const eligiblePage = z.array(forecastEligibleReviewLineSchema);
function nativeResult<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value);
  if (!result.success)
    throw new ProblemException(503, 'forecast_publication_unavailable', 'Публикация прогноза пока недоступна.');
  return result.data;
}
const denial = () => new ProblemException(403, 'forbidden', 'Нет прав на публикацию прогноза.');
const problems = {
  PFP01: [409, 'forecast_draft_unavailable', 'Черновик прогноза недоступен для редактирования.'],
  PFP02: [409, 'forecast_legacy_preparation_required', 'У черновика нет подтверждения подготовки.'],
  PFP03: [409, 'forecast_issue_row_unavailable', 'Строка не требует решения или решение уже принято.'],
  PFP04: [400, 'forecast_resolution_invalid', 'Проверьте решения, исходные значения и справочники.'],
  PFP05: [409, 'forecast_edition_changed', 'Состав черновика или текущий выпуск изменился. Повторите проверку.'],
  PFP06: [409, 'forecast_edition_not_publishable', 'Черновик не готов к публикации.'],
  PFP07: [409, 'forecast_edition_operation_reused', 'Ключ уже использован для другой операции.'],
  PFP08: [404, 'forecast_version_not_found', 'Версия прогноза не найдена.'],
  PFP09: [409, 'forecast_correction_cursor_changed', 'Варианты изменились. Повторите поиск.'],
  PFP10: [409, 'forecast_correction_kpved_confirmation_required', 'Выберите замену или подтвердите удаление исходного КП ВЭД.'],
  '42883': [503, 'forecast_publication_unavailable', 'Публикация прогноза пока недоступна.'],
} as const;

/** Authoritative IMBC publication boundary; manufacturer reads do not use this service. */
@Injectable()
export class ForecastPublicationService {
  private readonly logger = new Logger(ForecastPublicationService.name);
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    private readonly audit: AuditService,
  ) {}

  private async run(
    actor: AuthUser,
    action: string,
    ip: string | null,
    statement: SQL,
    extended = false,
  ): Promise<unknown> {
    try {
      return await withQueueTransaction(this.pool, async (tx: Database) => {
        await tx.execute(sql`set transaction isolation level read committed`);
        await boundLockWaits(tx);
        if (
          actor.role !== 'administrator' ||
          actor.organizationType !== 'imbc' ||
          (await policyForTransaction(tx)).can('administrator', 'forecast.manage', 'f_forecast') !== 'all'
        )
          throw denial();
        // Older installations use this endpoint. Modern publication additionally pins the
        // edition revision and each registered commodity PDF under the same database lock.
        if (action === 'publish' && (await tx.execute<{installed:boolean}>(sql`select to_regclass('public.portal_forecast_release') is not null installed`)).rows[0]?.installed) {
          // The legacy SQL writer is revoked after 0090. Its active-account check must
          // still run before returning the new publication requirement to a stale session.
          const active = await tx.execute(sql`select a.id from public.user_accounts a
            join public.organizations o on o.id=a.organization_id
            where a.id=${actor.id} and a.organization_id=${actor.organizationId}
              and a.state='active' and a.role='administrator' and o.type='imbc' for share of a,o`);
          if (!active.rows.length) throw denial();
          throw new ProblemException(409, 'forecast_documents_required', 'Публикация требует проверки привязанных PDF.');
        }
        // Building the exact scope hashes a large edition, while lock acquisition remains bounded.
        if (extended) await tx.execute(sql`set local statement_timeout = '60s'`);
        return (await tx.execute<{ value: unknown }>(statement)).rows[0]?.value;
      });
    } catch (error) {
      if (lockWaitExceeded(error)) throw busy();
      const dbError = databaseErrorSummary(error);
      const state = dbError?.sqlState;
      if (state === '42501' || (error instanceof ProblemException && error.code === 'forbidden')) {
        try {
          await this.audit.record({
            userId: actor.id,
            organizationId: actor.organizationId,
            action: 'forecast.manage',
            objectType: 'route',
            objectId: `forecast.edition.${action}`,
            outcome: 'denied',
            ip,
          });
        } catch (auditError) {
          this.logger.error(databaseErrorSummary(auditError) ?? 'Forecast edition denial audit failed');
        }
        throw denial();
      }
      if (state === '23514' && dbError?.constraint === 'forecast_line_dictionary')
        throw new ProblemException(
          400,
          'forecast_resolution_invalid',
          'Выберите действующее согласованное значение справочника.',
        );
      const match = state && problems[state as keyof typeof problems];
      if (match) throw new ProblemException(match[0], match[1], match[2]);
      throw error;
    }
  }

  async reviewRows(actor: AuthUser, id: string, input: unknown, ip: string | null = null) {
    const version = parseOrThrow(forecastVersionIdSchema, id);
    const page = parseOrThrow(forecastReviewPageSchema, input);
    const result = await this.run(
      actor,
      'rows',
      ip,
      sql`
      select public.forecast_review_rows(${actor.id}::uuid,${actor.organizationId}::uuid,${version}::uuid,
        ${page.afterRow},${page.size},${page.kind === 'issues'}) as value
    `,
    );
    return page.kind === 'issues'
      ? { kind: page.kind, rows: nativeResult(issuePage, result) }
      : { kind: page.kind, rows: nativeResult(eligiblePage, result) };
  }

  async decideRow(actor: AuthUser, id: string, input: unknown, ip: string | null = null, confirmedClearKpved?: boolean) {
    const version = parseOrThrow(forecastVersionIdSchema, id);
    const choice = parseOrThrow(forecastRowDecisionSchema, input);
    const payload = choice.kind === 'withhold' ? null : JSON.stringify(choice.line);
    return nativeResult(
      forecastRowDecisionReceiptSchema,
      await this.run(
        actor,
        'decide',
        ip,
        choice.kind === 'correct' && confirmedClearKpved !== undefined ? sql`
      select public.forecast_admin_decide_correction(${actor.id}::uuid,${actor.organizationId}::uuid,${version}::uuid,
        ${choice.rowNumber},${choice.operationKey}::uuid,${choice.reason},${choice.statement},${payload}::jsonb,
        ${confirmedClearKpved}::boolean,${ip}::inet) as value
    ` : sql`
      select public.forecast_decide_row(${actor.id}::uuid,${actor.organizationId}::uuid,${version}::uuid,${choice.rowNumber},
        ${choice.operationKey}::uuid,${choice.kind},${choice.reason},${choice.statement},${payload}::jsonb,${ip}::inet) as value
    `,
      ),
    );
  }

  async preview(actor: AuthUser, id: string, ip: string | null = null) {
    const version = parseOrThrow(forecastVersionIdSchema, id);
    return nativeResult(
      forecastEditionPreviewSchema,
      await this.run(
        actor,
        'preview',
        ip,
        sql`
      select public.forecast_preview_edition(${actor.id}::uuid,${actor.organizationId}::uuid,${version}::uuid) as value
    `,
        true,
      ),
    );
  }

  async listVersions(actor: AuthUser, before: string | undefined, size: number, ip: string | null = null) {
    return nativeResult(
      forecastAdminVersionPageSchema,
      await this.run(actor, 'versions', ip, sql`
        select public.forecast_admin_versions(${actor.id}::uuid, ${actor.organizationId}::uuid,
          ${before ?? null}::uuid, ${size}::integer) as value
      `),
    );
  }

  async versionDetail(actor: AuthUser, versionId: string, ip: string | null = null) {
    return nativeResult(
      forecastAdminVersionDetailSchema,
      await this.run(actor, 'version', ip, sql`
        select public.forecast_admin_version_detail(${actor.id}::uuid, ${actor.organizationId}::uuid,
          ${versionId}::uuid) as value
      `, true),
    );
  }

  async correctionEvidence(actor: AuthUser, versionId: string, rowNumber: number, ip: string | null = null,
    selection?: readonly ForecastCorrectionChoice[]) {
    return nativeResult(forecastCorrectionEvidenceMaterialSchema,
      await this.run(actor, 'correction.evidence', ip, sql`
        select public.forecast_admin_correction_evidence(${actor.id}::uuid, ${actor.organizationId}::uuid,
          ${versionId}::uuid, ${rowNumber}::integer, ${selection ? JSON.stringify(selection) : null}::jsonb) as value
      `));
  }

  async correctionOptions(actor: AuthUser, versionId: string, input: {
    kind: ForecastCorrectionOptionKind; parent?: string; q?: string; after?: string;
  }, ip: string | null = null) {
    return nativeResult(forecastCorrectionOptionsMaterialSchema,
      await this.run(actor, 'correction.options', ip, sql`
        select public.forecast_admin_correction_options(${actor.id}::uuid, ${actor.organizationId}::uuid,
          ${versionId}::uuid, ${input.kind}, ${input.parent ?? null}::uuid, ${input.q ?? ''}, ${input.after ?? null}::text) as value
      `));
  }

  async publish(actor: AuthUser, id: string, input: unknown, ip: string | null = null) {
    const version = parseOrThrow(forecastVersionIdSchema, id);
    const approval = parseOrThrow(forecastPublishEditionSchema, input);
    return nativeResult(
      forecastEditionPublicationReceiptSchema,
      await this.run(
        actor,
        'publish',
        ip,
        sql`
      select public.forecast_publish_edition(${actor.id}::uuid,${actor.organizationId}::uuid,${version}::uuid,${approval.operationKey}::uuid,
        ${approval.expectedCurrentVersionId}::uuid,${approval.reviewedScopeSha256},${approval.statement},${ip}::inet) as value
    `,
        true,
      ),
    );
  }
}
