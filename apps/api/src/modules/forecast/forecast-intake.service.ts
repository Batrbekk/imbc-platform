import { createHash } from 'node:crypto';
import {
  forecastBookReferencesCommandSchema,
  expertForecastBookReferencesCommandSchema,
  forecastIntakeAliasBytes,
  forecastIntakeApprovalSchema,
  forecastIntakeStageSchema,
  forecastIntakeSubmissionSchema,
  type ForecastIntakeAliases,
} from '@imbc/contracts';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { busy } from '../../common/actor-transaction.js';
import { AuditService } from '../../common/audit.service.js';
import { canWriteForecast } from './forecast-publisher.js';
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
  readForecastBookReferences,
  ForecastWorkbookContractError,
  stageForecastWorkbook,
  type ForecastSensitiveMatch,
} from './forecast-workbook.js';
import { InvalidForecastWorkbook } from './workbook-xml.js';

export { forecastPreparationStatement } from '@imbc/contracts';
const stageIntake = forecastIntakeStageSchema.partial({ preparationApprovalId: true });
const referencesInput = forecastBookReferencesCommandSchema.omit({ expectedAccountId: true, expectedOrganizationId: true });
const expertReferencesInput = expertForecastBookReferencesCommandSchema.omit({ expectedAccountId: true, expectedOrganizationId: true });
type NativeBookReferences = {
  approvedAliases: ForecastIntakeAliases;
  created: { commodities: number; units: number; kpved: number; tnVed: number };
  retired: number;
};

/** FC-05: counts by term and the first rows, never the text itself. */
function sensitiveSummary(matches: readonly ForecastSensitiveMatch[]) {
  const byTerm = new Map<string, number>();
  for (const match of matches) byTerm.set(match.term, (byTerm.get(match.term) ?? 0) + 1);
  return {
    rows: matches.length,
    terms: [...byTerm].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 200)
      .map(([term, rows]) => ({ term: term.slice(0, 500), rows })),
    sample: matches.slice(0, 200).map(({ rowNumber, field, term }) => ({ rowNumber, field, term: term.slice(0, 500) })),
  };
}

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

function referenceInput(approvedAliases: ForecastIntakeAliases) {
  const aliases = {
    commodities: canonical(approvedAliases.commodities),
    subcommodities: canonical(approvedAliases.subcommodities),
    units: canonical(approvedAliases.units),
    kpved: canonical(approvedAliases.kpved),
  };
  const aliasJson = JSON.stringify(aliases);
  if (Buffer.byteLength(aliasJson) > forecastIntakeAliasBytes)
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
    action: 'references' | 'review' | 'approve' | 'stage',
    work: (tx: Database) => Promise<T>,
  ) {
    try {
      return await withQueueTransaction(this.pool, async (tx) => {
        // Native reference and receipt reads must see a concurrent writer that committed while waiting.
        await tx.execute(sql`set transaction isolation level read committed`);
        await boundLockWaits(tx);
        if (!(await canWriteForecast(tx, actor)))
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
            action: actor.role === 'expert' ? 'forecast.publish' : 'forecast.manage',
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

  /**
   * FC-10, решение IMBC 01.12.2026: заводит категории, единицы, коды КПВЭД и ТНВЭД книги в справочники и
   * возвращает соответствия для проверки. Явное действие специалиста, записывается в журнал; повтор не создаёт
   * новых значений. Книга не сохраняется и не становится черновиком.
   */
  async prepareBookReferences(actor: AuthUser, bytes: Buffer, input: unknown, ip: string | null = null) {
    const command = parseOrThrow(actor.role === 'expert' ? expertReferencesInput : referencesInput, input);
    const { source, sha } = sourceInput(bytes);
    try {
      const { values, horizonEndYear } = await readForecastBookReferences(source, command.horizonEndYear);
      const prepared = await this.run(actor, ip, 'references', async (tx) =>
        (await tx.execute<{ value: NativeBookReferences }>(sql`
          select public.forecast_book_references(${actor.id}::uuid,${actor.organizationId}::uuid,${JSON.stringify(values)}::jsonb,${ip}::inet) value
        `)).rows[0]!.value,
      );
      return { sourceSha256: sha, horizonEndYear, ...prepared };
    } catch (error) {
      return forecastProblem(error);
    }
  }

  /** Read-only review material. The administrator inspects the exact source separately and compares these labels. */
  async reviewPreparation(
    actor: AuthUser,
    bytes: Buffer,
    input: unknown,
    ip: string | null = null,
  ) {
    const { horizonEndYear, approvedAliases } = parseOrThrow(forecastIntakeSubmissionSchema, input);
    const { source, sha } = sourceInput(bytes);
    const { aliases, aliasJson } = referenceInput(approvedAliases);
    try {
      const { reference, operators } = await this.run(
        actor,
        ip,
        'review',
        async (tx) => ({
          reference: (
            await tx.execute<NativeReference>(sql`
          select * from public.forecast_preparation_reference(${actor.id}::uuid,${actor.organizationId}::uuid,${sha},${horizonEndYear},${aliasJson}::jsonb)
        `)
          ).rows[0]!,
          // FC-05: operator organizations of the platform are also searched for in the texts.
          operators: (await tx.execute<{ name: string }>(sql`select name from organizations where type='operator'`)).rows
            .map((row) => row.name),
        }),
      );
      const parsed = await stageForecastWorkbook(source, horizonEndYear, {
        ...aliases,
        tnVedCodes: reference.tn_ved_codes,
      }, false, operators);
      return {
        sourceSha256: sha,
        horizonEndYear,
        referenceSha256: reference.reference_sha256,
        classificationLabels: reference.classification_labels,
        preview: parsed.preview,
        sensitiveTerms: sensitiveSummary(parsed.sensitiveMatches),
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
    } = parseOrThrow(forecastIntakeApprovalSchema, input);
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

  /** Stage the reviewed data without publishing or storing the workbook. */
  async stage(
    actor: AuthUser,
    bytes: Buffer,
    input: unknown,
    ip: string | null = null,
  ) {
    const { horizonEndYear, approvedAliases, preparationApprovalId } =
      parseOrThrow(stageIntake, input);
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
      }, true);
      if (parsed.source.sha256 !== sha)
        throw new Error('Forecast source digest changed during parsing');
      return await this.run(actor, ip, 'stage', async (tx) => {
        // The application guard uses the usual short budget. A bounded, batched workbook write needs longer.
        await tx.execute(sql`set local statement_timeout = '60s'`);
        const book = parsed.format === 'book';
        const result = (
          await tx.execute<NativeReceipt>(sql`
          select * from ${book?sql`public.forecast_intake_stage_book`:parsed.sourceGroups.length?sql`public.forecast_intake_stage_with_groups`:sql`public.forecast_intake_stage`}(
            ${actor.id}::uuid,${actor.organizationId}::uuid,${preparationApprovalId}::uuid,${parsed.source.sha256},${parsed.source.byteLength},${parsed.horizonEndYear},
            ${aliasJson}::jsonb,${JSON.stringify(officialCodes)}::jsonb,
            ${JSON.stringify(parsed.acceptedLines)}::jsonb,${JSON.stringify(parsed.issues)}::jsonb,${ip}::inet${book||parsed.sourceGroups.length?sql`,${JSON.stringify(parsed.sourceGroups)}::jsonb`:sql``}${book?sql`,${parsed.source.sheet}::text`:sql``})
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
