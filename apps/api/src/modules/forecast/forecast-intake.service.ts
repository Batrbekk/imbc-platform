import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { z } from 'zod';
import { busy } from '../../common/actor-transaction.js';
import { AuditService } from '../../common/audit.service.js';
import { policyForTransaction } from '../../common/policy.js';
import { parseOrThrow, ProblemException } from '../../common/problem.js';
import { PG_POOL, type Database } from '../../database/database.module.js';
import { boundLockWaits, lockWaitExceeded } from '../../database/lock-waits.js';
import { databaseErrorSummary } from '../../database/pg-errors.js';
import {
  copyTransactionOutcome,
  withQueueTransaction,
} from '../../database/transaction.js';
import type { AuthUser } from '../auth/auth.types.js';
import {
  ForecastWorkbookContractError,
  stageForecastWorkbook,
} from './forecast-workbook.js';
import { InvalidForecastWorkbook } from './workbook-xml.js';

const approvedAlias = z.strictObject({
  source: z.string().trim().min(1).max(32767),
  dictionaryEntryId: z.uuid().transform((id) => id.toLowerCase()),
});
const submission = z.strictObject({
  horizonEndYear: z.number().int().min(1000).max(9999),
  approvedAliases: z.strictObject({
    commodities: z.array(approvedAlias).max(5000),
    subcommodities: z
      .array(
        approvedAlias.extend({
          parentCommodityId: z.uuid().transform((id) => id.toLowerCase()),
        }),
      )
      .max(50000),
    units: z.array(approvedAlias).max(5000),
    kpved: z.array(approvedAlias).max(50000),
  }),
});

// The administrator explicitly confirms all retained workbook text and referenced labels were
// prepared by IMBC and contain no operator, project or brand names (FC-05, FC-10).
export const forecastPreparationStatement =
  'imbc_retained_forecast_prepared_v1' as const;
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const preparation = submission.extend({
  reviewedSourceSha256: digest,
  reviewedReferenceSha256: digest,
  statement: z.literal(forecastPreparationStatement),
});
const intake = submission.extend({
  preparationApprovalId: z.uuid().optional(),
});

type NativeReference = {
  tn_ved_codes: string[];
  reference_sha256: string;
  classification_labels: {
    id: string;
    dictionary: string;
    code: string;
    parent: string | null;
    names: Record<string, string>;
  }[];
};
type NativeApproval = {
  approval_id: string;
  source_sha256: string;
  horizon_end_year: number;
  reference_sha256: string;
  approved_by: string;
  approved_at: Date;
  replayed: boolean;
};

type NativeReceipt = {
  version_id: string;
  source_sha256: string;
  horizon_end_year: number;
  source_rows: number;
  draft_rows: number;
  withheld_rows: number;
  issue_count: number;
  imported_by: string;
  preparation_approval_id: string;
  replayed: boolean;
};
const receipt = (value: NativeReceipt) => ({
  versionId: value.version_id,
  sourceSha256: value.source_sha256,
  horizonEndYear: value.horizon_end_year,
  sourceRows: value.source_rows,
  draftRows: value.draft_rows,
  withheldRows: value.withheld_rows,
  issueCount: value.issue_count,
  importedBy: value.imported_by,
  preparationApprovalId: value.preparation_approval_id,
  replayed: value.replayed,
});
const denied = () =>
  new ProblemException(403, 'forbidden', 'Нет прав на импорт прогноза.');
const sourceByteLimit = 64 * 1024 * 1024;

/** Preserve submitted approval choices, including ambiguous matches; ordering and exact duplicates have no meaning. */
function canonical<
  T extends {
    source: string;
    dictionaryEntryId: string;
    parentCommodityId?: string;
  },
>(aliases: T[]): T[] {
  const unique = new Map(
    aliases.map((value) => [
      JSON.stringify([
        value.source,
        value.dictionaryEntryId,
        value.parentCommodityId,
      ]),
      value,
    ]),
  );
  return [...unique]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, item]) => item);
}

function sourceInput(bytes: Buffer) {
  if (
    !Buffer.isBuffer(bytes) ||
    !bytes.length ||
    bytes.length > sourceByteLimit
  )
    throw new ProblemException(
      400,
      'invalid_forecast_xlsx',
      'Не удалось прочитать книгу прогноза.',
    );
  // Pin a trusted byte snapshot before running authorization or reference checks.
  const source = Buffer.from(bytes);
  return { source, sha: createHash('sha256').update(source).digest('hex') };
}

function referenceInput(
  approvedAliases: z.infer<typeof submission>['approvedAliases'],
) {
  const aliases = {
    commodities: canonical(approvedAliases.commodities),
    subcommodities: canonical(approvedAliases.subcommodities),
    units: canonical(approvedAliases.units),
    kpved: canonical(approvedAliases.kpved),
  };
  const aliasJson = JSON.stringify(aliases);
  if (Buffer.byteLength(aliasJson) > 16 * 1024 * 1024)
    throw new ProblemException(
      400,
      'forecast_reference_invalid',
      'Список согласованных справочных значений слишком большой.',
    );
  return { aliases, aliasJson };
}

function forecastProblem(error: unknown): never {
  if (error instanceof ForecastWorkbookContractError)
    throw new ProblemException(
      400,
      error.code,
      'Таблица прогноза не соответствует утверждённому формату.',
      undefined,
      { fields: error.fields },
    );
  if (error instanceof InvalidForecastWorkbook)
    throw new ProblemException(
      400,
      error.code,
      'Не удалось прочитать книгу прогноза.',
    );
  const pg = databaseErrorSummary(error)?.sqlState;
  if (pg === 'PFI01')
    throw new ProblemException(
      409,
      'forecast_source_already_staged',
      'Книга уже загружена с другими справочными параметрами.',
    );
  if (pg === 'PFI02')
    throw new ProblemException(
      400,
      'forecast_reference_invalid',
      'Нужно актуальное согласованное значение справочника.',
    );
  if (pg === 'PFI03')
    throw new ProblemException(
      409,
      'forecast_reference_changed',
      'Справочные данные изменились. Повторите проверку.',
    );
  if (pg === 'PFI04')
    throw new ProblemException(
      409,
      'forecast_preparation_required',
      'Подтвердите подготовку книги перед загрузкой.',
    );
  if (pg === 'PFI05')
    throw new ProblemException(
      409,
      'forecast_preparation_mismatch',
      'Подтверждение относится к другой книге или другим параметрам.',
    );
  if (pg === 'PFI06')
    throw new ProblemException(
      409,
      'forecast_legacy_preparation_required',
      'У существующего черновика нет записи о подготовке.',
    );
  if (pg === 'PFI07')
    throw new ProblemException(
      400,
      'forecast_preparation_statement_required',
      'Нужно явное подтверждение подготовки книги.',
    );
  if (pg === '42883')
    throw new ProblemException(
      503,
      'forecast_intake_unavailable',
      'Импорт прогноза пока недоступен.',
    );
  throw error;
}

@Injectable()
export class ForecastIntakeService {
  private readonly logger = new Logger(ForecastIntakeService.name);
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    private readonly audit: AuditService,
  ) {}

  private async run<T>(
    actor: AuthUser,
    ip: string | null,
    action: 'review' | 'approve' | 'stage',
    work: (tx: Database) => Promise<T>,
  ) {
    try {
      return await withQueueTransaction(this.pool, async (tx) => {
        // Native reference and receipt reads must see a concurrent writer that committed while waiting.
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
          throw denied();
        // All native operations recheck current authority and hold shared account/organization
        // locks. Intake only reads the actor, so simultaneous submissions by one admin can meet
        // at the source lock without contending for an unnecessary account update lock.
        return work(tx);
      });
    } catch (error) {
      if (lockWaitExceeded(error)) throw copyTransactionOutcome(error, busy());
      if (
        (error instanceof ProblemException && error.code === 'forbidden') ||
        databaseErrorSummary(error)?.sqlState === '42501'
      ) {
        try {
          await this.audit.record({
            userId: actor.id,
            organizationId: actor.organizationId,
            action: 'forecast.manage',
            objectType: 'route',
            objectId: `forecast.intake.${action}`,
            outcome: 'denied',
            ip,
          });
        } catch (auditError) {
          this.logger.error(
            databaseErrorSummary(auditError) ?? 'Forecast denial audit failed',
          );
        }
        throw copyTransactionOutcome(error, denied());
      }
      throw error;
    }
  }

  /** Read-only review material. The administrator inspects the exact source separately and compares these labels. */
  async reviewPreparation(
    actor: AuthUser,
    bytes: Buffer,
    input: unknown,
    ip: string | null = null,
  ) {
    const { horizonEndYear, approvedAliases } = parseOrThrow(submission, input);
    const { source, sha } = sourceInput(bytes);
    const { aliases, aliasJson } = referenceInput(approvedAliases);
    try {
      const reference = await this.run(
        actor,
        ip,
        'review',
        async (tx) =>
          (
            await tx.execute<NativeReference>(sql`
          select * from public.forecast_preparation_reference(${actor.id}::uuid,${actor.organizationId}::uuid,${sha},${horizonEndYear},${aliasJson}::jsonb)
        `)
          ).rows[0]!,
      );
      const parsed = await stageForecastWorkbook(source, horizonEndYear, {
        ...aliases,
        tnVedCodes: reference.tn_ved_codes,
      });
      return {
        sourceSha256: sha,
        horizonEndYear,
        referenceSha256: reference.reference_sha256,
        classificationLabels: reference.classification_labels,
        approvedAliases: aliases,
        sourceRows: parsed.sourceRows,
        draftRows: parsed.acceptedLines.length,
        withheldRows: parsed.withheldRows.length,
        issueCount: parsed.issues.length,
      };
    } catch (error) {
      return forecastProblem(error);
    }
  }

  /** This explicit human statement is written atomically with its audit; it never stages or stores the workbook. */
  async approvePreparation(
    actor: AuthUser,
    bytes: Buffer,
    input: unknown,
    ip: string | null = null,
  ) {
    const {
      horizonEndYear,
      approvedAliases,
      reviewedSourceSha256,
      reviewedReferenceSha256,
      statement,
    } = parseOrThrow(preparation, input);
    const { source, sha } = sourceInput(bytes);
    if (sha !== reviewedSourceSha256)
      throw new ProblemException(
        409,
        'forecast_preparation_mismatch',
        'Файл отличается от проверенной книги.',
      );
    const { aliasJson } = referenceInput(approvedAliases);
    try {
      const approved = await this.run(
        actor,
        ip,
        'approve',
        async (tx) =>
          (
            await tx.execute<NativeApproval>(sql`
          select * from public.forecast_preparation_approve(${actor.id}::uuid,${actor.organizationId}::uuid,
            ${sha},${source.length},${horizonEndYear},${aliasJson}::jsonb,${reviewedReferenceSha256},${statement},${ip}::inet)
        `)
          ).rows[0]!,
      );
      return {
        approvalId: approved.approval_id,
        sourceSha256: approved.source_sha256,
        horizonEndYear: approved.horizon_end_year,
        referenceSha256: approved.reference_sha256,
        approvedBy: approved.approved_by,
        approvedAt: approved.approved_at,
        replayed: approved.replayed,
      };
    } catch (error) {
      return forecastProblem(error);
    }
  }

  /** Internal admin intake operation. No browser, publication, issue resolution, or workbook storage. */
  async stage(
    actor: AuthUser,
    bytes: Buffer,
    input: unknown,
    ip: string | null = null,
  ) {
    const { horizonEndYear, approvedAliases, preparationApprovalId } =
      parseOrThrow(intake, input);
    if (!preparationApprovalId)
      throw new ProblemException(
        409,
        'forecast_preparation_required',
        'Подтвердите подготовку книги перед загрузкой.',
      );
    const { source, sha } = sourceInput(bytes);
    const { aliases, aliasJson } = referenceInput(approvedAliases);
    const lookup = async (tx: Database) =>
      (
        await tx.execute<NativeReceipt>(sql`
        select * from public.forecast_intake_lookup(${actor.id}::uuid,${actor.organizationId}::uuid,${preparationApprovalId}::uuid,
          ${sha},${source.length},${horizonEndYear},${aliasJson}::jsonb)
      `)
      ).rows[0];
    try {
      const initial = await this.run(actor, ip, 'stage', async (tx) => {
        const existing = await lookup(tx);
        if (existing) return { existing };
        const { codes } = (
          await tx.execute<{ codes: string[] }>(sql`
            select public.forecast_preparation_codes(${actor.id}::uuid,${actor.organizationId}::uuid,${preparationApprovalId}::uuid,
              ${sha},${source.length},${horizonEndYear},${aliasJson}::jsonb) codes
          `)
        ).rows[0]!;
        return { codes };
      }).catch(async (error: unknown) => {
        const pg = databaseErrorSummary(error)?.sqlState;
        if (pg !== 'PFI02' && pg !== 'PFI03') throw error;
        // An equivalent stage can commit after preflight's first lookup, before a dictionary
        // writer changes the live reference. Re-read only the immutable, actor-bound receipt.
        const existing = await this.run(actor, ip, 'stage', lookup).catch(
          (lookupError: unknown) => {
            const state = databaseErrorSummary(lookupError)?.sqlState;
            if (state === 'PFI01' || state === 'PFI06') return undefined;
            throw lookupError;
          },
        );
        if (existing) return { existing };
        throw error;
      });
      if (initial.existing) return receipt(initial.existing);
      const officialCodes = initial.codes!;
      const parsed = await stageForecastWorkbook(source, horizonEndYear, {
        ...aliases,
        tnVedCodes: officialCodes,
      });
      if (parsed.source.sha256 !== sha)
        throw new Error('Forecast source digest changed during parsing');
      return await this.run(actor, ip, 'stage', async (tx) => {
        // The application guard uses the usual short budget. A bounded, batched workbook write needs longer.
        await tx.execute(sql`set local statement_timeout = '60s'`);
        const result = (
          await tx.execute<NativeReceipt>(sql`
          select * from public.forecast_intake_stage(
            ${actor.id}::uuid,${actor.organizationId}::uuid,${preparationApprovalId}::uuid,${parsed.source.sha256},${parsed.source.byteLength},${parsed.horizonEndYear},
            ${aliasJson}::jsonb,${JSON.stringify(officialCodes)}::jsonb,
            ${JSON.stringify(parsed.acceptedLines)}::jsonb,${JSON.stringify(parsed.issues)}::jsonb,${ip}::inet)
        `)
        ).rows[0];
        if (!result) throw new Error('Forecast intake returned no receipt');
        return receipt(result);
      });
    } catch (error) {
      return forecastProblem(error);
    }
  }
}
