import { catalogPolicySnapshot } from '../catalog/catalog-reader.js';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import type { DataClass, FilePurpose } from '@imbc/contracts';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { PgBoss } from 'pg-boss';
import { isUuid, notFound } from '../../common/actor-transaction.js';
import { AuditService } from '../../common/audit.service.js';
import { ProblemException } from '../../common/problem.js';
import { ENV, type Env } from '../../config/env.js';
import { DB, type Database } from '../../database/database.module.js';
import { fileObject, fileVersion } from '../../database/schema/index.js';
import { type QueueDb, transactionWasRolledBack } from '../../database/transaction.js';
import { QUEUE } from '../../infra/infra.module.js';
import type { AuthContext } from '../auth/auth.types.js';
import { catalogManufacturerFileDecision,manufacturerFileRule,denyAll, FILE_READ_RULES } from './file-access.js';
import { OBJECT_STORAGE, ObjectStorageError, type ObjectStorage, storageFailureSummary as failureSummary } from './object-storage.js';
import { FileReadCapacity, PRIVATE_FILE_READ_BUDGET, StoredContentCorrupt, verifyStoredContent } from './file-content.js';
import type { AcceptedUpload } from './upload.js';

/** Маршруты файлов, как их пишет в аудит отказ SessionGuard (`req.route.path`). */
export const FILE_ROUTES = {
  content: '/api/v1/files/:id/content',
  preview: '/api/v1/files/:id/preview',
} as const;

/** Типы и предел размера предпросмотра снимка (A-30, R17): миниатюра — исходный снимок без записи «скачано». */
export const FILE_PREVIEW_MEDIA_TYPES: readonly string[] = ['image/png', 'image/jpeg'];
export const FILE_PREVIEW_MAX_BYTES = 10 * 1024 * 1024;

const forbidden = () => new ProblemException(403, 'forbidden', 'Нет прав на этот файл');
/** Internal signal: unwind the read transaction before writing denial audit using the pool (GEN-09, AUD-01). */
class FileReadDenied extends Error {
  constructor(readonly fileObjectId: string) {
    super('File read denied');
  }
}
const contentUnavailable = () => new ProblemException(409, 'file_content_unavailable', 'Содержимое файла недоступно.');
const contentCorrupt = () => new ProblemException(409, 'file_content_corrupt', 'Содержимое файла не соответствует зарегистрированной версии.');
const storageUnavailable = () =>
  new ProblemException(503, 'storage_unavailable', 'Хранилище файлов недоступно. Попробуйте позже.');

/** Версия, которую пользователь вправе получить: заголовки ответа скачивания (и HEAD) без байтов. */
export interface FileDescription {
  originalName: string;
  mediaType: string;
  byteSize: number;
  versionNumber: number;
}

export interface OpenedFile extends FileDescription {
  stream: Readable;
}

/** Private file registration (DATA-05/06, GEN-09): accepted bytes are stored before the domain transaction.
 * Confirmed rollback with authoritative absence permits cleanup; unknown ACK preserves bytes.
 * GET and HEAD authorize the exact owner/version snapshot before verifying complete bytes and checksum.
 */
@Injectable()
export class FilesService {
  private readonly logger = new Logger(FilesService.name);

  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(QUEUE) _legacyQueueCompatibility: PgBoss,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    @Inject(ENV) private readonly env: Env,
    private readonly audit: AuditService,
  ) {}

  /**
   * Байты — в приватное хранилище под новым UUID (без имени файла, NFR-09), затем `run(storageKey)` — транзакция
   * действия. Подтверждённый rollback и отсутствие зарегистрированной версии позволяют удалить объект.
   * Неизвестный исход COMMIT/ROLLBACK сохраняет байты до reconciliation. Сбой удаления — предупреждение
   * без ключа и имени. `run` должен дождаться единственной регистрирующей транзакции действия.
   * Хранилище не приняло объект — 503 `storage_unavailable`, `run` не вызывается; объект, который хранилище
   * могло записать до сбоя ответа, тоже удаляется.
   */
  async withStagedObject<T>(upload: AcceptedUpload, run: (storageKey: string) => Promise<T>): Promise<T> {
    const storageKey = randomUUID();
    try {
      await this.storage.put(this.env.S3_BUCKET_FILES, storageKey, upload.bytes, upload.mediaType);
    } catch (error) {
      this.logger.warn(failureSummary(error), 'File upload: private storage unavailable');
      await this.discardStaged(storageKey);
      throw storageUnavailable();
    }
    try {
      return await run(storageKey);
    } catch (error) {
      // A rejected COMMIT acknowledgement does not prove a rollback. Keep the bytes until
      // later reconciliation; only a confirmed rollback and an authoritative absence permit cleanup.
      if (transactionWasRolledBack(error)) {
        try {
          const exists = await this.db
            .select({ id: fileVersion.id })
            .from(fileVersion)
            .where(eq(fileVersion.storageKey, storageKey))
            .limit(1);
          if (exists.length === 0) await this.discardStaged(storageKey);
        } catch {
          this.logger.warn('File upload: private bytes retained while registration is unknown');
        }
      } else this.logger.warn('File upload: private bytes retained while transaction outcome is unknown');
      throw error;
    }
  }

  /** Удаление приватного незарегистрированного объекта после отказа загрузки; сбой — предупреждение без ключа и имени. */
  private async discardStaged(storageKey: string): Promise<void> {
    try {
      await this.storage.remove(this.env.S3_BUCKET_FILES, storageKey);
    } catch (error) {
      this.logger.warn(failureSummary(error), 'File upload: private object not removed after failure');
    }
  }

  /** DATA-05/06: immutable metadata for accepted private bytes; no deferred scan job or state. */
  async recordNew(
    tx: Database,
    _queueDb: QueueDb,
    input: {
      organizationId: string | null;
      purpose: FilePurpose;
      dataClass: DataClass;
      uploadedBy: string;
      upload: AcceptedUpload;
      storageKey: string;
    },
  ): Promise<{ fileObjectId: string; versionId: string; versionNumber: 1 }> {
    const [object] = await tx
      .insert(fileObject)
      .values({ organizationId: input.organizationId, purpose: input.purpose, dataClass: input.dataClass })
      .returning({ id: fileObject.id });
    const versionId = await this.insertVersion(tx, _queueDb, object!.id, 1, input);
    return { fileObjectId: object!.id, versionId, versionNumber: 1 };
  }

  /**
   * Следующая версия файла (MAN-36): прежние остаются. Строка `file_object` блокируется `for update` —
   * параллельные версии одного файла получают номера по очереди (`max + 1`). Файла нет — 404.
   */
  async recordVersion(
    tx: Database,
    _queueDb: QueueDb,
    fileObjectId: string,
    input: { uploadedBy: string; upload: AcceptedUpload; storageKey: string },
  ): Promise<{ fileObjectId: string; versionId: string; versionNumber: number }> {
    if (!isUuid(fileObjectId)) throw notFound();
    const [object] = await tx
      .select({ id: fileObject.id })
      .from(fileObject)
      .where(and(eq(fileObject.id, fileObjectId), isNull(fileObject.purgeRequestedAt)))
      .for('update');
    if (!object) throw notFound();
    const [last] = await tx
      .select({ max: sql<number>`coalesce(max(${fileVersion.versionNumber}), 0)::int` })
      .from(fileVersion)
      .where(eq(fileVersion.fileObjectId, fileObjectId));
    const versionNumber = (last?.max ?? 0) + 1;
    const versionId = await this.insertVersion(tx, _queueDb, fileObjectId, versionNumber, input);
    return { fileObjectId, versionId, versionNumber };
  }

  private async insertVersion(
    tx: Database,
    _queueDb: QueueDb,
    fileObjectId: string,
    versionNumber: number,
    input: { uploadedBy: string; upload: AcceptedUpload; storageKey: string },
  ): Promise<string> {
    const { upload } = input;
    const [version] = await tx
      .insert(fileVersion)
      .values({
        fileObjectId,
        versionNumber,
        originalName: upload.originalName,
        byteSize: upload.bytes.length,
        declaredMediaType: upload.declaredMediaType,
        detectedMediaType: upload.mediaType,
        checksum: upload.checksum,
        uploadedBy: input.uploadedBy,
        storageKey: input.storageKey,
        storageVerifiedAt: sql`clock_timestamp()`,
      })
      .returning({ id: fileVersion.id });
    return version!.id;
  }

  /** Rights precede bounded full-byte verification; the downloaded audit precedes the HTTP body. */
  async open(auth: AuthContext, fileObjectId: string, version: number | null, ip: string | null,
    signal?: AbortSignal): Promise<OpenedFile> {
    let retained:Awaited<ReturnType<FilesService['readVerified']>>|undefined;
    try{
      const result=await this.authorizedOperation(auth,fileObjectId,version,ip,async(tx,row)=>{
        retained=await this.readVerified(row,auth.user.id,true,signal);
        await this.audit.record({userId:auth.user.id,organizationId:auth.user.organizationId,action:'file.downloaded',
          objectType:'file_version',objectId:row.id,diff:{versionNumber:row.versionNumber},ip},tx);
        return {row,verified:retained};
      });
      const stream=Readable.from([result.verified.bytes!]);
      const deadline=setTimeout(()=>stream.destroy(),120_000);deadline.unref();
      const release=()=>{clearTimeout(deadline);result.verified.release();};
      stream.once('end',release);stream.once('close',release);stream.once('error',release);
      return {stream,...description(result.row)};
    }catch(error){retained?.release();throw error;}
  }

  /**
   * Предпросмотр снимка (A-30, решение R17 в delta-v1.4 OPR-12): те же права, тот же снимок полномочий, проверка
   * байтов и бюджет чтения, что у `open`, но без аудита `file.downloaded` — миниатюра в сетке не скачивание.
   * Отказ в правах пишется в аудит так же, как у `open`. Только PNG/JPEG до 10 МБ: тип и размер проверяются до
   * чтения хранилища (415 `file_type_not_allowed`, 413 `file_too_large` — коды из FILE_PROBLEM_CODES).
   */
  async preview(auth: AuthContext, fileObjectId: string, version: number | null, ip: string | null,
    signal?: AbortSignal): Promise<OpenedFile> {
    let retained: Awaited<ReturnType<FilesService['readVerified']>> | undefined;
    try {
      const result = await this.authorizedOperation(auth, fileObjectId, version, ip, async (_tx, row) => {
        if (!FILE_PREVIEW_MEDIA_TYPES.includes(row.detectedMediaType ?? ''))
          throw new ProblemException(415, 'file_type_not_allowed', 'Предпросмотр доступен только для снимков PNG и JPEG.');
        if (row.byteSize > FILE_PREVIEW_MAX_BYTES)
          throw new ProblemException(413, 'file_too_large', 'Снимок слишком большой для предпросмотра.');
        retained = await this.readVerified(row, auth.user.id, true, signal);
        return { row, verified: retained };
      });
      const stream = Readable.from([result.verified.bytes!]);
      const deadline = setTimeout(() => stream.destroy(), 120_000); deadline.unref();
      const release = () => { clearTimeout(deadline); result.verified.release(); };
      stream.once('end', release); stream.once('close', release); stream.once('error', release);
      return { stream, ...description(result.row) };
    } catch (error) { retained?.release(); throw error; }
  }

  /** HEAD authorizes and verifies complete bytes under the same current authority snapshot. */
  async describe(auth:AuthContext,fileObjectId:string,version:number|null,ip:string|null,signal?:AbortSignal):Promise<FileDescription>{
    return this.authorizedOperation(auth,fileObjectId,version,ip,async(_tx,row)=>{
      const verified=await this.readVerified(row,auth.user.id,false,signal);
      try{return description(row);}finally{verified.release();}
    });
  }

  private async readVerified(row: { storageKey: string; byteSize: number; checksum: string }, actorId: string,
    collect: boolean, signal?: AbortSignal): Promise<{ bytes: Buffer | null; release: () => void }> {
    let release: (() => void) | undefined;
    try {
      release = PRIVATE_FILE_READ_BUDGET.acquire(actorId, row.byteSize);
      const bytes = await verifyStoredContent(this.storage, this.env.S3_BUCKET_FILES, row.storageKey, row, collect, { signal });
      return { bytes, release };
    } catch (error) {
      release?.();
      this.logger.warn(failureSummary(error), 'Private file content verification failed');
      if (error instanceof StoredContentCorrupt) throw contentCorrupt();
      if (error instanceof ObjectStorageError && error.missing) throw contentUnavailable();
      if (error instanceof FileReadCapacity || error instanceof ObjectStorageError) throw storageUnavailable();
      throw storageUnavailable();
    }
  }

  /** GEN-09: current actor, scoped owner and exact version share one consistent read snapshot. */
  private async authorizedOperation<T>(auth:AuthContext,fileObjectId:string,version:number|null,ip:string|null,
    run:(tx:Database,row:Awaited<ReturnType<FilesService['authorizeInTransaction']>>)=>Promise<T>):Promise<T>{
    if (!isUuid(fileObjectId)) throw notFound();
    // GEN-09: owner state and selected version share one read snapshot. Otherwise a freeze/replacement between
    // the owner check and version query could turn a working-owner permission into a post-submission latest read.
    try {
      return await catalogPolicySnapshot(this.db,async tx=>{
        await tx.execute(sql`set local lock_timeout='5s'`);
        const row=await this.authorizeInTransaction(tx,auth,fileObjectId,version);return run(tx,row);
      });
    } catch (error) {
      if (!(error instanceof FileReadDenied)) throw error;
      // The transaction has rolled back and returned its checkout before audit requests a connection.
      // Keeping both at once would deadlock a one-connection pool or a full pool of simultaneous denials.
      try {
        await this.audit.record({
          userId: auth.user.id,
          organizationId: auth.user.organizationId,
          action: 'file.read',
          objectType: 'file_object',
          objectId: error.fileObjectId,
          outcome: 'denied',
          ip,
        });
      } catch (auditError) {
        // Сбой записи не подменяет отказ ошибкой 500: в журнал — сводка, наружу — 403.
        this.logger.error(failureSummary(auditError), 'Denied file read audit failed');
      }
      throw forbidden();
    }
  }

  private async authorizeInTransaction(tx: Database, auth: AuthContext, fileObjectId: string, version: number | null) {
    const actor = (await tx.execute<{ role: string; organizationId: string; organizationType: string }>(sql`
      select a.role,a.organization_id as "organizationId",o.type as "organizationType"
      from user_accounts a join organizations o on o.id=a.organization_id
      where a.id=${auth.user.id} and a.state='active' for share of a,o`)).rows[0];
    if (!actor || actor.role !== auth.user.role || actor.organizationId !== auth.user.organizationId
      || actor.organizationType !== auth.user.organizationType) throw new FileReadDenied(fileObjectId);
    const [file] = await tx
      .select({
        id: fileObject.id,
        organizationId: fileObject.organizationId,
        purpose: fileObject.purpose,
        dataClass: fileObject.dataClass,
      })
      .from(fileObject)
      .where(and(eq(fileObject.id, fileObjectId), isNull(fileObject.purgeRequestedAt)));
    if (!file) throw notFound();

    const rule = FILE_READ_RULES[file.purpose] ?? denyAll;
    const currentCatalog=rule===manufacturerFileRule&&(await (await import('../../common/policy.js')).policyForTransaction(tx)).can(auth.user.role,'catalog.search','a_register')==='visible'&&
      (await tx.execute<{present:boolean}>(sql`select to_regclass('catalog_projection_section') is not null as present`)).rows[0]?.present===true;
    const decision = currentCatalog?await catalogManufacturerFileDecision(tx,file):await rule({ tx, auth, file });
    if (!decision.allowed) throw new FileReadDenied(file.id);

    const [row] = await tx
      .select({
        id: fileVersion.id,
        versionNumber: fileVersion.versionNumber,
        originalName: fileVersion.originalName,
        byteSize: fileVersion.byteSize,
        detectedMediaType: fileVersion.detectedMediaType,
        storageVerifiedAt: fileVersion.storageVerifiedAt,
        checksum: fileVersion.checksum,
        storageKey: fileVersion.storageKey,
      })
      .from(fileVersion)
      .where(
        and(
          eq(fileVersion.fileObjectId, file.id),
          decision.versions === 'latest' ? undefined : inArray(fileVersion.id, [...decision.versions]),
          version === null ? undefined : eq(fileVersion.versionNumber, version),
        ),
      )
      .orderBy(desc(fileVersion.versionNumber))
      .limit(1);
    if (!row) throw notFound();
    if (row.storageVerifiedAt === null) throw contentUnavailable();
    return row;
  }
}

const description = (row: {
  originalName: string;
  detectedMediaType: string | null;
  byteSize: number;
  versionNumber: number;
}): FileDescription => ({
  originalName: row.originalName,
  mediaType: row.detectedMediaType ?? 'application/octet-stream',
  byteSize: row.byteSize,
  versionNumber: row.versionNumber,
});
