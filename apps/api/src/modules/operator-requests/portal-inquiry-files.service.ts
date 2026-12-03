import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { isAllowedMediaType, MAX_FILE_BYTES } from '@imbc/contracts';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type pg from 'pg';
import { isUuid, notFound } from '../../common/actor-transaction.js';
import { AuditService } from '../../common/audit.service.js';
import { ProblemException } from '../../common/problem.js';
import { ENV, type Env } from '../../config/env.js';
import { PG_POOL, type Database } from '../../database/database.module.js';
import { transactionWasRolledBack } from '../../database/transaction.js';
import type { AuthUser } from '../auth/auth.types.js';
import { PRIVATE_FILE_READ_BUDGET, StoredContentCorrupt, verifyStoredContent } from '../files/file-content.js';
import { PRESENTATION_MEDIA_TYPE } from '../files/file-format.js';
import {
  OBJECT_STORAGE,
  ObjectStorageError,
  type ObjectStorage,
  storageFailureSummary,
} from '../files/object-storage.js';
import { cleanFileName } from '../files/upload.js';
import { acceptInquiryFile } from './portal-inquiry-files.validation.js';
import { inquiryTransaction } from './thread-access.js';
import { inquiryStore } from './thread-store.js';

const uploadRoute = '/api/v1/inquiries/attachments';
const downloadRoute = '/api/v1/inquiries/:id/attachments/:fileId';
const discardRoute = '/api/v1/inquiries/attachments/:fileId';
const unavailable = () => new ProblemException(503, 'storage_unavailable', 'Хранилище файлов недоступно');
const corrupt = () =>
  new ProblemException(409, 'file_content_corrupt', 'Содержимое файла не соответствует сохранённой версии');

@Injectable()
export class PortalInquiryFilesService {
  private readonly log = new Logger(PortalInquiryFilesService.name);
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    private readonly audit: AuditService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async upload(actor: AuthUser, file: Express.Multer.File | undefined, ip: string | null) {
    const run = <T>(fn: (tx: Database) => Promise<T>) =>
      inquiryTransaction(this.pool, this.audit, actor, 'inquiry.write', uploadRoute, ip, fn);
    await run(async () => undefined);
    const accepted = await acceptInquiryFile(file);
    const meta = {
      id: randomUUID(),
      name: accepted.name,
      mimeType: accepted.mimeType,
      sizeBytes: accepted.bytes.length,
    };
    const storageKey = randomUUID();
    try {
      await this.storage.put(this.env.S3_BUCKET_FILES, storageKey, accepted.bytes, accepted.mimeType);
    } catch (error) {
      this.log.warn(storageFailureSummary(error), 'Inquiry file upload failed');
      // No registration was attempted. A failed PUT acknowledgement may still have written bytes.
      await this.discard(storageKey);
      throw unavailable();
    }
    let started = false;
    try {
      await run(async (tx) => {
        started = true;
        await inquiryStore.registerAttachment(tx, actor, { ...meta, storageKey, sha256: accepted.sha256 });
        await this.audit.record(
          {
            userId: actor.id,
            organizationId: actor.organizationId,
            action: 'inquiry.attachment_uploaded',
            objectType: 'inquiry_attachment',
            objectId: meta.id,
            ip,
          },
          tx,
        );
      });
    } catch (error) {
      // This random private key was submitted to exactly one SQL transaction. A missing COMMIT response is not proof of rollback.
      if (!started || transactionWasRolledBack(error)) await this.discard(storageKey);
      else this.log.warn('Private inquiry file retained: registration outcome unknown');
      throw error;
    }
    return meta;
  }

  /**
   * P1-03: the author removes an own upload that was never sent (× on the file, closing the form). The row goes in the
   * same transaction as its audit entry; the bytes are removed after the commit, so a failed storage call can only leave
   * unreachable bytes, never a row pointing at missing content. A sent file is not found (404) and stays intact.
   */
  async discardUpload(actor: AuthUser, fileId: string, ip: string | null) {
    if (!isUuid(fileId)) throw notFound();
    const storageKey = await inquiryTransaction(this.pool, this.audit, actor, 'inquiry.write', discardRoute, ip, async (tx) => {
      const key = await inquiryStore.discardAttachment(tx, actor, fileId);
      await this.audit.record(
        {
          userId: actor.id,
          organizationId: actor.organizationId,
          action: 'inquiry.attachment_discarded',
          objectType: 'inquiry_attachment',
          objectId: fileId.toLowerCase(),
          ip,
        },
        tx,
      );
      return key;
    });
    await this.discard(storageKey);
  }

  private async discard(storageKey: string) {
    try {
      await this.storage.remove(this.env.S3_BUCKET_FILES, storageKey);
    } catch (error) {
      this.log.warn(storageFailureSummary(error), 'Private inquiry file cleanup failed');
    }
  }

  async download(
    actor: AuthUser,
    threadId: string,
    fileId: string,
    ip: string | null,
    head: boolean,
    signal?: AbortSignal,
  ) {
    if (!isUuid(threadId) || !isUuid(fileId)) throw notFound();
    const run = <T>(fn: (tx: Database) => Promise<T>) =>
      inquiryTransaction(this.pool, this.audit, actor, 'inquiry.read', downloadRoute, ip, fn);
    const load = (tx: Database) => inquiryStore.getAttachment(tx, actor, threadId, fileId);
    const before = await run(load);
    if (
      before.id !== fileId.toLowerCase() ||
      !Number.isSafeInteger(before.sizeBytes) ||
      before.sizeBytes < 1 ||
      before.sizeBytes > MAX_FILE_BYTES ||
      (!isAllowedMediaType(before.mimeType) && before.mimeType !== PRESENTATION_MEDIA_TYPE)
    )
      throw corrupt();

    let release: (() => void) | undefined;
    try {
      let bytes: Buffer | null;
      try {
        release = PRIVATE_FILE_READ_BUDGET.acquire(actor.id, before.sizeBytes);
        bytes = await verifyStoredContent(
          this.storage,
          this.env.S3_BUCKET_FILES,
          before.storageKey,
          { byteSize: before.sizeBytes, checksum: before.sha256 },
          !head,
          { signal },
        );
      } catch (error) {
        this.log.warn(storageFailureSummary(error), 'Inquiry file verification failed');
        if (error instanceof StoredContentCorrupt) throw corrupt();
        if (error instanceof ObjectStorageError && error.missing)
          throw new ProblemException(409, 'file_content_unavailable', 'Содержимое файла недоступно');
        throw unavailable();
      }
      // Storage IO holds no database lock. Check the current account, thread membership, immutable pin and audience-safe
      // display name again immediately before delivering the file; a revoked participant must not get the buffered bytes.
      const current = await run(async (tx) => {
        const now = await load(tx);
        if (
          now.id !== before.id ||
          now.storageKey !== before.storageKey ||
          now.sha256 !== before.sha256 ||
          now.sizeBytes !== before.sizeBytes ||
          now.mimeType !== before.mimeType
        )
          throw corrupt();
        if (signal?.aborted) throw unavailable();
        if (!head)
          await this.audit.record(
            {
              userId: actor.id,
              organizationId: actor.organizationId,
              action: 'file.downloaded',
              objectType: 'inquiry_attachment',
              objectId: now.id,
              ip,
            },
            tx,
          );
        return now;
      });
      const stream = Readable.from(bytes === null ? [] : [bytes]);
      if (head) release();
      else {
        const deadline = setTimeout(() => stream.destroy(), 120_000);
        deadline.unref();
        const done = () => {
          clearTimeout(deadline);
          release!();
        };
        stream.once('end', done);
        stream.once('close', done);
        stream.once('error', done);
      }
      return {
        stream,
        name: cleanFileName(current.name) || 'attachment',
        mimeType: current.mimeType,
        sizeBytes: current.sizeBytes,
      };
    } catch (error) {
      release?.();
      throw error;
    }
  }
}
