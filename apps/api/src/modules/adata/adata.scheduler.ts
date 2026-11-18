import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type pg from 'pg';
import type { PgBoss } from 'pg-boss';
import { AuditService } from '../../common/audit.service.js';
import { PG_POOL, type Database } from '../../database/database.module.js';
import { boundLockWaits, sqlState } from '../../database/lock-waits.js';
import {
  externalCheck,
  externalCheckAttempt,
  manufacturerProfiles,
  organizations,
  userAccounts,
} from '../../database/schema/index.js';
import { withQueueTransaction } from '../../database/transaction.js';
import { QUEUE } from '../../infra/infra.module.js';
import { QUEUES, type AdataPrefillJob } from '../../jobs/queues.js';

export type AdataReadOrigin = 'password_set' | 'sign_in';

/** Соединение транзакции для pg-boss (`send(..., { db })`): задание фиксируется вместе с записями. */
export type QueueDb = { executeSql(text: string, values?: unknown[]): Promise<{ rows: unknown[] }> };

/** Конечные состояния, в которых запроса к Adata не было: попытку можно поставить снова. */
const NOT_SENT = ['not_configured', 'quota_exhausted'] as const;

/** Called with the profile lock held by every producer. Check both facts in one snapshot: a worker
 * atomically replaces an active attempt with its terminal receipt. Never infer a check from dispatch
 * timestamps or from a raw received response with no answered diligence checks. */
async function hasActiveOrVerifiedAdataRun(
  tx: Database,
  { profileId, organizationId }: { profileId: string; organizationId: string },
): Promise<boolean> {
  const { rows } = await tx.execute<{ found: boolean }>(sql`
    select exists (
      select 1
      from external_check c
      join external_check_attempt a on a.external_check_id=c.id
      where c.profile_id=${profileId} and c.organization_id=${organizationId} and c.connector='adata'
        and (a.state in ('queued','polling') or exists (
          select 1 from diligence_source_snapshot s
          where s.attempt_id=a.id and s.profile_id=c.profile_id and s.organization_id=c.organization_id
            and s.completed_at=a.completed_at and s.terminal_state='received'
            and s.normalized_state='received' and not s.is_test_data
        ))
    ) as found`);
  return rows[0]!.found;
}

/**
 * Одно чтение Adata, когда профиль производителя появился: пароль установлен (MAN-03, NOT-23) или,
 * если событие Keycloak ещё не пришло, первый вход. Регистрация, повтор письма и открытие профиля
 * сюда не обращаются: БИН регистрации, не ставшей профилем, не читается (IMBC-07).
 * Попытка profile_created у профиля одна; строка профиля блокируется for no key update, поэтому событие
 * пароля и вход не ставят двух попыток. Токен Adata планировщику не нужен — его читает только worker.
 */
@Injectable()
export class AdataScheduler {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(QUEUE) private readonly queue: PgBoss,
    private readonly audit: AuditService,
  ) {}

  async requestOnProfileCreated(
    accountId: string,
    origin: AdataReadOrigin,
  ): Promise<'scheduled' | 'requeued' | 'skipped'> {
    try {
      return await withQueueTransaction(this.pool, async (tx, queueDb) => {
        await boundLockWaits(tx);
        return this.requestInTransaction(tx, queueDb, accountId, origin);
      });
    } catch (error) {
      // Запасная граница — частичный уникальный индекс попытки profile_created: гонка кончается skipped.
      if (sqlState(error) === '23505') return 'skipped';
      throw error;
    }
  }

  /**
   * Попытка и задание в транзакции вызывающего: профиль и его чтение фиксируются вместе (MAN-03, IMBC-07).
   * Ожидание блокировок вызывающий уже ограничил (`boundLockWaits`); 23505 гонки — его исход.
   */
  async requestInTransaction(
    tx: Database,
    queueDb: QueueDb,
    accountId: string,
    origin: AdataReadOrigin,
  ): Promise<'scheduled' | 'requeued' | 'skipped'> {
    const [target] = await tx
      .select({
        profileId: manufacturerProfiles.id,
        organizationId: manufacturerProfiles.organizationId,
        status: manufacturerProfiles.status,
        bin: organizations.bin,
      })
      .from(userAccounts)
      .innerJoin(organizations, eq(organizations.id, userAccounts.organizationId))
      .innerJoin(manufacturerProfiles, eq(manufacturerProfiles.organizationId, organizations.id))
      .where(
        and(
          eq(userAccounts.id, accountId),
          eq(userAccounts.role, 'manufacturer'),
          isNotNull(organizations.bin),
          // Мигрированный профиль проверяется при импорте (IMBC-07), не здесь.
          eq(manufacturerProfiles.source, 'manual'),
        ),
      )
      // Profile identity never changes; terminal snapshot FKs need compatible KEY SHARE.
      .for('no key update', { of: manufacturerProfiles });
    if (!target?.bin) return 'skipped';

    const [existing] = await tx
      .select({
        id: externalCheckAttempt.id,
        checkId: externalCheck.id,
        state: externalCheckAttempt.state,
        requestSentAt: externalCheckAttempt.requestSentAt,
      })
      .from(externalCheckAttempt)
      .innerJoin(externalCheck, eq(externalCheck.id, externalCheckAttempt.externalCheckId))
      .where(
        and(
          eq(externalCheck.profileId, target.profileId),
          eq(externalCheck.organizationId, target.organizationId),
          eq(externalCheck.connector, 'adata'),
          eq(externalCheckAttempt.trigger, 'profile_created'),
        ),
      );

    // Only a Draft can start its initial check; only the same unsent initial attempt can be retried.
    if (existing) {
      if (!(NOT_SENT as readonly string[]).includes(existing.state) || existing.requestSentAt !== null)
        return 'skipped';
    } else if (target.status !== 'draft') {
      return 'skipped';
    }
    if (await hasActiveOrVerifiedAdataRun(tx, target)) return 'skipped';

    if (!existing) {
      await tx
        .insert(externalCheck)
        .values({ profileId: target.profileId, organizationId: target.organizationId, connector: 'adata' })
        .onConflictDoNothing({ target: [externalCheck.profileId, externalCheck.connector] });
      const [check] = await tx
        .select({ id: externalCheck.id })
        .from(externalCheck)
        .where(and(eq(externalCheck.profileId, target.profileId), eq(externalCheck.connector, 'adata')));
      const [attempt] = await tx
        .insert(externalCheckAttempt)
        .values({ externalCheckId: check!.id, trigger: 'profile_created', state: 'queued', bin: target.bin })
        .returning({ id: externalCheckAttempt.id });
      await tx.update(externalCheck).set({ latestAttemptId: attempt!.id }).where(eq(externalCheck.id, check!.id));
      await this.enqueue(tx, queueDb, attempt!.id, accountId, target.organizationId, origin);
      return 'scheduled';
    }

    const [requeued] = await tx
      .update(externalCheckAttempt)
      .set({ state: 'queued', requestedAt: sql`now()`, completedAt: null })
      .where(
        and(
          eq(externalCheckAttempt.id, existing.id),
          inArray(externalCheckAttempt.state, [...NOT_SENT]),
          isNull(externalCheckAttempt.requestSentAt),
        ),
      )
      .returning({ id: externalCheckAttempt.id });
    if (!requeued) return 'skipped';
    await tx.update(externalCheck).set({ latestAttemptId: existing.id }).where(eq(externalCheck.id, existing.checkId));
    await this.enqueue(tx, queueDb, existing.id, accountId, target.organizationId, origin);
    return 'requeued';
  }

  private async enqueue(
    tx: Database,
    queueDb: QueueDb,
    attemptId: string,
    accountId: string,
    organizationId: string,
    origin: AdataReadOrigin,
  ): Promise<void> {
    const job: AdataPrefillJob = { attemptId };
    await this.queue.send(QUEUES.adataPrefill, job, { db: queueDb, singletonKey: attemptId });
    await this.audit.record(
      {
        userId: accountId,
        organizationId,
        action: 'adata.read_requested',
        objectType: 'external_check_attempt',
        objectId: attemptId,
        diff: { origin },
      },
      tx,
    );
  }
}
