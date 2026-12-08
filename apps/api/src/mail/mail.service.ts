import type { Locale } from '@imbc/contracts';
import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import type { Transporter } from 'nodemailer';
import {sql} from 'drizzle-orm';
import { ENV, type Env } from '../config/env.js';
import { DB, type Database } from '../database/database.module.js';
import { databaseErrorSummary } from '../database/pg-errors.js';
import { notification } from '../database/schema/index.js';
import { MAILER } from '../infra/infra.module.js';
import { notificationDedupKey, type NotificationRuleCode } from '../notifications/rules.js';
import type { RenderedMail } from './templates.js';

/** Запись журнала для одного письма: правило, событие, адрес, аккаунт, язык и объект события. */
export interface NotificationEntry {
  ruleCode: NotificationRuleCode | 'NEWS-DIGEST';
  eventKey: string;
  to: string;
  accountId: string | null;
  language: Locale;
  related?: { type: string; id: string };
}

/** Internal final proof may replace stale rendered bytes and their journal language together. */
export type NotificationDeliveryProof = boolean | { language: Locale; mail: RenderedMail };

const journalRow = (entry: NotificationEntry, to: string) => ({
  ruleCode: entry.ruleCode,
  recipientEmail: to,
  userAccountId: entry.accountId,
  language: entry.language,
  dedupKey: notificationDedupKey(entry.ruleCode, entry.eventKey, to),
  relatedObjectType: entry.related?.type ?? null,
  relatedObjectId: entry.related?.id ?? null,
});

/**
 * Отправка писем платформы через SMTP. На dev-стенде SMTP — Mailpit (письма видны в веб-интерфейсе),
 * на test/prod — почтовый релей IMBC (SMTP_URL с логином и TLS).
 * Каждое письмо — строка журнала `notification` (NOT-18): код входа (NOT-02) отправляет API сразу
 * (`sendImmediate`), остальные — worker через очередь `notify` и диспетчер (`sendOnce`).
 */
@Injectable()
export class MailService implements OnApplicationBootstrap {
  private readonly logger = new Logger(MailService.name);

  constructor(
    @Inject(MAILER) private readonly mailer: Transporter,
    @Inject(ENV) private readonly env: Env,
    @Inject(DB) private readonly db: Database,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    // Не блокируем старт: недоступный SMTP — предупреждение, письма повторит очередь.
    this.mailer
      .verify()
      .then(() => this.logger.log(`SMTP доступен (${new URL(this.env.SMTP_URL).host})`))
      .catch((error: unknown) => this.logger.warn(`SMTP недоступен: ${String(error)}`));
  }

  /**
   * Одно письмо на событие и адрес (NOT-18): строка журнала и отправка — одна транзакция. Ключ уже в
   * журнале — `duplicate`, письма нет; параллельная отправка того же ключа ждёт эту транзакцию и получает
   * `duplicate`. Сбой SMTP — откат строки и исключение: повтор задания отправит письмо. Дубль возможен
   * только при обрыве между приёмом письма SMTP и COMMIT (расхождение 14 плана этапа 2).
   */
  async sendOnce(entry: NotificationEntry, mail: RenderedMail): Promise<'sent' | 'duplicate'> {
    const outcome = await this.sendOnceGuarded(entry, mail, async () => true);
    if (outcome === 'skipped') throw new Error('Unexpected unguarded notification refusal');
    return outcome;
  }

  /** Rechecks need a current snapshot after waiting for an authority writer, even if the session defaults differ. */
  async sendOnceGuarded(
    entry: NotificationEntry,
    mail: RenderedMail,
    guard: (tx: Database) => Promise<NotificationDeliveryProof>,
  ): Promise<'sent' | 'duplicate' | 'skipped'> {
    const to = entry.to.trim();
    return this.db.transaction(async (tx) => {
      const proof = await guard(tx as unknown as Database);
      if (!proof || !(await optionalPortalMail(tx as unknown as Database,entry))) return 'skipped';
      const currentEntry = typeof proof === 'boolean' ? entry : { ...entry, language: proof.language };
      const currentMail = typeof proof === 'boolean' ? mail : proof.mail;
      const [claimed] = await tx
        .insert(notification)
        .values(journalRow(currentEntry, to))
        .onConflictDoNothing({ target: notification.dedupKey })
        .returning({ id: notification.id });
      if (!claimed) return 'duplicate';
      await this.deliver(currentEntry, to, currentMail);
      return 'sent';
    }, { isolationLevel: 'read committed' });
  }

  /** Stage7: content and language are resolved under the same current business/recipient locks as SMTP. */
  async sendCurrent(
    entry: Omit<NotificationEntry,'accountId'|'language'>,
    build: (tx: Database) => Promise<{mail: RenderedMail; accountId:string|null; language:Locale}|null>,
  ): Promise<'sent'|'duplicate'|'skipped'> {
    return this.db.transaction(async raw => {
      const current=await build(raw as unknown as Database);
      if(!current) return 'skipped';
      const actual={...entry,accountId:current.accountId,language:current.language},to=entry.to.trim();
      const key=notificationDedupKey(actual.ruleCode,actual.eventKey,to);
      await raw.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key},0))`);
      if((await raw.execute(sql`select id from notification where dedup_key=${key}`)).rows.length) return 'duplicate';
      await this.deliver(actual,to,current.mail);
      // SQL evaluates the platform clock after SMTP; raw driver timestamps are strings, not Drizzle Date objects.
      await raw.insert(notification).values({...journalRow(actual,to),sentAt:sql`quarterly_clock()`});
      return 'sent';
    });
  }

  /** Migration recipient receipt, current-language rendering and SMTP journal share the caller transaction. */
  async sendOnceInTransaction(
    tx: Database, entry: NotificationEntry, send: RenderedMail | (() => Promise<void>),
  ): Promise<'sent' | 'duplicate' | 'skipped'> {
    if (!(await optionalPortalMail(tx,entry))) return 'skipped';
    const to = entry.to.trim();
    const [claimed] = await tx.insert(notification).values(journalRow(entry, to))
      .onConflictDoNothing({ target: notification.dedupKey }).returning({ id: notification.id });
    if (!claimed) return 'duplicate';
    if (typeof send === 'function') await send();
    else await this.deliver(entry, to, send);
    return 'sent';
  }

  /**
   * Письмо, которого человек ждёт на экране (код входа NOT-02): ключ события уникален (id кода), так что
   * транзакция вокруг SMTP ничего не дедуплицирует, а соединение базы на время SMTP держала бы. Сначала
   * отправка — сбой SMTP уходит вызывающему (код отбрасывается, 503); затем строка журнала. Сбой записи
   * журнала после отправки — предупреждение без адреса: письмо ушло, вход не ломается.
   */
  async sendImmediate(entry: NotificationEntry, mail: RenderedMail): Promise<void> {
    const to = entry.to.trim();
    await this.deliver(entry, to, mail);
    try {
      await this.db
        .insert(notification)
        .values(journalRow(entry, to))
        .onConflictDoNothing({ target: notification.dedupKey });
    } catch (error) {
      this.logger.warn(
        databaseErrorSummary(error) ?? { error: error instanceof Error ? error.name : 'Error' },
        `notification ${entry.ruleCode}: письмо отправлено, строка журнала не записана`,
      );
    }
  }

  private async deliver(entry: NotificationEntry, to: string, mail: RenderedMail): Promise<void> {
    await this.mailer.sendMail({
      from: this.env.MAIL_FROM,
      to,
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
      headers: { 'X-IMBC-Notification': entry.ruleCode },
    });
  }
}

// Preserve historical migration boundaries and mandatory security mail. A preference is evaluated inside the send transaction.
async function optionalPortalMail(tx:Database,entry:NotificationEntry):Promise<boolean>{
  if(!entry.accountId||!['NOT-08','NOT-14','NOT-09','NOT-17'].includes(entry.ruleCode))return true;
  const installed=await tx.execute(sql`SELECT to_regprocedure('public.portal_notice_email_allowed(uuid,text)') IS NOT NULL AS yes`);
  if(!installed.rows[0]?.yes)return true;
  return (await tx.execute(sql`select public.portal_notice_email_allowed(${entry.accountId},${entry.ruleCode}) ok`)).rows[0]?.ok===true;
}
