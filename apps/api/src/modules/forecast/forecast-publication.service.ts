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

export const forecastResolutionStatement =
  'imbc_forecast_resolution_reviewed_v1' as const;
export const forecastPublicationStatement =
  'imbc_forecast_edition_reviewed_v1' as const;
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const nextRow = z.number().int().min(1).max(1048576);
const sourceRow = z.number().int().min(2).max(1048576);
const content = z.string().trim().min(1).max(32767);
const exactQuantity = z
  .string()
  .trim()
  .max(1000)
  .regex(/^[+-]?(?:[0-9]+(?:[.][0-9]*)?|[.][0-9]+)(?:[eE][+-]?[0-9]+)?$/);
const line = z.strictObject({
  sourceId: content.nullable(),
  kpvedCode: content.nullable(),
  kpvedName: content.nullable(),
  kpvedEntryId: z.uuid().nullable(),
  tnVedCode: z
    .string()
    .trim()
    .regex(/^[0-9]{1,10}$/),
  commodityId: z.uuid(),
  subcommodityId: z.uuid(),
  description: content,
  unitId: z.uuid(),
  totalQuantity: exactQuantity,
});
const decisionScope = {
  rowNumber: sourceRow,
  operationKey: z.uuid(),
  reason: z.string().trim().min(1).max(1000),
  statement: z.literal(forecastResolutionStatement),
};
const decisionInput = z.discriminatedUnion('kind', [
  z.strictObject({ ...decisionScope, kind: z.literal('withhold') }),
  z.strictObject({ ...decisionScope, kind: z.literal('correct'), line }),
  z.strictObject({
    ...decisionScope,
    kind: z.literal('accept_negative'),
    line,
  }),
]);
const publicationInput = z.strictObject({
  operationKey: z.uuid(),
  expectedCurrentVersionId: z.uuid().nullable(),
  reviewedScopeSha256: sha256,
  statement: z.literal(forecastPublicationStatement),
});
const pageInput = z.strictObject({
  kind: z.enum(['eligible', 'issues']),
  afterRow: nextRow.default(1),
  size: z.number().int().min(1).max(100).default(50),
});
const kind = z.enum(['withhold', 'correct', 'accept_negative']);
const count = z.number().int().nonnegative();
const editionScope = {
  versionId: z.uuid(),
  scopeSha256: sha256,
  horizonEndYear: z.number().int().min(1000).max(9999),
  sourceRows: count,
  eligibleRows: count,
  correctedRows: count,
  withheldRows: count,
  unresolvedRows: count,
  excludedRows: count,
};
const localeLabels = z.partialRecord(z.enum(['kk', 'ru', 'en']), z.string());
const label = z.strictObject({
  dictionary: z.string(),
  code: z.string(),
  parent: z.uuid().nullable(),
  names: localeLabels,
});
const preview = z.strictObject({
  ...editionScope,
  expectedCurrentVersionId: z.uuid().nullable(),
  classificationLabels: z.record(z.uuid(), label),
});
const publication = z.strictObject({
  ...editionScope,
  previousVersionId: z.uuid().nullable(),
  publishedBy: z.uuid(),
  publishedAt: z.string(),
  replayed: z.boolean(),
});
const decision = z.strictObject({
  decisionId: z.uuid(),
  versionId: z.uuid(),
  rowNumber: sourceRow,
  kind,
  decidedBy: z.uuid(),
  decidedAt: z.string(),
  replayed: z.boolean(),
});
const issuePage = z.array(
  z.strictObject({
    rowNumber: sourceRow,
    decision: kind.nullable(),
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
const eligiblePage = z.array(
  line.extend({
    rowNumber: sourceRow,
    // PostgreSQL can expand a valid source exponent when it prints a numeric.
    totalQuantity: z
      .string()
      .max(4000)
      .regex(/^-?[0-9]+(?:[.][0-9]+)?$/),
  }),
);
const denial = () =>
  new ProblemException(403, 'forbidden', 'Нет прав на публикацию прогноза.');
const problems = {
  PFP01: [
    409,
    'forecast_draft_unavailable',
    'Черновик прогноза недоступен для редактирования.',
  ],
  PFP02: [
    409,
    'forecast_legacy_preparation_required',
    'У черновика нет подтверждения подготовки.',
  ],
  PFP03: [
    409,
    'forecast_issue_row_unavailable',
    'Строка не требует решения или решение уже принято.',
  ],
  PFP04: [
    400,
    'forecast_resolution_invalid',
    'Проверьте решения, исходные значения и справочники.',
  ],
  PFP05: [
    409,
    'forecast_edition_changed',
    'Состав черновика или текущий выпуск изменился. Повторите проверку.',
  ],
  PFP06: [
    409,
    'forecast_edition_not_publishable',
    'Черновик не готов к публикации.',
  ],
  PFP07: [
    409,
    'forecast_edition_operation_reused',
    'Ключ уже использован для другой операции.',
  ],
  '42883': [
    503,
    'forecast_publication_unavailable',
    'Публикация прогноза пока недоступна.',
  ],
} as const;

/** Internal IMBC publication boundary; manufacturer reads and HTTP surfaces are separate. */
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
          (await policyForTransaction(tx)).can(
            'administrator',
            'forecast.manage',
            'f_forecast',
          ) !== 'all'
        )
          throw denial();
        // Building the exact scope hashes a large edition, while lock acquisition remains bounded.
        if (extended)
          await tx.execute(sql`set local statement_timeout = '60s'`);
        return (await tx.execute<{ value: unknown }>(statement)).rows[0]?.value;
      });
    } catch (error) {
      if (lockWaitExceeded(error)) throw busy();
      const dbError = databaseErrorSummary(error);
      const state = dbError?.sqlState;
      if (
        state === '42501' ||
        (error instanceof ProblemException && error.code === 'forbidden')
      ) {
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
          this.logger.error(
            databaseErrorSummary(auditError) ??
              'Forecast edition denial audit failed',
          );
        }
        throw denial();
      }
      if (
        state === '23514' &&
        dbError?.constraint === 'forecast_line_dictionary'
      )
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

  async reviewRows(
    actor: AuthUser,
    id: string,
    input: unknown,
    ip: string | null = null,
  ) {
    const version = parseOrThrow(z.uuid(), id);
    const page = parseOrThrow(pageInput, input);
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
      ? { kind: page.kind, rows: issuePage.parse(result) }
      : { kind: page.kind, rows: eligiblePage.parse(result) };
  }

  async decideRow(
    actor: AuthUser,
    id: string,
    input: unknown,
    ip: string | null = null,
  ) {
    const version = parseOrThrow(z.uuid(), id);
    const choice = parseOrThrow(decisionInput, input);
    const payload =
      choice.kind === 'withhold' ? null : JSON.stringify(choice.line);
    return decision.parse(
      await this.run(
        actor,
        'decide',
        ip,
        sql`
      select public.forecast_decide_row(${actor.id}::uuid,${actor.organizationId}::uuid,${version}::uuid,${choice.rowNumber},
        ${choice.operationKey}::uuid,${choice.kind},${choice.reason},${choice.statement},${payload}::jsonb,${ip}::inet) as value
    `,
      ),
    );
  }

  async preview(actor: AuthUser, id: string, ip: string | null = null) {
    const version = parseOrThrow(z.uuid(), id);
    return preview.parse(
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

  async publish(
    actor: AuthUser,
    id: string,
    input: unknown,
    ip: string | null = null,
  ) {
    const version = parseOrThrow(z.uuid(), id);
    const approval = parseOrThrow(publicationInput, input);
    return publication.parse(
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
