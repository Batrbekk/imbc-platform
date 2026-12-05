import {
  createExportSubscriptionSchema,
  exportSubscriptionIdentitySchema,
  exportSubscriptionListQuerySchema,
  exportSubscriptionPageQuerySchema,
  exportSubscriptionPageSchema,
  exportSubscriptionRunsSchema,
  exportSubscriptionSchema,
  exportSubscriptionStateSchema,
  portalSubscriptionPageSchema,
} from '@imbc/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { parseOrThrow, ProblemException } from '../../common/problem.js';
import { DB, type Database } from '../../database/database.module.js';
import { boundLockWaits, lockWaitExceeded, sqlState } from '../../database/lock-waits.js';
import type { AuthUser } from '../auth/auth.types.js';
import { assertSavedSelectionAllowed } from './catalog-overview.js';

const mutationResult = z.strictObject({ item: exportSubscriptionSchema.nullable(), changed: z.boolean() });
const objectType = 'export_subscription';
const action = 'subscriptions.manage';

@Injectable()
export class ExportSubscriptionsService {
  constructor(@Inject(DB) private readonly db: Database, private readonly audit: AuditService) {}

  private async inScope<T>(
    actor: AuthUser, ip: string | null, objectId: string | null, run: (tx: Database) => Promise<T>,
  ): Promise<T> {
    try {
      if (actor.role !== 'operator' || actor.organizationType !== 'operator') {
        throw new ProblemException(403, 'forbidden', 'Нет прав на это действие');
      }
      return await this.db.transaction(async raw => {
        const tx = raw as unknown as Database;
        await boundLockWaits(tx);
        return run(tx);
      }, { isolationLevel: 'read committed' });
    } catch (error) {
      const state = sqlState(error);
      const audit = () => this.audit.record({
        userId: actor.id, organizationId: actor.organizationId, action, objectType,
        objectId, ip, outcome: 'denied',
      }).catch(() => undefined);
      if (state === 'PES02') {
        await audit();
        throw new ProblemException(404, 'subscription_not_available', 'Подписка или файл недоступны');
      }
      if (state === 'PES03') {
        await audit();
        throw new ProblemException(409, 'subscription_context_changed', 'Аккаунт изменился. Обновите страницу.');
      }
      if (state === 'PES01') {
        throw new ProblemException(409, 'subscription_operation_conflict', 'Операция уже использована');
      }
      if (state === '42501' || (error instanceof ProblemException && error.getStatus() === 403)) {
        await audit();
        throw new ProblemException(403, 'forbidden', 'Нет прав на это действие');
      }
      if (lockWaitExceeded(error) || state === '40001' || state === '40P01') {
        throw new ProblemException(503, 'busy', 'Данные изменились. Повторите запрос.');
      }
      throw error;
    }
  }

  list(actor: AuthUser, input: unknown, ip: string | null) {
    const { after, size, archived, expectedAccountId, expectedOrganizationId } = parseOrThrow(exportSubscriptionListQuerySchema, input);
    return this.inScope(actor, ip, null, async tx => {
      const { rows } = await tx.execute<{ result: unknown }>(sql`
        SELECT export_subscription_list(${actor.id}::uuid,${actor.organizationId}::uuid,${after ?? null}::uuid,${size}::int,
          ${archived},${expectedAccountId}::uuid,${expectedOrganizationId}::uuid) AS result
      `);
      return exportSubscriptionPageSchema.parse(rows[0]?.result);
    });
  }

  create(actor: AuthUser, input: unknown, ip: string | null) {
    const data = parseOrThrow(createExportSubscriptionSchema, input);
    return this.inScope(actor, ip, null, async tx => {
      await assertSavedSelectionAllowed(tx, actor.role, data.filters);
      const { rows } = await tx.execute<{ result: unknown }>(sql`
        SELECT export_subscription_create(${actor.id}::uuid,${actor.organizationId}::uuid,
          ${data.operationId}::uuid,${data.name},${JSON.stringify(data.filters)}::jsonb,
          ${data.format}::export_format,${data.period}::subscription_period,
          ${data.expectedAccountId}::uuid,${data.expectedOrganizationId}::uuid
          ${data.groupAndType ? sql`,${data.groupAndType}::text` : sql``}) AS result
      `);
      const { item, changed } = mutationResult.parse(rows[0]?.result);
      // A successful operation cannot be replayed to resurrect a deleted subscription.
      if (!item) throw new ProblemException(409, 'subscription_operation_conflict', 'Операция уже использована');
      if (changed) await this.audit.record({
        userId: actor.id, organizationId: actor.organizationId, action, objectType, objectId: item.id, ip,
        diff: { change: 'created', format: item.format, period: item.period },
      }, tx);
      return item;
    });
  }

  async change(actor: AuthUser, id: string, input: unknown, ip: string | null) {
    const { state, ...expected } = parseOrThrow(exportSubscriptionStateSchema, input);
    const item = await this.mutate(actor, id, state, expected, ip);
    return exportSubscriptionSchema.parse(item);
  }

  async delete(actor: AuthUser, id: string, input: unknown, ip: string | null): Promise<void> {
    const expected = parseOrThrow(exportSubscriptionIdentitySchema, input);
    await this.mutate(actor, id, 'deleted', expected, ip);
  }

  private mutate(actor: AuthUser, id: string, state: 'active' | 'paused' | 'deleted',
    expected: z.infer<typeof exportSubscriptionIdentitySchema>, ip: string | null) {
    return this.inScope(actor, ip, id, async tx => {
      // P1-08 (AUD-01, AUD-03): a deletion keeps the previous state in `before` and leaves `after` empty. The row is read
      // through the owner's own projection (the runtime has no SELECT on export_subscriptions), before the change locks it.
      const was = state === 'deleted' ? await this.current(tx, actor, id, expected) : null;
      const { rows } = await tx.execute<{ result: unknown }>(sql`
        SELECT export_subscription_change(${actor.id}::uuid,${actor.organizationId}::uuid,${id}::uuid,${state},
          ${expected.expectedAccountId}::uuid,${expected.expectedOrganizationId}::uuid) AS result
      `);
      const { item, changed } = mutationResult.parse(rows[0]?.result);
      if (changed) await this.audit.record({
        userId: actor.id, organizationId: actor.organizationId, action, objectType, objectId: id, ip,
        diff: state === 'deleted' && was
          ? { change: state, before: { state: was.state, format: was.format, period: was.period } }
          : { change: state },
      }, tx);
      return item;
    });
  }

  /** The previous state for the deletion's journal row. Under a savepoint: whatever refuses here (another account,
   * a subscription of the earlier page) is refused again, with its own answer, by export_subscription_change. */
  private async current(tx: Database, actor: AuthUser, id: string, expected: z.infer<typeof exportSubscriptionIdentitySchema>) {
    await tx.execute(sql`SAVEPOINT subscription_before`);
    try {
      const { rows } = await tx.execute<{ v: unknown }>(sql`
        SELECT portal_export_workspace(${actor.id}::uuid,${actor.organizationId}::uuid,${expected.expectedAccountId}::uuid,
          ${expected.expectedOrganizationId}::uuid,${JSON.stringify({ id, limit: 1 })}::jsonb) AS v`);
      const item = portalSubscriptionPageSchema.safeParse(rows[0]?.v);
      await tx.execute(sql`RELEASE SAVEPOINT subscription_before`);
      return item.success ? item.data.items[0] ?? null : null;
    } catch {
      await tx.execute(sql`ROLLBACK TO SAVEPOINT subscription_before`);
      return null;
    }
  }

  runs(actor: AuthUser, id: string, input: unknown, ip: string | null) {
    const { after, size, expectedAccountId, expectedOrganizationId } = parseOrThrow(exportSubscriptionPageQuerySchema, input);
    return this.inScope(actor, ip, id, async tx => {
      const { rows } = await tx.execute<{ result: unknown }>(sql`
        SELECT export_subscription_runs(${actor.id}::uuid,${actor.organizationId}::uuid,
          ${id}::uuid,${after ?? null}::uuid,${size}::int,${expectedAccountId}::uuid,${expectedOrganizationId}::uuid) AS result
      `);
      return exportSubscriptionRunsSchema.parse(rows[0]?.result);
    });
  }
}
