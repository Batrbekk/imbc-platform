import {
  technicalRequirementsAdminDetailSchema,
  technicalRequirementsAdminListSchema,
  technicalRequirementsFileReceiptSchema,
  technicalRequirementsProductSchema,
  type TechnicalRequirementsAdminPageQuery,
  type TechnicalRequirementsKind,
} from '@imbc/contracts';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import type { z } from 'zod';
import { busy } from '../../common/actor-transaction.js';
import { AuditService } from '../../common/audit.service.js';
import { ProblemException } from '../../common/problem.js';
import { ENV, type Env } from '../../config/env.js';
import { PG_POOL, type Database } from '../../database/database.module.js';
import { boundLockWaits, lockWaitExceeded } from '../../database/lock-waits.js';
import { databaseErrorSummary } from '../../database/pg-errors.js';
import { copyTransactionOutcome, withQueueTransaction, type QueueDb } from '../../database/transaction.js';
import type { AuthUser } from '../auth/auth.types.js';
import { PRIVATE_FILE_READ_BUDGET, StoredContentCorrupt, verifyStoredContent } from '../files/file-content.js';
import { FilesService } from '../files/files.service.js';
import { OBJECT_STORAGE, ObjectStorageError, type ObjectStorage } from '../files/object-storage.js';
import { canPublishForecast } from '../forecast/forecast-publisher.js';
import type { AcceptedUpload } from '../files/upload.js';

type BrowserReviewer = { expectedAccountId: string; expectedOrganizationId: string };
type FileBinding = { fileObjectId: string; fileVersionId: string };
type ReviewedPdf = BrowserReviewer & {
  expectedCurrentFileId: string | null;
  statement: string;
};
type ProductChange =
  | ({ kind: 'create'; commodityGroupId: string; productLabel: string } & BrowserReviewer)
  | ({ kind: 'rename'; expectedProductLabel: string; productLabel: string } & BrowserReviewer)
  | ({
      kind: 'retire';
      expectedProductLabel: string;
      expectedStrFileId: string | null;
      expectedKtreFileId: string | null;
    } & BrowserReviewer);

const reviewer = (actor: AuthUser): BrowserReviewer => ({
  expectedAccountId: actor.id,
  expectedOrganizationId: actor.organizationId,
});
const forbidden = () => new ProblemException(403, 'forbidden', 'Нет прав на изменение технических требований.');
const unavailable = () =>
  new ProblemException(503, 'technical_requirements_unavailable', 'Раздел технических требований пока недоступен.');
const pdfUnavailable = () =>
  new ProblemException(409, 'technical_requirements_pdf_unavailable', 'Подготовленный PDF недоступен.');
const errors = {
  PTR01: [404, 'technical_requirements_product_unavailable', 'Продукт технических требований недоступен.'],
  PTR02: [409, 'technical_requirements_changed', 'Продукт или файл уже изменился. Обновите данные.'],
  PTR03: [400, 'technical_requirements_invalid', 'Проверьте продукт, товарную группу и параметры изменения.'],
} as const;

function assertReviewer(actor: AuthUser, expected: BrowserReviewer) {
  if (expected.expectedAccountId !== actor.id || expected.expectedOrganizationId !== actor.organizationId)
    throw new ProblemException(409, 'technical_requirements_reviewer_changed', 'Сеанс изменился. Обновите данные.');
}

function result<T extends z.ZodType>(codec: T, raw: unknown): z.infer<T> {
  const parsed = codec.safeParse(raw);
  if (!parsed.success) throw unavailable();
  return parsed.data;
}

/** ADM-15. Prepared IMBC PDFs, one exact private version per type; no manufacturer/bytes API. */
@Injectable()
export class TechnicalRequirementsService {
  private readonly logger = new Logger(TechnicalRequirementsService.name);
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    private readonly audit: AuditService,
    private readonly files: FilesService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private async run<T>(
    actor: AuthUser,
    operation: string,
    ip: string | null,
    fn: (tx: Database, queue: QueueDb) => Promise<T>,
  ) {
    try {
      return await withQueueTransaction(this.pool, async (tx, queue) => {
        await tx.execute(sql`set transaction isolation level read committed`);
        await boundLockWaits(tx);
        if (!(await canPublishForecast(tx, actor))) throw forbidden();
        return fn(tx, queue);
      });
    } catch (error) {
      if (lockWaitExceeded(error)) throw copyTransactionOutcome(error, busy());
      const database = databaseErrorSummary(error);
      if (database?.sqlState === '42501' || (error instanceof ProblemException && error.code === 'forbidden')) {
        try {
          await this.audit.record({
            userId: actor.id,
            organizationId: actor.organizationId,
            action: actor.role === 'expert' ? 'forecast.publish' : 'forecast.manage',
            objectType: 'route',
            objectId: `technical_requirements.admin.${operation}`,
            outcome: 'denied',
            ip,
          });
        } catch (auditError) {
          this.logger.error(databaseErrorSummary(auditError) ?? 'Technical requirements denial audit failed');
        }
        throw copyTransactionOutcome(error, forbidden());
      }
      if (database?.sqlState === '42883' || database?.sqlState === '42704')
        throw copyTransactionOutcome(error, unavailable());
      if (database?.sqlState === 'PTR04') throw copyTransactionOutcome(error, pdfUnavailable());
      if (database?.sqlState === '23505' && database.constraint === 'technical_requirements_product_label_uq')
        throw copyTransactionOutcome(
          error,
          new ProblemException(
            409,
            'technical_requirements_product_exists',
            'Продукт с таким названием уже есть в группе.',
          ),
        );
      if (database?.sqlState === '23505' && database.constraint === 'technical_requirements_file_object_uq')
        throw copyTransactionOutcome(
          error,
          new ProblemException(409, 'technical_requirements_pdf_already_used', 'Этот файл уже связан с продуктом.'),
        );
      const known = database?.sqlState && errors[database.sqlState as keyof typeof errors];
      if (known) throw copyTransactionOutcome(error, new ProblemException(known[0], known[1], known[2]));
      throw error;
    }
  }

  list(actor: AuthUser, input: TechnicalRequirementsAdminPageQuery, ip: string | null) {
    return this.run(actor, 'list', ip, async (tx) => {
      assertReviewer(actor, input);
      const page = await tx.execute<{ value: Record<string, unknown> }>(sql`
        select public.technical_requirements_admin_read(${actor.id}::uuid,${actor.organizationId}::uuid,null,
          ${input.after ?? null}::uuid,${input.size ?? 50}) as value`);
      return result(technicalRequirementsAdminListSchema, { ...page.rows[0]?.value, reviewer: reviewer(actor) });
    });
  }

  detail(actor: AuthUser, product: string, input: TechnicalRequirementsAdminPageQuery, ip: string | null) {
    return this.run(actor, 'detail', ip, async (tx) => {
      assertReviewer(actor, input);
      const page = await tx.execute<{ value: Record<string, unknown> }>(sql`
        select public.technical_requirements_admin_read(${actor.id}::uuid,${actor.organizationId}::uuid,${product}::uuid,
          ${input.after ?? null}::uuid,${input.size ?? 50}) as value`);
      return result(technicalRequirementsAdminDetailSchema, { ...page.rows[0]?.value, reviewer: reviewer(actor) });
    });
  }

  changeProduct(actor: AuthUser, product: string | null, input: ProductChange, ip: string | null) {
    assertReviewer(actor, input);
    return this.run(actor, input.kind, ip, async (tx) => {
      const changed = await tx.execute<{ value: unknown }>(sql`
        select public.technical_requirements_admin_product(${actor.id}::uuid,${actor.organizationId}::uuid,
          ${product}::uuid,${input.kind},${input.kind === 'create' ? input.commodityGroupId : null}::uuid,
          ${input.kind === 'retire' ? null : input.productLabel},${input.kind === 'create' ? null : input.expectedProductLabel},
          ${input.kind === 'retire' ? input.expectedStrFileId : null}::uuid,
          ${input.kind === 'retire' ? input.expectedKtreFileId : null}::uuid,
          ${ip}::inet) as value`);
      return result(technicalRequirementsProductSchema, changed.rows[0]?.value);
    });
  }

  private async lockUploadTarget(tx: Database, actor: AuthUser, product: string) {
    await tx.execute(sql`select public.technical_requirements_admin_upload_target(
      ${actor.id}::uuid,${actor.organizationId}::uuid,${product}::uuid)`);
  }

  authorizeUpload(actor: AuthUser, product: string, ip: string | null) {
    return this.run(actor, 'authorize_upload', ip, (tx) => this.lockUploadTarget(tx, actor, product));
  }

  private async changeFile(
    tx: Database,
    actor: AuthUser,
    product: string,
    kind: TechnicalRequirementsKind,
    expected: string | null,
    binding: FileBinding | null,
    statement: string | null,
    ip: string | null,
  ) {
    const changed = await tx.execute<{ value: unknown }>(sql`
      select public.technical_requirements_admin_file(${actor.id}::uuid,${actor.organizationId}::uuid,${product}::uuid,
        ${kind}::public.technical_requirements_kind,${expected}::uuid,${binding?.fileObjectId ?? null}::uuid,
        ${binding?.fileVersionId ?? null}::uuid,${statement},${ip}::inet) as value`);
    return result(technicalRequirementsFileReceiptSchema, changed.rows[0]?.value);
  }

  async upload(
    actor: AuthUser,
    product: string,
    kind: TechnicalRequirementsKind,
    input: ReviewedPdf,
    upload: AcceptedUpload,
    ip: string | null,
  ) {
    assertReviewer(actor, input);
    if (upload.mediaType !== 'application/pdf')
      throw new ProblemException(415, 'technical_requirements_pdf_required', 'Для STR и KTRE выберите PDF.');
    // Confirm the exact current Class F actor before writing any private bytes, then lock/recheck inside registration.
    await this.authorizeUpload(actor, product, ip);
    return this.files.withStagedObject(upload, (storageKey) =>
      this.run(actor, 'upload', ip, async (tx, queue) => {
        await this.lockUploadTarget(tx, actor, product);
        const file = await this.files.recordNew(tx, queue, {
          organizationId: actor.organizationId,
          purpose: 'technical_requirements',
          dataClass: 'f_forecast',
          uploadedBy: actor.id,
          upload,
          storageKey,
        });
        return this.changeFile(
          tx,
          actor,
          product,
          kind,
          input.expectedCurrentFileId,
          { fileObjectId: file.fileObjectId, fileVersionId: file.versionId },
          input.statement,
          ip,
        );
      }),
    );
  }

  reference(
    actor: AuthUser,
    product: string,
    kind: TechnicalRequirementsKind,
    input: ReviewedPdf & FileBinding,
    ip: string | null,
  ) {
    assertReviewer(actor, input);
    return this.run(actor, 'reference', ip, async (tx) => {
      // Wrong owner, purpose/version or stale row are denied before even attempting private object I/O.
      const receipt = await this.changeFile(
        tx,
        actor,
        product,
        kind,
        input.expectedCurrentFileId,
        input,
        input.statement,
        ip,
      );
      const rows = await tx.execute<{ storageKey: string; byteSize: string; checksum: string }>(sql`
        select storage_key as "storageKey",byte_size::text as "byteSize",checksum from public.file_version
        where id=${input.fileVersionId}::uuid and file_object_id=${input.fileObjectId}::uuid`);
      const registered = rows.rows[0];
      if (!registered) throw pdfUnavailable();
      let release: (() => void) | undefined;
      try {
        const expected = { byteSize: Number(registered.byteSize), checksum: registered.checksum };
        release = PRIVATE_FILE_READ_BUDGET.acquire(actor.id, expected.byteSize);
        await verifyStoredContent(this.storage, this.env.S3_BUCKET_FILES, registered.storageKey, expected, false, {
          timeoutMs: 12_000,
        });
      } catch (error) {
        // Failing verification rolls back the new pin, retirement of the old pin, and audit together.
        if (error instanceof StoredContentCorrupt || (error instanceof ObjectStorageError && error.missing))
          throw pdfUnavailable();
        throw new ProblemException(503, 'storage_unavailable', 'Хранилище файлов пока недоступно.');
      } finally {
        release?.();
      }
      return receipt;
    });
  }

  remove(
    actor: AuthUser,
    product: string,
    kind: TechnicalRequirementsKind,
    input: BrowserReviewer & { expectedCurrentFileId: string },
    ip: string | null,
  ) {
    assertReviewer(actor, input);
    return this.run(actor, 'remove', ip, (tx) =>
      this.changeFile(tx, actor, product, kind, input.expectedCurrentFileId, null, null, ip),
    );
  }
}
