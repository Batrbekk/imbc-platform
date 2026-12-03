import { createHash } from 'node:crypto';
import {
  catalogFilterSchema,
  exportSubscriptionIdentitySchema,
  savedExportFilterSchema,
  MAX_FILE_BYTES,
  portalExportHistoryQuerySchema,
  portalExportHistorySchema,
  portalExportJobSchema,
  portalOnDemandExportSchema,
  portalSubscriptionEditSchema,
  portalSubscriptionListQuerySchema,
  portalSubscriptionPageSchema,
  portalSubscriptionViewSchema,
} from '@imbc/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { ProblemException } from '../../common/problem.js';
import { ENV, type Env } from '../../config/env.js';
import { DB, type Database } from '../../database/database.module.js';
import { boundLockWaits, lockWaitExceeded, sqlState } from '../../database/lock-waits.js';
import type { AuthUser } from '../auth/auth.types.js';
import { verifyStoredContent } from '../files/file-content.js';
import { OBJECT_STORAGE, type ObjectStorage } from '../files/object-storage.js';
import { UploadSlots } from '../files/upload-slots.js';
import { CatalogDeliveryService } from './catalog-delivery.service.js';
import { catalogCsv, catalogXlsxBounded } from './catalog-export.js';
import { catalogSnapshot } from './catalog-reader.js';
import { assertSavedSelectionAllowed } from './catalog-overview.js';
import { SUBSCRIPTION_RENDER_BUDGET } from './export-subscription-execution.service.js';

@Injectable()
export class PortalExportWorkspaceService {
  private readonly slots = new UploadSlots({ account: 1, process: 2 });
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly catalog: CatalogDeliveryService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    @Inject(ENV) private readonly env: Env,
  ) {}
  private async run<T>(a: AuthUser, ip: string | null, work: (tx: Database) => Promise<T>) {
    try {
      if (a.role !== 'operator' || a.organizationType !== 'operator')
        throw new ProblemException(403, 'forbidden', 'Нет прав на выгрузки');
      return await this.db.transaction(
        async (raw) => {
          const tx = raw as unknown as Database;
          await boundLockWaits(tx);
          return work(tx);
        },
        { isolationLevel: 'read committed' },
      );
    } catch (e) {
      const code = sqlState(e);
      if (code === 'PES01')
        throw new ProblemException(
          409,
          'subscription_operation_conflict',
          'Настройки изменились или операция уже использована',
        );
      if (code === 'PES03')
        throw new ProblemException(409, 'subscription_context_changed', 'Изменились условия доступа');
      if (code === '42501' || code === 'PES02' || (e instanceof ProblemException && e.getStatus() === 403)) {
        await this.audit
          .record({
            userId: a.id,
            organizationId: a.organizationId,
            action: 'subscriptions.manage',
            objectType: 'export_subscription',
            ip,
            outcome: 'denied',
          })
          .catch(() => undefined);
        throw new ProblemException(
          code === 'PES02' ? 404 : 403,
          code === 'PES02' ? 'subscription_not_available' : 'forbidden',
          'Данные недоступны',
        );
      }
      if (lockWaitExceeded(e) || code === '40001' || code === '40P01')
        throw new ProblemException(503, 'busy', 'Повторите позже');
      throw e;
    }
  }
  list(a: AuthUser, input: unknown, ip: string | null) {
    const { expectedAccountId: ea, expectedOrganizationId: eo, ...q } = portalSubscriptionListQuerySchema.parse(input);
    return this.run(a, ip, async (tx) =>
      portalSubscriptionPageSchema.parse(
        (
          await tx.execute(
            sql`select portal_export_workspace(${a.id}::uuid,${a.organizationId}::uuid,${ea}::uuid,${eo}::uuid,${JSON.stringify(q)}::jsonb) v`,
          )
        ).rows[0]?.v,
      ),
    );
  }
  history(a: AuthUser, input: unknown, ip: string | null) {
    const { expectedAccountId: ea, expectedOrganizationId: eo, ...q } = portalExportHistoryQuerySchema.parse(input);
    return this.run(a, ip, async (tx) =>
      portalExportHistorySchema.parse(
        (
          await tx.execute(
            sql`select portal_export_history(${a.id}::uuid,${a.organizationId}::uuid,${ea}::uuid,${eo}::uuid,${JSON.stringify(q)}::jsonb) v`,
          )
        ).rows[0]?.v,
      ),
    );
  }
  async preview(a: AuthUser, id: string, input: unknown, ip: string | null) {
    z.uuid().parse(id);
    const req = exportSubscriptionIdentitySchema.extend({ filters: savedExportFilterSchema }).parse(input);
    // Match rules never change; this private projection binds the rule to the original owner and organization.
    const record = await this.run(a, ip, async (tx) => {
      const raw = await tx.execute(
        sql`select portal_export_workspace(${a.id}::uuid,${a.organizationId}::uuid,${req.expectedAccountId}::uuid,${req.expectedOrganizationId}::uuid,${JSON.stringify({ id, limit: 1 })}::jsonb) v`,
      );
      const row = portalSubscriptionPageSchema.parse(raw.rows[0]?.v).items[0];
      if (!row) throw new ProblemException(404, 'subscription_not_available', 'Данные недоступны');
      return row;
    });
    return catalogSnapshot(
      this.db,
      this.audit,
      a,
      'catalog.export',
      '/v1/catalog/subscriptions/:id/preview',
      async (tx, auth) => {
        if (auth?.scope !== 'visible' || auth.policy.can(a.role, 'subscriptions.manage', 'd_operator') !== 'own')
          throw new ProblemException(403, 'forbidden', 'Нет прав на выгрузки');
        const prepared = await this.catalog.prepareExport(
          tx,
          a,
          catalogFilterSchema.parse(req.filters),
          'visible',
          record.groupAndType,
          SUBSCRIPTION_RENDER_BUDGET,
        );
        return {
          contractVersion: 2,
          rowCount: prepared.rows.length,
          profileCount: prepared.eligibleIds.length,
          snapshotTime: prepared.snapshotTime,
          selectionBasis: prepared.selectionBasis,
        };
      },
    );
  }
  edit(a: AuthUser, id: string, input: unknown, ip: string | null) {
    const s = portalSubscriptionEditSchema.parse(input);
    z.uuid().parse(id);
    return this.run(a, ip, async (tx) => {
      await assertSavedSelectionAllowed(tx, a.role, s.filters);
      return portalSubscriptionViewSchema.parse(
        (
          await tx.execute(
            sql`select portal_export_edit(${a.id}::uuid,${a.organizationId}::uuid,${s.expectedAccountId}::uuid,${s.expectedOrganizationId}::uuid,${id}::uuid,${s.operationId}::uuid,${s.expectedVersion},${s.name},${JSON.stringify(s.filters)}::jsonb,${s.format}::export_format,${s.period}::subscription_period,${ip}::inet) v`,
          )
        ).rows[0]?.v,
      );
    });
  }
  async generate(a: AuthUser, input: unknown, ip: string | null) {
    const s = portalOnDemandExportSchema.parse(input);
    const slot = this.slots.tryAcquire(a.id);
    if (typeof slot === 'string') throw new ProblemException(429, 'busy', 'Дождитесь предыдущей выгрузки');
    try {
      const claim = await this.run(a, ip, async (tx) =>
        z
          .strictObject({
            id: z.uuid(),
            claimed: z.boolean(),
            storageKey: z.uuid(),
            policySha: z.string().regex(/^[a-f0-9]{64}$/),
          })
          .parse(
            (
              await tx.execute(
                sql`select portal_export_allocate(${a.id}::uuid,${a.organizationId}::uuid,${s.expectedAccountId}::uuid,${s.expectedOrganizationId}::uuid,${s.operationId}::uuid,${s.name},${s.format}::export_format,${JSON.stringify(s.filters)}::jsonb) v`,
              )
            ).rows[0]?.v,
          ),
      );
      if (claim.claimed) {
        try {
          const prepared = await catalogSnapshot(
            this.db,
            this.audit,
            a,
            'catalog.export',
            '/v1/catalog/subscriptions/on-demand',
            async (tx, auth) => {
              if (
                auth?.scope !== 'visible' ||
                auth.policy.can('operator', 'subscriptions.manage', 'd_operator') !== 'own'
              )
                throw new ProblemException(403, 'forbidden', 'Нет прав на выгрузки');
              const sha = (
                await tx.execute(
                  sql`select export_subscription_policy_sha(${a.id}::uuid,${a.organizationId}::uuid) sha`,
                )
              ).rows[0]?.sha;
              if (sha !== claim.policySha)
                throw new ProblemException(409, 'subscription_context_changed', 'Изменились условия доступа');
              return {
                data: await this.catalog.prepareExport(
                  tx,
                  a,
                  catalogFilterSchema.parse(s.filters),
                  'visible',
                  'same-product',
                  SUBSCRIPTION_RENDER_BUDGET,
                ),
                focal: !!auth.policy.can(a.role, 'focal_point.read', 'b_manufacturer'),
                tier: !!auth.policy.can(a.role, 'tier.read_products', 'a_register'),
              };
            },
          );
          const body =
            s.format === 'csv'
              ? catalogCsv(prepared.data.rows)
              : await catalogXlsxBounded(
                  prepared.data.rows,
                  { snapshotTime: prepared.data.snapshotTime, filters: s.filters },
                  MAX_FILE_BYTES,
                );
          if (body.length > MAX_FILE_BYTES)
            throw new ProblemException(413, 'export_too_large', 'Сузьте параметры выгрузки');
          const hash = createHash('sha256').update(body).digest('hex');
          try {
            await this.storage.put(
              this.env.S3_BUCKET_FILES,
              claim.storageKey,
              body,
              s.format === 'csv' ? 'text/csv' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            );
            await verifyStoredContent(
              this.storage,
              this.env.S3_BUCKET_FILES,
              claim.storageKey,
              { byteSize: body.length, checksum: hash },
              false,
            );
          } catch {
            throw new ProblemException(503, 'storage_unavailable', 'Хранилище файлов недоступно');
          }
          // The retained, unbound attempt makes unknown storage/COMMIT outcomes reclaimable without deleting a published version.
          await this.run(a, ip, (tx) =>
            tx.execute(
              sql`select portal_export_publish(${a.id}::uuid,${a.organizationId}::uuid,${claim.id}::uuid,${body.length}::bigint,${hash},${prepared.data.rows.length}::integer,${prepared.data.snapshotTime}::timestamptz,${prepared.focal},${prepared.tier})`,
            ),
          );
        } catch (e) {
          await this.run(a, ip, (tx) =>
            tx.execute(sql`select portal_export_fail(${a.id}::uuid,${a.organizationId}::uuid,${claim.id}::uuid)`),
          ).catch(() => undefined);
          throw e;
        }
      }
      const page = await this.run(a, ip, async (tx) =>
        portalExportHistorySchema.parse(
          (
            await tx.execute(
              sql`select portal_export_history(${a.id}::uuid,${a.organizationId}::uuid,${s.expectedAccountId}::uuid,${s.expectedOrganizationId}::uuid,${JSON.stringify({ id: claim.id, limit: 1 })}::jsonb) v`,
            )
          ).rows[0]?.v,
        ),
      );
      if (!page.items.length) throw new ProblemException(410, 'subscription_not_available', 'Срок хранения истёк');
      return portalExportJobSchema.parse(page.items[0]);
    } finally {
      slot.release();
    }
  }
}
