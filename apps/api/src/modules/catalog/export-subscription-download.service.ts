import type { ExportSubscriptionIdentity } from '@imbc/contracts';
import { Readable } from 'node:stream';
import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { AuditService } from '../../common/audit.service.js';
import { ProblemException } from '../../common/problem.js';
import { ENV, type Env } from '../../config/env.js';
import { DB, type Database } from '../../database/database.module.js';
import { boundLockWaits, lockWaitExceeded, sqlState } from '../../database/lock-waits.js';
import type { AuthUser } from '../auth/auth.types.js';
import { FileReadCapacity, PRIVATE_FILE_READ_BUDGET, StoredContentCorrupt, verifyStoredContent } from '../files/file-content.js';
import { OBJECT_STORAGE, ObjectStorageError, type ObjectStorage } from '../files/object-storage.js';

type Download = { filename: string; mediaType: string; byteSize: number; stream?: Readable };
type PrivateVersion = { storage_key: string; checksum: string; byte_size: string; media_type: string };
const disconnected = () => new ProblemException(503, 'request_aborted', 'Запрос прерван');

@Injectable()
export class ExportSubscriptionDownloadService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    @Inject(ENV) private readonly env: Env,
    private readonly audit: AuditService,
  ) {}

  async open(actor: AuthUser, id: string, ip: string | null, head: boolean, signal?: AbortSignal,
    expected?: ExportSubscriptionIdentity): Promise<Download> {
    if (expected && (expected.expectedAccountId !== actor.id || expected.expectedOrganizationId !== actor.organizationId)) {
      await this.audit.record({ userId: actor.id, organizationId: actor.organizationId, action: 'file.downloaded',
        objectType: 'export_file', objectId: id, ip, outcome: 'denied' }).catch(() => undefined);
      throw new ProblemException(409, 'subscription_context_changed', 'Аккаунт изменился. Обновите страницу.');
    }
    let resolveReady!: (value: Download) => void;
    let rejectReady!: (error: unknown) => void;
    let stream: Readable | undefined;
    const ready = new Promise<Download>((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
    const alreadyObserved = (error: unknown) => { rejectReady(error); stream?.destroy(error instanceof Error ? error : undefined); };
    void this.db.transaction(async raw => {
      const tx = raw as unknown as Database;
      await boundLockWaits(tx);
      const file = await this.version(tx, actor, id);
      const byteSize = Number(file.byte_size);
      const release = PRIVATE_FILE_READ_BUDGET.acquire(actor.id, byteSize);
      try {
        const bytes = await verifyStoredContent(this.storage, this.env.S3_BUCKET_FILES, file.storage_key, {
          byteSize, checksum: file.checksum,
        }, !head, { signal });
        // Authorization locks already protect the account/policy/file. Check the wall clock again after storage IO.
        await this.version(tx, actor, id);
        if (signal?.aborted) throw disconnected();
        const mediaType = file.media_type;
        const metadata = { filename: mediaType === 'text/csv' ? 'manufacturers.csv' : 'manufacturers.xlsx', mediaType, byteSize };
        if (head) return metadata;
        await this.audit.record({ userId: actor.id, organizationId: actor.organizationId,
          action: 'file.downloaded', objectType: 'export_file', objectId: id, ip }, tx);
        const body = Readable.from([bytes!]);
        stream = body;
        await new Promise<void>((resolve, reject) => {
          const abort = () => body.destroy(disconnected());
          const deadline = setTimeout(abort, 120_000);
          deadline.unref();
          const done = (error?: unknown) => {
            clearTimeout(deadline);
            signal?.removeEventListener('abort', abort);
            if (error) reject(error);
            else resolve();
          };
          body.once('end', () => done());
          body.once('close', () => done(body.readableEnded ? undefined : disconnected()));
          body.once('error', done);
          signal?.addEventListener('abort', abort, { once: true });
          if (signal?.aborted) abort();
          else resolveReady({ ...metadata, stream: body });
        });
        return metadata;
      } finally { release(); }
    }, { isolationLevel: 'read committed' }).then(value => {
      if (head) resolveReady(value);
    }).catch(async error => {
      const state = sqlState(error);
      if (state === '42501' || state === 'PES02') {
        await this.audit.record({ userId: actor.id, organizationId: actor.organizationId,
          action: 'file.downloaded', objectType: 'export_file', objectId: id, ip, outcome: 'denied',
        }).catch(() => undefined);
      }
      alreadyObserved(
        state === 'PES02' ? new ProblemException(404, 'subscription_not_available', 'Файл недоступен')
        : state === '42501' ? new ProblemException(403, 'forbidden', 'Нет прав на это действие')
        : error instanceof StoredContentCorrupt ? new ProblemException(409, 'file_content_corrupt', 'Файл не соответствует зарегистрированной версии')
        : error instanceof ObjectStorageError && error.missing ? new ProblemException(409, 'file_content_unavailable', 'Содержимое файла недоступно')
        : error instanceof ObjectStorageError ? new ProblemException(503, 'storage_unavailable', 'Хранилище файлов недоступно')
        : error instanceof FileReadCapacity || lockWaitExceeded(error) ? new ProblemException(503, 'busy', 'Повторите запрос')
        : error,
      );
    });
    return ready;
  }

  private async version(tx: Database, actor: AuthUser, id: string): Promise<PrivateVersion> {
    const { rows } = await tx.execute<PrivateVersion>(sql`
      SELECT * FROM export_subscription_delivery(${actor.id}::uuid,${actor.organizationId}::uuid,${id}::uuid)
    `);
    return rows[0]!;
  }
}
