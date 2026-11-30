import {purgeLegacyCatalogExports} from '../modules/catalog/catalog-export-purge.js';
import { DeleteObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, lt, sql } from 'drizzle-orm';
import type pg from 'pg';
import type { PgBoss } from 'pg-boss';
import { AuditService } from '../common/audit.service.js';
import { ENV, type Env } from '../config/env.js';
import { DB, type Database, PG_POOL } from '../database/database.module.js';
import { boundLockWaits } from '../database/lock-waits.js';
import { withQueueTransaction } from '../database/transaction.js';
import {
  organizations,
  otpCodes,
  sessions,
  trustedDevices,
  userAccounts,
  authRateLimits,
  authSecurityEvents,
  authSyncState,
  revokedIdpSessions,
} from '../database/schema/index.js';
import { QUEUE, S3 } from '../infra/infra.module.js';
import { KeycloakAdminService, KeycloakRequestError } from '../modules/auth/keycloak-admin.service.js';
import { lockRegistrationIdentity } from '../modules/auth/identity-provisioning.service.js';
import { SessionService } from '../modules/auth/session.service.js';
import { sha256 } from '../modules/auth/crypto.js';
import { ManufacturerOnboardingService } from '../modules/registration/onboarding.service.js';
import { enqueueNotification } from '../notifications/enqueue.js';
import { appLink } from '../notifications/links.js';
import type { AccountJob, IdentityJob, IdentitySyncJob } from '../jobs/queues.js';

type SecurityEvent = Awaited<ReturnType<KeycloakAdminService['securityEvents']>>[number];

/** Пароль установлен или сменён: письмо установки пароля, сброс или новый пароль в профиле Keycloak. */
export function isPasswordEvent(event: SecurityEvent): boolean {
  return (
    event.type === 'UPDATE_PASSWORD' ||
    event.type === 'RESET_PASSWORD' ||
    (event.type === 'UPDATE_CREDENTIAL' && event.details?.credential_type === 'password')
  );
}

/**
 * Обработчики заданий. Каждый идемпотентен: pg-boss может повторить задание
 * после сбоя, и повтор не должен ничего удваивать (архитектура §8).
 */
@Injectable()
export class JobHandlers {
  private readonly logger = new Logger(JobHandlers.name);

  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(S3) private readonly s3: S3Client,
    @Inject(ENV) private readonly env: Env,
    private readonly audit: AuditService,
    private readonly keycloak: KeycloakAdminService,
    private readonly sessions: SessionService,
    private readonly onboarding: ManufacturerOnboardingService,
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(QUEUE) private readonly queue: PgBoss,
  ) {}

  async purgeSessions(): Promise<void> {
    const now = new Date();
    await this.db.delete(sessions).where(lt(sessions.expiresAt, now));
    await this.db.delete(otpCodes).where(lt(otpCodes.expiresAt, now));
    await this.db.delete(trustedDevices).where(lt(trustedDevices.expiresAt, now));
    await this.db.delete(authRateLimits).where(lt(authRateLimits.windowStart, new Date(Date.now() - 86_400_000)));
    await this.db
      .delete(authSecurityEvents)
      .where(lt(authSecurityEvents.createdAt, new Date(Date.now() - 32 * 86_400_000)));
    await this.db.delete(revokedIdpSessions).where(lt(revokedIdpSessions.expiresAt, now));
  }

  async sendPasswordEmail({ subject, initialOnly }: IdentityJob): Promise<void> {
    await withQueueTransaction(this.pool, async (tx) => {
      await boundLockWaits(tx);
      const [account] = await tx.select().from(userAccounts).where(eq(userAccounts.idpSubject, subject)).for('update');
      if (!account || account.state !== 'invited') return;
      // Legacy manufacturer jobs may lack the flag, including an original job deduplicated by a retry.
      // Their current role is checked under the same lock as delivery, so they cannot become resets.
      if (initialOnly || account.role === 'manufacturer') {
        if (
          account.role !== 'manufacturer' ||
          account.lastSignInAt !== null ||
          account.credentialsChangedAt !== null ||
          account.inactiveSince !== null
        )
          return;
        const [org] = await tx
          .select()
          .from(organizations)
          .where(eq(organizations.id, account.organizationId))
          .for('share');
        if (org?.type !== 'manufacturer') return;
        let pending: boolean;
        try {
          pending = await this.keycloak.awaitingInitialPasswordSetup(subject, account.email);
        } catch {
          // Unknown proof is retryable; no IdP response body or account data goes into job output.
          throw new Error('Initial invitation evidence unavailable');
        }
        if (!pending) return;
      }
      await this.keycloak.sendPasswordEmail(subject);
    });
  }

  async cleanupIdentity({ subject }: IdentityJob): Promise<void> {
    await withQueueTransaction(this.pool, async (tx) => {
      await tx.execute(sql`set transaction isolation level read committed`);
      await boundLockWaits(tx);
      await lockRegistrationIdentity(tx, subject);
      const [account] = await tx
        .select({ id: userAccounts.id })
        .from(userAccounts)
        .where(eq(userAccounts.idpSubject, subject));
      if (!account) await this.keycloak.deleteUser(subject);
    });
  }

  /**
   * Keycloak догоняет решение администратора (ADM-02, ADM-05, AUTH-06): всегда к текущей строке БД, а не
   * к данным задания — повтор, порядок заданий и задание после следующего действия сходятся к одному.
   * Аккаунт без субъекта (seed до первого входа) догонять нечего. Сбой Keycloak — повтор pg-boss.
   */
  async syncIdentity({ accountId, logout }: IdentitySyncJob): Promise<void> {
    const [account] = await this.db
      .select({ subject: userAccounts.idpSubject, state: userAccounts.state, email: userAccounts.email })
      .from(userAccounts)
      .where(eq(userAccounts.id, accountId));
    if (!account?.subject) return;
    try {
      await this.keycloak.updateUser(account.subject, { enabled: account.state !== 'blocked', email: account.email });
    } catch (error) {
      // Пользователь удалён в Keycloak: догонять нечего, повтор ничего не изменит. Прочие сбои — повтор.
      if (error instanceof KeycloakRequestError && error.status === 404) {
        this.logger.warn({ accountId }, 'identity-sync: user not found in Keycloak');
        return;
      }
      throw error;
    }
    if (logout) await this.keycloak.logoutUser(account.subject);
  }

  /**
   * Аккаунт стал inactive (AUTH-07, NOT-26): сеансы IdP завершаются, письмо NOT-01 ссылкой сброса (72 часа,
   * AUTH-01) — на языке атрибута `locale` пользователя Keycloak. Обязательное действие `UPDATE_PASSWORD`
   * пользователю не ставится — оно только в токене ссылки: иначе вход со старым паролем сразу просил бы новый
   * и возвращал аккаунт мимо ящика. Вход со старым паролем отклоняет BFF (`account_inactive`). Пользователь
   * остаётся включённым — иначе ссылка не сработает. Аккаунт уже не inactive или без субъекта — выход.
   * Повтор безвреден.
   */
  async sendInactivityReset({ accountId }: AccountJob): Promise<void> {
    const [account] = await this.db
      .select({ subject: userAccounts.idpSubject, state: userAccounts.state })
      .from(userAccounts)
      .where(eq(userAccounts.id, accountId));
    if (account?.state !== 'inactive' || !account.subject) return;
    await this.keycloak.logoutUser(account.subject);
    await this.keycloak.sendPasswordEmail(account.subject, ['UPDATE_PASSWORD']);
  }

  /**
   * Ссылка сброса пароля по действию администратора (решение владельца 30.11.2026, AUTH-08): письмо Keycloak
   * execute-actions `UPDATE_PASSWORD` в теме IMBC (`executeActions.ftl`), срок ссылки — 72 часа (AUTH-01), язык —
   * атрибут `locale`. Ссылку знает только Keycloak и ящик пользователя: ни администратору, ни в задание, ни в журнал
   * она не попадает. Сеансы не завершаются и пароль не меняется до перехода по ссылке. Аккаунт уже не active
   * (заблокирован, неактивен) или без субъекта — письма нет.
   */
  async sendAdminPasswordReset({ accountId }: AccountJob): Promise<void> {
    const [account] = await this.db
      .select({ subject: userAccounts.idpSubject, state: userAccounts.state })
      .from(userAccounts)
      .where(eq(userAccounts.id, accountId));
    if (account?.state !== 'active' || !account.subject) return;
    await this.keycloak.sendPasswordEmail(account.subject, ['UPDATE_PASSWORD']);
  }

  /** Файлы выгрузок хранятся 90 дней (OPR-23); запись о запуске остаётся. */
  async purgeExportFiles(): Promise<void> {
    const result=await purgeLegacyCatalogExports(this.db,this.env.S3_BUCKET_EXPORTS,this.env.S3_BUCKET_FILES,async(bucket,key)=>{
      await this.s3.send(new DeleteObjectCommand({Bucket:bucket,Key:key}));
    });
    if(result.failed)throw new Error(`Export cleanup: ${result.failed} objects remain for retry`);

  }

  /**
   * AUTH-04: Keycloak блокирует вход после 10 ошибок на 15 минут, но писем не шлёт.
   * Раз в минуту читаем его события: отзыв сеансов по смене пароля, профиль после установки пароля и
   * блокировки входа. Блокировка — задание `notify` NOT-03 и аудит `auth.locked_out` (`recordLockout`); письмо
   * отправляет диспетчер в своём задании, его сбои и повторы ленту событий не держат. Курсор сдвигается, когда
   * пакет обработан; сбой базы или очереди — исключение, курсор на месте, следующий опрос прочтёт пакет снова.
   */
  async keycloakEvents(): Promise<void> {
    const started = new Date();
    const cursor = await this.db.query.authSyncState.findFirst({ where: eq(authSyncState.name, 'keycloak-events') });
    const since = new Date(cursor ? cursor.checkedAt.getTime() - 5 * 60_000 : Date.now() - 30 * 86_400_000);
    const events = await this.keycloak.securityEvents(since);
    const ordered = events.sort((a, b) => a.time - b.time);
    // Самое раннее время установки пароля в пакете — момент появления профиля (registered_at, MAN-03).
    const passwordSet = new Map<string, Date>();
    for (const event of ordered) {
      if (!event.userId || event.error || !Number.isFinite(event.time)) continue;
      if (isPasswordEvent(event)) {
        await this.sessions.revokeForPasswordChange(
          event.userId,
          new Date(event.time),
          `password:${sha256(event.id ?? `${event.type}:${event.userId}:${event.time}`)}`,
        );
        if (!passwordSet.has(event.userId)) passwordSet.set(event.userId, new Date(event.time));
      }
    }
    // Профиль и чтение Adata — после всех отзывов пакета и до уведомлений: отзыв не ждёт онбординг.
    for (const [subject, at] of passwordSet) await this.onboardAfterPassword(subject, at);
    for (const event of ordered) {
      if (!event.userId || event.error || !Number.isFinite(event.time)) continue;
      if (event.type === 'USER_DISABLED_BY_TEMPORARY_LOCKOUT') await this.recordLockout(event.userId, event.time);
    }
    await this.db
      .insert(authSyncState)
      .values({ name: 'keycloak-events', checkedAt: started })
      .onConflictDoUpdate({ target: authSyncState.name, set: { checkedAt: started } });
  }

  /**
   * Блокировка входа (AUTH-04, NOT-26): одна транзакция — отметка события `lockout:<sha256(субъект:время)>` в
   * `auth_security_events`, задание `notify` NOT-03 (ключ события `<субъект>:<время>`, как в журнале писем) и
   * аудит `auth.locked_out`. Повтор того же события (повтор задания опроса, перекрытие пятиминутных окон,
   * параллельный опрос) упирается в отметку: второго задания и второй записи аудита нет. Аудит не зависит от
   * доставки письма. Отметки живут 32 дня (`purgeSessions`) — дольше самого длинного окна опроса (30 дней).
   */
  private async recordLockout(subject: string, time: number): Promise<void> {
    const eventKey = `${subject}:${time}`;
    await withQueueTransaction(this.pool, async (tx, queueDb) => {
      const [account] = await tx
        .select({ id: userAccounts.id, organizationId: userAccounts.organizationId })
        .from(userAccounts)
        .where(eq(userAccounts.idpSubject, subject));
      if (!account) return;
      const [fresh] = await tx
        .insert(authSecurityEvents)
        .values({ eventKey: `lockout:${sha256(eventKey)}` })
        .onConflictDoNothing()
        .returning();
      if (!fresh) return;
      await enqueueNotification(
        this.queue,
        {
          rule: 'NOT-03',
          eventKey,
          accountId: account.id,
          params: { minutes: '15', link: appLink(this.env.PUBLIC_URL, '/login') },
        },
        queueDb,
      );
      await this.audit.record(
        {
          userId: account.id,
          organizationId: account.organizationId,
          action: 'auth.locked_out',
          objectType: 'account',
          objectId: account.id,
          outcome: 'denied',
          isAccountEvent: true,
        },
        tx,
      );
    });
  }

  /**
   * Установка пароля создаёт Draft-профиль и принятие NDA (MAN-03, FC-02) и ставит одно чтение Adata
   * (IMBC-07) — одной транзакцией, без писем (NOT-23). Сбой не мешает отзыву сеансов, письмам NOT-03
   * и сдвигу курсора: следующий вход или повтор события в пятиминутном окне опроса создаст всё. Повтор
   * события — existing; попытку в quota_exhausted или not_configured он ставит снова (requeued).
   */
  private async onboardAfterPassword(subject: string, at: Date): Promise<void> {
    try {
      const [account] = await this.db
        .select({ id: userAccounts.id })
        .from(userAccounts)
        .where(eq(userAccounts.idpSubject, subject));
      if (account) await this.onboarding.onPasswordSet(account.id, 'password_set', at);
    } catch {
      this.logger.warn('onboarding: профиль после установки пароля не создан');
    }
  }

  /** Заглушки этапа 0: контракты заданий и расписание уже на месте, логика — в своих модулях. */
  async todo(queue: string): Promise<void> {
    this.logger.debug(`${queue}: обработчик ещё не реализован`);
  }
}
