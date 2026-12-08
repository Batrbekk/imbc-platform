import { NewsDigestJob } from './news-digest.job.js';
import {SmeJournalWorker} from '../modules/due-diligence/sme-journal-worker.js';
import {FreshnessWorker} from '../modules/freshness/freshness.worker.js';
import { MigrationInvitesModule } from '../modules/migration-invites/migration-invites.module.js';
import { MigrationInvitesService } from '../modules/migration-invites/migration-invites.service.js';
import { Inject, Logger, Module, type OnApplicationBootstrap } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { httpLoggerOptions } from '../common/logging.js';
import type { PgBoss } from 'pg-boss';
import { AuditModule } from '../common/audit.service.js';
import { PolicyModule } from '../common/policy.js';
import { ConfigModule } from '../config/config.module.js';
import { ENV, type Env } from '../config/env.js';
import { DB, DatabaseModule, type Database } from '../database/database.module.js';
import { redactDatabaseError } from '../database/pg-errors.js';
import { InfraModule, QUEUE } from '../infra/infra.module.js';
import { MailService } from '../mail/mail.service.js';
import { ADATA_DEFAULT_TIMING } from '../modules/adata/adata.client.js';
import { AdataDispatcher } from '../modules/adata/adata-dispatcher.js';
import { AdataScheduler } from '../modules/adata/adata.scheduler.js';
import { KeycloakAdminService } from '../modules/auth/keycloak-admin.service.js';
import { SessionService } from '../modules/auth/session.service.js';
import { ProfilesService } from '../modules/profiles/profiles.service.js';
import { EOndirisWorkerModule } from '../modules/e-ondiris/e-ondiris-worker.module.js';
import { EOndirisWorker } from '../modules/e-ondiris/worker.js';
import { EOndirisReadScheduler } from '../modules/e-ondiris/read-scheduler.js';
import { MainSourceWorkerModule } from '../modules/profiles/main-source-worker.module.js';
import { MainSourceWorker } from '../modules/profiles/main-source-worker.js';
import { DiligenceWorker } from '../modules/due-diligence/diligence-worker.js';
import { DiligenceWorkerModule } from '../modules/due-diligence/diligence-worker.module.js';
import { CatalogProjectionRefreshService } from '../modules/due-diligence/catalog-projection-refresh.service.js';
import { SiteSurveyNoticeWorker } from '../modules/site-survey/site-survey-notice.worker.js';
import { FilePublicationReconciliationService } from '../modules/site-survey/file-publication-reconciliation.service.js';
import { CooperationSchemaService } from '../modules/operator-cooperation/cooperation-schema.service.js';
import { ManufacturerOnboardingService } from '../modules/registration/onboarding.service.js';
import {
  ADATA_QUEUE_OPTIONS,
  E_ONDIRIS_DAILY_QUEUE_OPTIONS,
  E_ONDIRIS_PROFILE_READ_QUEUE_OPTIONS,
  FILE_CLEANUP_QUEUE_OPTIONS,
  NOTIFY_QUEUE_OPTIONS,
  PLATFORM_TZ,
  QUEUES,
  type QueueName,
  SCHEDULES,
} from '../jobs/queues.js';
import { NOTIFICATION_RENDERER, NotificationDispatcher } from '../notifications/dispatcher.js';
import { createDatabaseNotificationRenderer } from '../notifications/database-renderer.js';
import { DEFAULT_RECIPIENT_RESOLVERS, RECIPIENT_RESOLVERS } from '../notifications/recipients.js';
import { AccountInactivityJob } from './account-inactivity.job.js';
import { ADATA_CLIENT_FACTORY, ADATA_TIMING, AdataPrefillJob, defaultAdataClientFactory } from './adata-prefill.job.js';
import { CatalogService } from '../modules/catalog/catalog.service.js';
import { CatalogDeliveryService } from '../modules/catalog/catalog-delivery.service.js';
import { ExportSubscriptionExecutionService } from '../modules/catalog/export-subscription-execution.service.js';
import { ExportSubscriptionWarningJob } from './export-subscription-warning.job.js';
import { FileCleanupJob } from './file-cleanup.job.js';
import { JobHandlers } from './handlers.service.js';

@Module({
  imports: [
    ConfigModule,
    LoggerModule.forRootAsync({
      inject: [ENV],
      useFactory: (env: Env) => ({
        pinoHttp: httpLoggerOptions(env),
      }),
    }),
    DatabaseModule,
    MigrationInvitesModule,
    PolicyModule,
    InfraModule,
    AuditModule,
    EOndirisWorkerModule,
    MainSourceWorkerModule,
    DiligenceWorkerModule,
  ],
  providers: [
    NewsDigestJob,
    SmeJournalWorker,
    FreshnessWorker,
    JobHandlers,
    CatalogProjectionRefreshService,
    SiteSurveyNoticeWorker,
    FilePublicationReconciliationService,
    CooperationSchemaService,
    MailService,
    KeycloakAdminService,
    SessionService,
    AdataScheduler,
    EOndirisReadScheduler,
    AdataDispatcher,
    ProfilesService,
    ManufacturerOnboardingService,
    AdataPrefillJob,
    AccountInactivityJob,
    FileCleanupJob,
    CatalogService,
    CatalogDeliveryService,
    ExportSubscriptionExecutionService,
    ExportSubscriptionWarningJob,
    // Письма событий (раздел 8.2): получатели по правилам-данным, тексты из языковых файлов.
    NotificationDispatcher,
    { provide: RECIPIENT_RESOLVERS, useValue: DEFAULT_RECIPIENT_RESOLVERS },
    {
      provide: NOTIFICATION_RENDERER,
      inject: [DB, ENV],
      useFactory: (db: Database, env: Env) => createDatabaseNotificationRenderer(db, env.PUBLIC_URL),
    },
    { provide: ADATA_CLIENT_FACTORY, useValue: defaultAdataClientFactory },
    { provide: ADATA_TIMING, useValue: ADATA_DEFAULT_TIMING },
  ],
})
export class WorkerModule implements OnApplicationBootstrap {
  private readonly logger = new Logger('Worker');

  constructor(
    @Inject(QUEUE) private readonly boss: PgBoss,
    private readonly handlers: JobHandlers,
    private readonly freshness: FreshnessWorker,
    private readonly migrationInvites: MigrationInvitesService,
    private readonly adataPrefill: AdataPrefillJob,
    private readonly adataDispatch: AdataDispatcher,
    private readonly inactivity: AccountInactivityJob,
    private readonly notifications: NotificationDispatcher,
    private readonly fileCleanup: FileCleanupJob,
    private readonly subscriptionExports: ExportSubscriptionExecutionService,
    private readonly eOndiris: EOndirisWorker,
    private readonly mainSource: MainSourceWorker,
    private readonly diligence: DiligenceWorker,
    private readonly catalogProjection: CatalogProjectionRefreshService,
    private readonly siteSurvey: SiteSurveyNoticeWorker,
    private readonly filePublication: FilePublicationReconciliationService,
    private readonly subscriptionWarnings: ExportSubscriptionWarningJob,
    private readonly newsDigest: NewsDigestJob,
    private readonly journal: SmeJournalWorker,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.filePublication.initialize();
    const h = this.handlers;
    const routes: Record<QueueName, (data: never) => Promise<unknown>> = {
      [QUEUES.fileCleanup]: (d) => this.fileCleanup.run(d),
      [QUEUES.fileCleanupSweep]: async () => {
        await this.fileCleanup.sweep();
      },
      // Задание проверяется схемой (только id, код правила и параметры, без адресов). Постоянный отказ —
      // строка журнала и завершение без повторов, причина — в output задания; сбой SMTP или базы — повтор
      // (NOTIFY_QUEUE_OPTIONS).
      [QUEUES.notify]: (d) =>
        (d as {rule?:unknown}|null)?.rule==='NOT-11' ? this.siteSurvey.runJob(d) : (['NOT-06','NOT-12','NOT-15','NOT-16'] as unknown[]).includes((d as {rule?:unknown}|null)?.rule) ? this.freshness.runJob(d) : this.notifications.runJob(d),
      [QUEUES.siteSurveyRefresh]: async () => {
        let result: Awaited<ReturnType<SiteSurveyNoticeWorker['refreshPending']>>;
        try {
          await this.filePublication.reconcilePending({ runtime: true });
        } finally {
          result = await this.siteSurvey.refreshPending();
        }
        return result;
      },
      [QUEUES.migrationProvision]: (d) => this.migrationInvites.provision(d),
      [QUEUES.migrationDeliver]: (d) => this.migrationInvites.deliver(d),
      [QUEUES.sendPasswordEmail]: (d) => h.sendPasswordEmail(d),
      [QUEUES.cleanupIdentity]: (d) => h.cleanupIdentity(d),
      // Очередь письма сброса создаётся раньше задания неактивности, которое её наполняет (AUTH-07).
      [QUEUES.inactivityReset]: (d) => h.sendInactivityReset(d),
      [QUEUES.adminPasswordReset]: (d) => h.sendAdminPasswordReset(d),
      // Без аргумента: «сейчас» — часы worker; данные задания расписания в run не передаются.
      [QUEUES.accountInactivity]: async () => {
        await this.inactivity.run();
      },
      [QUEUES.certificateExpiry]: () => this.freshness.refreshCertificates(),
      [QUEUES.purgeSessions]: () => h.purgeSessions(),
      [QUEUES.purgeExportFiles]: async () => {
        const result = await this.subscriptionExports.purgeExpiredAndAbandoned();
        await h.purgeExportFiles();
        if (result.failed) throw new Error('Subscription export cleanup deferred');
      },
      [QUEUES.refreshCatalog]: (d) => this.catalogProjection.refresh(d),
      [QUEUES.buildExport]: () => this.subscriptionExports.runDue(),
      [QUEUES.updateStatus]: () => this.freshness.refresh(),
      [QUEUES.keycloakEvents]: () => h.keycloakEvents(),
      [QUEUES.activitySnapshotWeekly]: () => this.freshness.snapshot('week'),
      [QUEUES.activitySnapshotMonthly]: () => this.freshness.snapshot('month'),
      [QUEUES.runSubscriptions]: async () => {
        const runs = await this.subscriptionExports.runDue();
        const notices = await this.subscriptionExports.deliverNotices();
        if (runs.failed || notices.failed) throw new Error('Subscription export processing deferred');
        return { runs, notices };
      },
      [QUEUES.newsDigest]: () => this.newsDigest.run(),
      [QUEUES.subscriptionWarnings]: async () => {
        const result = await this.subscriptionWarnings.run();
        if (result.failed) throw new Error('Subscription warning delivery deferred');
      },
      [QUEUES.adataPrefill]: (d) => this.adataPrefill.run(d),
      [QUEUES.adataDispatch]: () => this.adataDispatch.run(),
      [QUEUES.identitySync]: (d) => h.syncIdentity(d),
      [QUEUES.eOndirisDaily]: () => this.eOndiris.daily(),
      [QUEUES.eOndirisProfileRefresh]: () => this.eOndiris.refreshPending(),
      [QUEUES.eOndirisProfileRead]: (d) => this.eOndiris.readProfile(d),
      [QUEUES.mainSourceRefresh]: () => this.mainSource.refreshPending(),
      [QUEUES.diligenceRefresh]: async () => {const result=await this.diligence.refreshPending();await this.journal.refreshPending();return result},
    };

    for (const [queue, run] of Object.entries(routes) as [QueueName, (data: never) => Promise<unknown>][]) {
      await this.boss.createQueue(
        queue,
        queue === QUEUES.adataPrefill
          ? ADATA_QUEUE_OPTIONS
          : queue === QUEUES.eOndirisProfileRead || queue === QUEUES.eOndirisDaily
            ? queue === QUEUES.eOndirisDaily
              ? E_ONDIRIS_DAILY_QUEUE_OPTIONS
              : E_ONDIRIS_PROFILE_READ_QUEUE_OPTIONS
            : queue === QUEUES.fileCleanup
            ? FILE_CLEANUP_QUEUE_OPTIONS
            : queue === QUEUES.notify
              ? NOTIFY_QUEUE_OPTIONS
              : {
                  retryLimit:
                    queue === QUEUES.sendPasswordEmail ||
                    queue === QUEUES.migrationProvision ||
                    queue === QUEUES.migrationDeliver ||
                    queue === QUEUES.cleanupIdentity ||
                    queue === QUEUES.inactivityReset ||
                    queue === QUEUES.adminPasswordReset
                      ? 10
                      : 5,
                  retryBackoff: true,
                  retryDelay: 30,
                },
      );
      await this.boss.work(queue, async (jobs) => {
        try {
          let output: unknown;
          for (const job of jobs) output = await run(job.data as never);
          // pg-boss сохраняет безопасный итог уведомлений и источника (без адресов/исходных данных);
          // остальные очереди результата не отдают, как раньше.
          return queue === QUEUES.notify ||
            queue === QUEUES.siteSurveyRefresh ||
            queue === QUEUES.eOndirisDaily ||
            queue === QUEUES.eOndirisProfileRefresh ||
            queue === QUEUES.eOndirisProfileRead ||
            queue === QUEUES.mainSourceRefresh
            ? output
            : undefined;
        } catch (error) {
          // pg-boss сохраняет ошибку обработчика в output задания: у ошибки базы — только сводка (NFR-11).
          throw redactDatabaseError(error);
        }
      });
    }
    for (const s of SCHEDULES) {
      await this.boss.schedule(s.queue, s.cron, null, { tz: PLATFORM_TZ, ...s.job });
    }
    this.logger.log(`очередей: ${Object.keys(routes).length}, расписаний: ${SCHEDULES.length} (${PLATFORM_TZ})`);
  }
}
