import {
  type OrgChartSampleCurrent,
  orgChartSampleCurrentSchema,
  type OrgChartSampleState,
  orgChartSampleStateSchema,
  type OrgChartSampleUpload,
  orgChartSampleUploadSchema,
} from '@imbc/contracts';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import type pg from 'pg';
import { actorTransaction, notFound } from '../../common/actor-transaction.js';
import { AuditService } from '../../common/audit.service.js';
import { ProblemException } from '../../common/problem.js';
import { parseResponse } from '../../common/response.js';
import { DB, type Database, PG_POOL } from '../../database/database.module.js';
import { databaseErrorSummary } from '../../database/pg-errors.js';
import { fileVersion, orgChartSample } from '../../database/schema/index.js';
import type { AuthContext, AuthUser } from '../auth/auth.types.js';
import { type FileDescription, FilesService, type OpenedFile } from './files.service.js';
import { orgChartSampleAccess } from './org-chart-sample.rules.js';
import { policyForTransaction } from '../../common/policy.js';
import type { AcceptedUpload } from './upload.js';

/** Маршруты образца, как их пишут в аудит отказ SessionGuard (`req.route.path`) и `actorTransaction`. */
export const ORG_CHART_SAMPLE_ROUTES = {
  /** GET — состояние (`reference.read`), POST — загрузка (`reference.manage`). */
  sample: '/api/v1/org-chart-sample',
  /** GET — описание текущего образца; без действия матрицы, доступ — `orgChartSampleAccess`. */
  current: '/api/v1/org-chart-sample/current',
  /** GET и HEAD — байты текущего образца; без действия матрицы, доступ — `orgChartSampleAccess`. */
  currentContent: '/api/v1/org-chart-sample/current/content',
} as const;

const logger = new Logger('OrgChartSample');

const forbidden = () => new ProblemException(403, 'forbidden', 'Нет прав на образец оргструктуры');

/** Последняя версия файла образца — её же отдаёт скачивание без `?version`. */
const latestVersion = and(
  eq(fileVersion.fileObjectId, orgChartSample.fileObjectId),
  sql`${fileVersion.versionNumber} = (select max(fv.version_number) from file_version fv
        where fv.file_object_id = ${orgChartSample.fileObjectId})`,
);

/** Current sample: the newest atomically activated row has registered private content. */
const currentAvailable = and(eq(orgChartSample.isCurrent, true), sql`${fileVersion.storageVerifiedAt} is not null`);

/**
 * Образец оргструктуры (ADM-11, MAN-19): загружает администратор (`reference.manage`), видят администратор и
 * директор (`reference.read`), производитель — только текущий (`orgChartSampleAccess`). Загрузка — единый путь
 * файла (`FilesService`): приватные байты, запись файла и активация текущего образца фиксируются атомарно
 * вместе с аудитом (DATA-06). Скачивание — `GET /api/v1/files/:id/content` по
 * `orgChartSampleReadRule` или стабильная ссылка `GET /api/v1/org-chart-sample/current/content`.
 */
@Injectable()
export class OrgChartSampleService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    private readonly files: FilesService,
    private readonly audit: AuditService,
  ) {}

  /** Current-only administrative metadata. Earlier samples remain stored history. */
  async state(): Promise<OrgChartSampleState> {
    const row = await this.findCurrent();
    return parseResponse(orgChartSampleStateSchema, {
      current: row ? { fileId: row.fileId, originalName: row.originalName, byteSize: row.byteSize,
        mediaType: row.mediaType ?? 'application/octet-stream', uploadedAt: row.uploadedAt.toISOString(),
        contentAvailable: true } : null,
    }, 'образец оргструктуры');
  }

  /**
   * Описание текущего образца для ссылки «Скачать» (MAN-19): имя, размер, тип, время загрузки — без id файла,
   * прежних образцов. Роли без доступа (`orgChartSampleAccess` — null) — 403 и `file.read` `denied` с
   * маршрутом `current`.
   * Текущего зарегистрированного образца нет — `current: null`.
   */
  async current(user: AuthUser, ip: string | null): Promise<OrgChartSampleCurrent> {
    if (!orgChartSampleAccess(user.role, await policyForTransaction(this.db)))
      await this.deny(user, ORG_CHART_SAMPLE_ROUTES.current, ip);
    const row = await this.findCurrent();
    return parseResponse(
      orgChartSampleCurrentSchema,
      {
        current: row
          ? {
              originalName: row.originalName,
              byteSize: row.byteSize,
              mediaType: row.mediaType ?? 'application/octet-stream',
              uploadedAt: row.uploadedAt.toISOString(),
            }
          : null,
      },
      'текущий образец оргструктуры',
    );
  }

  /**
   * Байты текущего образца (стабильная ссылка, id файла не раскрывается): доступ — `orgChartSampleAccess`
   * (null — 403 и `file.read` `denied` с маршрутом `currentContent`), текущего нет — 404, затем `FilesService.open`
   * с его правом, проверкой фактических байтов и аудитом `file.downloaded` (GEN-09, DATA-05, NFR-09).
   */
  async openCurrent(auth: AuthContext, ip: string | null, signal?: AbortSignal): Promise<OpenedFile> {
    const current = await this.locateCurrent(auth.user, ip);
    return this.files.open(auth, current.fileId, current.versionNumber, ip, signal);
  }

  /** Те же проверки и заголовки, что у `openCurrent`, с проверкой байтов без тела ответа и без «скачано» — для HEAD. */
  async describeCurrent(auth: AuthContext, ip: string | null, signal?: AbortSignal): Promise<FileDescription> {
    const current = await this.locateCurrent(auth.user, ip);
    return this.files.describe(auth, current.fileId, current.versionNumber, ip, signal);
  }

  private async locateCurrent(user: AuthUser, ip: string | null) {
    if (!orgChartSampleAccess(user.role, await policyForTransaction(this.db)))
      await this.deny(user, ORG_CHART_SAMPLE_ROUTES.currentContent, ip);
    const current = await this.findCurrent();
    if (!current) throw notFound();
    return current;
  }

  private async findCurrent() {
    const [row] = await this.db
      .select({
        fileId: orgChartSample.fileObjectId,
        versionNumber: fileVersion.versionNumber,
        originalName: fileVersion.originalName,
        byteSize: fileVersion.byteSize,
        mediaType: fileVersion.detectedMediaType,
        uploadedAt: orgChartSample.uploadedAt,
      })
      .from(orgChartSample)
      .innerJoin(fileVersion, latestVersion)
      .where(currentAvailable)
      .limit(1);
    return row;
  }

  /**
   * Отказ роли без доступа к образцам: `file.read` `denied` с маршрутом — `objectType: 'route'`, `objectId` —
   * шаблон пути, как у отказа SessionGuard по `@Can`; по записи видно, какой маршрут отказал. Текущий образец для
   * отказа не ищется, id файла нет. Сбой записи не подменяет 403 ошибкой 500: в журнал — сводка ошибки базы
   * (как `auditActorDenial`).
   */
  private async deny(user: AuthUser, route: string, ip: string | null): Promise<never> {
    try {
      await this.audit.record({
        userId: user.id,
        organizationId: user.organizationId,
        action: 'file.read',
        objectType: 'route',
        objectId: route,
        outcome: 'denied',
        ip,
      });
    } catch (error) {
      logger.error(databaseErrorSummary(error) ?? error, 'Denied organisation chart sample read audit failed');
    }
    throw forbidden();
  }

  /** ADM-11: accepted private bytes, registration, current activation and audit commit together. */
  async upload(actor: AuthUser, upload: AcceptedUpload, ip: string | null): Promise<OrgChartSampleUpload> {
    return this.files.withStagedObject(upload, (storageKey) =>
      actorTransaction(
        this.pool,
        this.audit,
        actor,
        { route: ORG_CHART_SAMPLE_ROUTES.sample, ip, action: 'reference.manage' },
        async (tx, queueDb) => {
          // Stable serialization also works before the first sample row exists.
          await tx.execute(sql`select pg_advisory_xact_lock(7301611, 19)`);
          const { fileObjectId } = await this.files.recordNew(tx, queueDb, {
            organizationId: actor.organizationId,
            purpose: 'organisation_chart_sample',
            dataClass: 'e_administration',
            uploadedBy: actor.id,
            upload,
            storageKey,
          });
          const [sample] = await tx
            .insert(orgChartSample)
            .values({ fileObjectId, uploadedBy: actor.id, uploadedAt: sql`clock_timestamp()`, isCurrent: false })
            .returning({ id: orgChartSample.id, uploadedAt: orgChartSample.uploadedAt });
          const previous = (await tx.execute<{ fileId: string }>(sql`
            select file_object_id as "fileId" from org_chart_sample where is_current for update`)).rows[0];
          await tx.execute(sql`update org_chart_sample set is_current=false where is_current`);
          await tx.execute(sql`update org_chart_sample set is_current=true where id=(
            select id from org_chart_sample order by uploaded_at desc,id desc limit 1)`);
          await this.audit.record({ userId: actor.id, organizationId: actor.organizationId,
            action: 'org_chart_sample.current_changed', objectType: 'org_chart_sample', objectId: sample!.id,
            diff: { from: previous?.fileId ?? null, to: fileObjectId }, ip }, tx);
          await this.audit.record(
            {
              userId: actor.id,
              organizationId: actor.organizationId,
              action: 'org_chart_sample.uploaded',
              objectType: 'org_chart_sample',
              objectId: sample!.id,
              diff: { fileObjectId },
              isAccountEvent: false,
              ip,
            },
            tx,
          );
          // Разбор ответа — до COMMIT: отказ схемы откатывает строки, и приватный незарегистрированный объект удаляется только после доказанного отката.
          return parseResponse(
            orgChartSampleUploadSchema,
            {
              upload: {
                fileId: fileObjectId,
                originalName: upload.originalName,
                byteSize: upload.bytes.length,
                mediaType: upload.mediaType,
                contentAvailable: true,
                uploadedAt: sample!.uploadedAt.toISOString(),
              },
            },
            'загрузка образца оргструктуры',
          );
        },
      ),
    );
  }
}
