import { isValidBin } from '@imbc/contracts';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { AuditService } from '../common/audit.service.js';
import { ENV, type Env } from '../config/env.js';
import { DB, type Database } from '../database/database.module.js';
import { externalCheckAttempt, prefilledValue } from '../database/schema/index.js';
import type { AdataPrefillJob as AdataPrefillJobData } from '../jobs/queues.js';
import {
  ADATA_BASE_URL,
  AdataCallError,
  AdataClient,
  pollCompanyInfo,
  redactToken,
  type AdataFailure,
  type AdataTiming,
} from '../modules/adata/adata.client.js';
import { allowancePeriodStart, reserveAllowance } from '../modules/adata/allowance.js';
import { extractPrefill } from '../modules/adata/company-info.js';
import { sanitizeAdataMainPrefill } from '../modules/adata/main-prefill-sanitizer.js';
import { normalizedDiligenceReceipt, unavailableDiligenceReceipt, type DiligenceSourceReceipt } from '../modules/due-diligence/source-receipt.js';
import { recordDiligenceSourceReceipt } from '../modules/due-diligence/source-snapshot-store.js';
import { requestMainSourceRefresh } from '../modules/profiles/main-source-refresh.service.js';

export const ADATA_CLIENT_FACTORY = Symbol('ADATA_CLIENT_FACTORY');
export const ADATA_TIMING = Symbol('ADATA_TIMING');
export type AdataClientFactory = (token: string, timing: AdataTiming) => AdataClient;

/** Настоящий адрес Adata — только в worker; тесты передают адрес заглушки. */
export const defaultAdataClientFactory: AdataClientFactory = (token, timing) =>
  new AdataClient({ baseUrl: ADATA_BASE_URL, token, requestTimeoutMs: timing.requestTimeoutMs });

type Final = 'received' | 'unavailable' | 'not_configured' | 'quota_exhausted';
const FINAL: ReadonlySet<string> = new Set<Final>(['received', 'unavailable', 'not_configured', 'quota_exhausted']);

interface Attempt {
  id: string;
  state: string;
  bin: string;
  requestSentAt: Date | null;
  pollToken: string | null;
  profileId: string;
  organizationId: string;
  profileOrganizationId: string;
  manufacturer: boolean;
  checkId: string;
  latestAttemptId: string | null;
  currentBin: string | null;
  companyName: string;
  isMock: boolean;
  isTestData: boolean;
}

const matchesScope = (a: Attempt, expected = a) =>
  a.manufacturer && a.profileOrganizationId === a.organizationId && a.currentBin === a.bin && /^\d{12}$/u.test(a.bin) && isValidBin(a.bin) &&
  a.id === a.latestAttemptId && !a.isMock && !a.isTestData && a.bin === expected.bin && a.profileId === expected.profileId &&
  a.organizationId === expected.organizationId;

type Ready = { ready: true; data: Record<string, unknown> } | { ready: false; failure: AdataFailure };

/** Код SQLSTATE из ошибки pg или из её обёртки Drizzle; иное — null. */
function sqlState(error: unknown): string | null {
  const e = error as { code?: unknown; cause?: { code?: unknown } } | null;
  const code = e?.code ?? e?.cause?.code;
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : null;
}

/**
 * Классы 22 (данные), 23 (ограничения) и 54 (предел сложности, например глубина jsonb): БД отвергла
 * сам ответ, повтор дал бы то же самое.
 */
const isDataError = (error: unknown) => /^(22|23|54)/.test(sqlState(error) ?? '');

const failureOf = (error: unknown): AdataFailure => (error instanceof AdataCallError ? error.failure : 'malformed');

/**
 * Сбой своей БД. Текст исходной ошибки Drizzle несёт параметры запроса — в них ответ Adata
 * с персональными данными, — поэтому наружу (и в output задания pg-boss) идёт только SQLSTATE.
 */
class AdataJobDatabaseError extends Error {
  constructor(attemptId: string, step: string, code: string | null) {
    super(`adata attempt ${attemptId}: database ${step} failed${code ? ` (${code})` : ''}`);
    this.name = 'AdataJobDatabaseError';
  }
}

/**
 * Чтение «Полной информации» Adata для попытки profile_created (IMBC-07, MAN-07, EXT-02).
 * Один БИН — один Get Request: единица квоты резервируется и polling фиксируется до вызова; повтор
 * задания продолжает опрос по сохранённому токену проверки, но Get Request не повторяет.
 * Ответы и сбои Adata — состояние попытки, а не исключение: исключение pg-boss записал бы в output
 * задания. Бросает только на сбоях своей БД — их повторяет pg-boss. Терминальная транзакция сохраняет
 * отдельный normalized DD receipt; его current record/history обновляет независимый recovery worker.
 */
@Injectable()
export class AdataPrefillJob {
  private readonly logger = new Logger(AdataPrefillJob.name);

  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(ENV) private readonly env: Env,
    private readonly audit: AuditService,
    @Inject(ADATA_CLIENT_FACTORY) private readonly clientFor: AdataClientFactory,
    @Inject(ADATA_TIMING) private readonly timing: AdataTiming,
  ) {}

  async run({ attemptId }: AdataPrefillJobData): Promise<void> {
    const token = this.env.ADATA_API_TOKEN;
    const prepared = await this.guard(attemptId, 'claim', () => this.prepare(attemptId, token));
    if (!prepared) return;
    if (typeof prepared === 'string') return this.log(attemptId, prepared);
    const { attempt, start } = prepared;
    if (start) return this.request(attempt, token!);

    // polling: повтор задания после сбоя или рестарта worker.
    if (!attempt.pollToken) {
      // Get Request мог ещё не закончиться у другого исполнителя: его ограничивает requestTimeoutMs.
      const sentAt = attempt.requestSentAt?.getTime() ?? 0;
      if (Date.now() - sentAt < this.timing.requestTimeoutMs + 1_000) return;
      // Квота израсходована, ответа нет — второго Get Request по тому же БИН не будет (IMBC-07).
      return this.unavailable(attempt, 'interrupted');
    }
    if (!token) return this.unavailable(attempt, 'interrupted');
    return this.poll(attempt, this.clientFor(token, this.timing), attempt.pollToken, token);
  }

  private async lockedAttempt(tx: Database, attemptId: string): Promise<Attempt | undefined> {
    // Re-read after each lock. The optimizer of one joined SELECT need not lock rows in producer order.
    const { rows: [organization] } = await tx.execute<Pick<Attempt, 'organizationId' | 'currentBin' | 'companyName' | 'manufacturer' | 'checkId'>>(sql`
      select o.id as "organizationId",o.bin as "currentBin",o.name as "companyName",
        o.type='manufacturer' as manufacturer,c.id as "checkId"
      from organizations o join external_check c on c.organization_id=o.id
      join external_check_attempt a on a.external_check_id=c.id
      where a.id=${attemptId} and c.connector='adata' for share of o`);
    if (!organization) return;
    const { rows: [check] } = await tx.execute<Pick<Attempt, 'profileId' | 'profileOrganizationId' | 'isMock' | 'latestAttemptId'>>(sql`
      select c.profile_id as "profileId",p.organization_id as "profileOrganizationId",
        c.is_mock as "isMock",c.latest_attempt_id as "latestAttemptId"
      from external_check c join manufacturer_profile p on p.id=c.profile_id
      where c.id=${organization.checkId} and c.organization_id=${organization.organizationId} and c.connector='adata'
      for share of c`);
    if (!check) return;
    const { rows: [row] } = await tx.execute<Pick<Attempt, 'id' | 'state' | 'bin' | 'pollToken' | 'isTestData'> & { requestSentAt: string | null }>(sql`
      select id,state,bin,request_sent_at::text as "requestSentAt",poll_token as "pollToken",is_test_data as "isTestData"
      from external_check_attempt where id=${attemptId} and external_check_id=${organization.checkId} for update`);
    return row && { ...organization, ...check, ...row, requestSentAt: row.requestSentAt === null ? null : new Date(row.requestSentAt) };
  }

  /** An invalid/restored scope is operational evidence, never Main or due-diligence source evidence. */
  private async quarantine(tx: Database, attempt: Attempt): Promise<'unavailable'> {
    const close = async (id: string, onlyUnsent: boolean) => {
      const [closed] = await tx.update(externalCheckAttempt)
        .set({ state: 'unavailable', completedAt: sql`now()`, failure: 'scope_conflict', pollToken: null })
        .where(and(eq(externalCheckAttempt.id, id), eq(externalCheckAttempt.externalCheckId, attempt.checkId),
          onlyUnsent ? sql`${externalCheckAttempt.state}='queued' and ${externalCheckAttempt.requestSentAt} is null` : undefined))
        .returning({ id: externalCheckAttempt.id });
      if (closed) await this.audit.record({
        organizationId: attempt.profileOrganizationId,
        action: 'adata.read_completed',
        objectType: 'external_check_attempt',
        objectId: closed.id,
        outcome: 'failed',
        diff: { state: 'unavailable', failure: 'scope_conflict' },
      }, tx);
    };
    await close(attempt.id, false);
    // A restored, paid in-flight predecessor invalidates an already queued successor, whichever job runs first.
    if (attempt.state === 'polling' && attempt.requestSentAt && attempt.latestAttemptId && attempt.latestAttemptId !== attempt.id)
      await close(attempt.latestAttemptId, true);
    return 'unavailable';
  }

  /**
   * queued → polling (квота взята, коммит до вызова), not_configured или quota_exhausted.
   * null — попытку уже взял другой исполнитель.
   */
  private async prepare(attemptId: string, token: string | undefined): Promise<{ attempt: Attempt; start: boolean } | Final | null> {
    return this.db.transaction(async (tx) => {
      const attempt = await this.lockedAttempt(tx, attemptId);
      if (!attempt || FINAL.has(attempt.state)) return null;
      if (!matchesScope(attempt) || (attempt.state === 'polling' && !attempt.requestSentAt))
        return this.quarantine(tx, attempt);
      if (attempt.state === 'polling') return { attempt, start: false };
      if (attempt.state !== 'queued' || attempt.requestSentAt !== null) return null;
      const { rows: [other] } = await tx.execute<{ active: boolean }>(sql`select exists (
        select 1 from external_check_attempt where external_check_id=${attempt.checkId} and id<>${attempt.id}
          and state='polling' and request_sent_at is not null) active`);
      if (other?.active) return this.quarantine(tx, attempt);

      const closed = async (state: 'not_configured' | 'quota_exhausted') => {
        await tx
          .update(externalCheckAttempt)
          .set({ state, completedAt: sql`now()`, failure: null })
          .where(eq(externalCheckAttempt.id, attempt.id));
        await requestMainSourceRefresh(tx, attempt.profileId, attempt.organizationId, attempt.id);
        await recordDiligenceSourceReceipt(tx, {
          profileId: attempt.profileId, organizationId: attempt.organizationId, attemptId: attempt.id,
          ...unavailableDiligenceReceipt(state, attempt.isTestData),
        });
        await this.audit.record(
          {
            organizationId: attempt.organizationId,
            action: 'adata.read_completed',
            objectType: 'external_check_attempt',
            objectId: attempt.id,
            outcome: 'failed',
            diff: { state },
          },
          tx,
        );
        return state;
      };
      // EXT-02: без ADATA_API_TOKEN коннектор выключен; следующий вход поставит попытку снова.
      if (!token) return closed('not_configured');
      const period = allowancePeriodStart(new Date());
      if (!(await reserveAllowance(tx, period, this.env.ADATA_MONTHLY_LIMIT,{attemptId:attempt.id}))) return closed('quota_exhausted');
      const [polling] = await tx
        .update(externalCheckAttempt)
        .set({ state: 'polling', requestSentAt: sql`now()`, allowancePeriod: period })
        .where(eq(externalCheckAttempt.id, attempt.id))
        .returning({ requestSentAt: externalCheckAttempt.requestSentAt });
      return { attempt: { ...attempt, state: 'polling', requestSentAt: polling!.requestSentAt, pollToken: null }, start: true };
    });
  }

  /** Единственный Get Request попытки. */
  private async request(attempt: Attempt, token: string): Promise<void> {
    const client = this.clientFor(token, this.timing);
    let pollToken: string;
    try {
      ({ pollToken } = await client.startCompanyInfo(attempt.bin));
    } catch (error) {
      return this.unavailable(attempt, failureOf(error));
    }
    const saved = await this.guard(attempt.id, 'poll token', () =>
      this.db
        .update(externalCheckAttempt)
        .set({ pollToken })
        .where(and(eq(externalCheckAttempt.id, attempt.id), eq(externalCheckAttempt.state, 'polling')))
        .returning({ id: externalCheckAttempt.id }),
    );
    // Попытку закрыл другой исполнитель (interrupted): ответ ему уже не нужен.
    if (!saved.length) return;
    return this.poll(attempt, client, pollToken, token);
  }

  /** Опрос до request_sent_at + deadlineMs; срок уже прошёл (рестарт) — одна проверка. */
  private async poll(attempt: Attempt, client: AdataClient, pollToken: string, token: string): Promise<void> {
    const deadlineAt = attempt.requestSentAt!.getTime() + this.timing.deadlineMs;
    let result: Ready;
    if (deadlineAt > Date.now()) {
      result = await pollCompanyInfo(client, pollToken, { deadlineAt, timing: this.timing });
    } else {
      try {
        const reply = await client.checkCompanyInfo(pollToken);
        result = reply.ready ? reply : { ready: false, failure: 'timeout' };
      } catch (error) {
        result = { ready: false, failure: failureOf(error) };
      }
    }
    if (!result.ready) return this.unavailable(attempt, result.failure);
    return this.received(attempt, result.data, token);
  }

  /**
   * Разрешённый Main subset, девять значений и отдельный normalized DD receipt — одной транзакцией.
   * Ответ разбирается до транзакции: любое исключение разбора (например, RangeError глубокой
   * вложенности) — ответ непригоден, попытка закрывается malformed. В транзакции ответ уже только
   * строки, поэтому исключение там — сбой своей БД либо отказ БД принять данные.
   */
  private async received(attempt: Attempt, data: Record<string, unknown>, token: string): Promise<void> {
    let json: string;
    let rows: ReturnType<typeof extractPrefill>;
    let receipt: DiligenceSourceReceipt;
    try {
      const value = sanitizeAdataMainPrefill(data, attempt.bin, token);
      json = JSON.stringify(value);
      rows = extractPrefill(value);
      const basic = value.basic as { name_ru?: unknown; name_kz?: unknown } | null;
      const sourceName = [basic?.name_ru, basic?.name_kz].find(name => typeof name === 'string' && name.trim());
      receipt = normalizedDiligenceReceipt(data, {
        bin: attempt.bin, companyName: typeof sourceName === 'string' ? sourceName : attempt.companyName,
        isTestData: attempt.isTestData,
      });
      // A reflected credential must never enter normalized evidence; quarantine that DD packet.
      if (JSON.stringify(redactToken(receipt, token)) !== JSON.stringify(receipt))
        receipt = unavailableDiligenceReceipt('malformed', attempt.isTestData);
    } catch {
      // Текст исключения не пишется: в нём может быть фрагмент ответа.
      return this.unavailable(attempt, 'malformed');
    }
    let done: boolean;
    try {
      done = await this.db.transaction(async (tx) => {
        const current = await this.lockedAttempt(tx, attempt.id);
        if (!current || current.state !== 'polling') return false;
        if (!matchesScope(current, attempt)) {
          await this.quarantine(tx, current);
          return false;
        }
        const [row] = await tx
          .update(externalCheckAttempt)
          .set({
            state: 'received',
            completedAt: sql`now()`,
            value: sql`${json}::jsonb`,
            source: 'adata.companyInfo',
            failure: null,
          })
          .where(and(eq(externalCheckAttempt.id, attempt.id), eq(externalCheckAttempt.state, 'polling')))
          .returning({ completedAt: externalCheckAttempt.completedAt });
        if (!row) return false;
        if (rows.length)
          await tx
            .insert(prefilledValue)
            .values(
              rows.map((r) => ({
                profileId: attempt.profileId,
                organizationId: attempt.organizationId,
                attemptId: attempt.id,
                source: 'adata' as const,
                field: r.field,
                position: r.position,
                value: r.value,
                label: r.label,
                readAt: row.completedAt!,
              })),
            )
            .onConflictDoNothing();
        await requestMainSourceRefresh(tx, attempt.profileId, attempt.organizationId, attempt.id);
        await recordDiligenceSourceReceipt(tx, {
          profileId: attempt.profileId, organizationId: attempt.organizationId, attemptId: attempt.id, ...receipt,
        });
        await this.audit.record(
          {
            organizationId: attempt.organizationId,
            action: 'adata.read_completed',
            objectType: 'external_check_attempt',
            objectId: attempt.id,
            diff: { state: 'received', fields: new Set(rows.map((r) => r.field)).size },
          },
          tx,
        );
        return true;
      });
    } catch (error) {
      // БД не принимает сам ответ: повтор дал бы то же, попытка закрывается отдельной транзакцией.
      if (isDataError(error)) return this.unavailable(attempt, 'malformed');
      throw new AdataJobDatabaseError(attempt.id, 'received', sqlState(error));
    }
    if (done) this.log(attempt.id, 'received');
  }

  /** polling → unavailable: сбой источника — не находка (EXT-04). */
  private async unavailable(attempt: Attempt, failure: AdataFailure): Promise<void> {
    const done = await this.guard(attempt.id, 'unavailable', () =>
      this.db.transaction(async (tx) => {
        const current = await this.lockedAttempt(tx, attempt.id);
        if (!current || current.state !== 'polling') return false;
        if (!matchesScope(current, attempt)) {
          await this.quarantine(tx, current);
          return false;
        }
        const [row] = await tx
          .update(externalCheckAttempt)
          .set({ state: 'unavailable', failure, completedAt: sql`now()` })
          .where(and(eq(externalCheckAttempt.id, attempt.id), eq(externalCheckAttempt.state, 'polling')))
          .returning({ id: externalCheckAttempt.id });
        if (!row) return false;
        await requestMainSourceRefresh(tx, attempt.profileId, attempt.organizationId, attempt.id);
        const state = failure === 'module_off' ? 'modules_not_connected' : failure === 'malformed' ? 'malformed' : 'unavailable';
        await recordDiligenceSourceReceipt(tx, {
          profileId: attempt.profileId, organizationId: attempt.organizationId, attemptId: attempt.id,
          ...unavailableDiligenceReceipt(state, attempt.isTestData),
        });
        await this.audit.record(
          {
            organizationId: attempt.organizationId,
            action: 'adata.read_completed',
            objectType: 'external_check_attempt',
            objectId: attempt.id,
            outcome: 'failed',
            diff: { state: 'unavailable', failure },
          },
          tx,
        );
        return true;
      }),
    );
    if (done) this.log(attempt.id, 'unavailable', failure);
  }

  /** Одна строка на конечное состояние; БИН, значения, ответ и URL не логируются. */
  private log(attemptId: string, state: Final, failure?: AdataFailure): void {
    this.logger.log(`adata attempt ${attemptId}: ${state}${failure ? ` (${failure})` : ''}`);
  }

  private async guard<T>(attemptId: string, step: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      throw new AdataJobDatabaseError(attemptId, step, sqlState(error));
    }
  }
}
