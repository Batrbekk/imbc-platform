import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { ENV, type Env } from '../config/env.js';
import { DB, type Database } from '../database/database.module.js';
import { boundLockWaits } from '../database/lock-waits.js';
import { databaseErrorSummary } from '../database/pg-errors.js';
import { MailService } from '../mail/mail.service.js';
import { renderMail, toLocale } from '../mail/templates.js';
import { appLink } from '../notifications/links.js';

const PAGE = 20;
const PER_TICK = 60;
const email = z.email();
const dateLocales = { en: 'en-GB', kk: 'kk-KZ', ru: 'ru-KZ' } as const;

type Candidate = { account_id: string; organization_id: string; cycle_anchor: string; retry_at: string | null };
type Warning = { warning_id: string; email: string; locale: string; inactivity_date: string };

@Injectable()
export class ExportSubscriptionWarningJob {
  private readonly logger = new Logger(ExportSubscriptionWarningJob.name);

  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(ENV) private readonly env: Env,
    private readonly mail: MailService,
  ) {}

  async run(): Promise<{ sent: number; failed: number }> {
    let sent = 0;
    let failed = 0;
    let remaining = PER_TICK;
    // An older invalid recipient already owns a durable retry. It must never occupy all of the
    // first-attempt capacity again when its backoff expires, even across many scheduled runs.
    for (const retry of [false, true]) {
      let afterId: string | null = null;
      let afterAt: string | null = null;
      while (remaining > 0) {
        const size = Math.min(PAGE, remaining);
        const rows: Candidate[] = (
          await this.db.execute<Candidate>(sql`
          SELECT * FROM export_subscription_warning_candidates(${retry}::boolean,${afterAt}::timestamptz,${afterId}::uuid,${size}::integer)
        `)
        ).rows;
        remaining -= rows.length;
        for (const row of rows) {
          try {
            if (await this.deliver(row)) sent++;
          } catch (error) {
            failed++;
            await this.defer(row, error);
          }
        }
        if (rows.length < size) break;
        const last = rows[rows.length - 1]!;
        afterId = last.account_id;
        afterAt = last.retry_at;
      }
    }
    return { sent, failed };
  }

  private async defer(row: Candidate, error: unknown) {
    this.logger.warn(
      { cause: databaseErrorSummary(error) ?? { error: 'delivery_failed' } },
      'Subscription warning deferred',
    );
    try {
      await this.transaction((tx) =>
        tx.execute(sql`
        SELECT export_subscription_warning_defer(${row.account_id}::uuid,${row.organization_id}::uuid,
          ${row.cycle_anchor}::timestamptz)
      `),
      );
    } catch (retryError) {
      this.logger.warn(
        { cause: databaseErrorSummary(retryError) ?? { error: 'defer_failed' } },
        'Could not schedule warning retry',
      );
    }
  }

  private deliver(row: Candidate): Promise<boolean> {
    return this.transaction(async (tx) => {
      const [warning] = (
        await tx.execute<Warning>(sql`
        SELECT * FROM export_subscription_warning_open(${row.account_id}::uuid,${row.organization_id}::uuid,
          ${row.cycle_anchor}::timestamptz)
      `)
      ).rows;
      if (!warning) return false;
      const to = email.parse(warning.email.trim());
      const language = toLocale(warning.locale);
      const date = new Intl.DateTimeFormat(dateLocales[language], { dateStyle: 'long', timeZone: 'UTC' }).format(
        new Date(`${warning.inactivity_date}T00:00:00.000Z`),
      );
      const result = await this.mail.sendOnceInTransaction(
        tx,
        {
          ruleCode: 'NOT-17',
          eventKey: `subscription-warning:${warning.warning_id}`,
          accountId: row.account_id,
          to,
          language,
          related: { type: 'export_subscription_pause_warning', id: warning.warning_id },
        },
        renderMail('NOT-17', language, { date, link: appLink(this.env.PUBLIC_URL, '/catalog/subscriptions') }),
      );
      const finish = await tx.execute<{ done: boolean }>(sql`
        SELECT export_subscription_warning_finish(${warning.warning_id}::uuid) AS done
      `);
      if (!finish.rows[0]?.done) throw new Error('Subscription warning receipt was not accepted');
      return result === 'sent';
    });
  }

  private transaction<T>(action: (tx: Database) => Promise<T>): Promise<T> {
    return this.db.transaction(
      async (raw) => {
        const tx = raw as unknown as Database;
        await boundLockWaits(tx);
        return action(tx);
      },
      { isolationLevel: 'read committed' },
    );
  }
}
