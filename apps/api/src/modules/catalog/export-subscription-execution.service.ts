import { createHash } from 'node:crypto';
import { MAX_FILE_BYTES, catalogFilterSchema, catalogProductMatchSchema, savedExportFilterSchema } from '@imbc/contracts';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { ProblemException } from '../../common/problem.js';
import { ENV, type Env } from '../../config/env.js';
import { DB, type Database } from '../../database/database.module.js';
import { boundLockWaits, sqlState } from '../../database/lock-waits.js';
import { databaseErrorSummary } from '../../database/pg-errors.js';
import { MailService } from '../../mail/mail.service.js';
import { renderNotification, toLocale } from '../../mail/templates.js';
import { appLink } from '../../notifications/links.js';
import type { AuthUser } from '../auth/auth.types.js';
import { ObjectStorageError, OBJECT_STORAGE, type ObjectStorage } from '../files/object-storage.js';
import { StoredContentCorrupt, verifyStoredContent } from '../files/file-content.js';
import { CatalogDeliveryService } from './catalog-delivery.service.js';
import { CatalogExportWorkLimit } from './catalog-export-facts.js';
import { catalogCsv, catalogXlsxBounded } from './catalog-export.js';
import { catalogSnapshot } from './catalog-reader.js';

const claimSchema = z.strictObject({
  attemptId: z.uuid(),
  phase: z.enum(['allocated', 'uploaded']),
  format: z.enum(['xlsx', 'csv']),
  filters: savedExportFilterSchema,
  groupAndType: catalogProductMatchSchema, // OPR-04: captured at creation and returned by the owned claim.
  authoritySha: z.string().regex(/^[a-f0-9]{64}$/),
});
type Claim = z.infer<typeof claimSchema>;
type Candidate = { subscription_id: string; owner_id: string; organization_id: string };
type Failure = 'catalog_unavailable' | 'render_failed' | 'storage_unavailable';

export const subscriptionDownloadPath = (fileId: string) => `/catalog/subscriptions/files/${fileId}`;
// The worksheet builds 35 cells per line. Both ceilings apply before returning facts from PostgreSQL.
export const SUBSCRIPTION_RENDER_BUDGET = { rows: 5_000, factBytes: 8 * 1024 * 1024 };
const mime = (format: Claim['format']) => format === 'csv' ? 'text/csv'
  : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

@Injectable()
export class ExportSubscriptionExecutionService {
  private readonly logger = new Logger(ExportSubscriptionExecutionService.name);

  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly catalog: CatalogDeliveryService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    @Inject(ENV) private readonly env: Env,
    private readonly mail: MailService,
  ) {}

  async runDue() {
    const candidates = await this.db.execute<Candidate>(sql`SELECT * FROM export_subscription_due_v2(8,true)`);
    let published = 0;
    let failed = 0;
    for (const candidate of candidates.rows) {
      try {
        if (await this.runCandidate(candidate)) published++;
      } catch (error) {
        failed++;
        this.logDeferred('run', error);
      }
    }
    return { published, failed };
  }

  private async runCandidate(candidate: Candidate): Promise<boolean> {
    const { owner_id: owner, organization_id: org, subscription_id: subscriptionId } = candidate;
    const claimed = await this.transaction(async tx => (await tx.execute<{ c: unknown }>(sql`
      SELECT export_subscription_claim_v2(${owner}::uuid,${org}::uuid,${subscriptionId}::uuid) AS c
    `)).rows[0]?.c);
    if (!claimed) return false;
    const claim = claimSchema.parse(claimed);
    const attempt = claim.attemptId;
    if (claim.phase === 'allocated') {
      // prepareExport's authority check and report read share a repeatable catalog snapshot.
      const actor: AuthUser = {
        id: owner, organizationId: org, organizationType: 'operator', role: 'operator',
        email: '', fullName: null, locale: 'kk',
      };
      let rendered;
      try {
        rendered = await this.render(actor, claim);
      } catch (error) {
        if (error instanceof ProblemException && error.getStatus() === 403) return false;
        this.logDeferred('catalog snapshot', error);
        await this.fail(owner, org, attempt, error instanceof CatalogExportWorkLimit ? 'render_failed' : 'catalog_unavailable');
        return false;
      }
      if (!rendered) return false;
      let body: Buffer;
      try {
        body = claim.format === 'csv' ? catalogCsv(rendered.prepared.rows) : await catalogXlsxBounded(rendered.prepared.rows, {
          snapshotTime: rendered.prepared.snapshotTime, filters: claim.filters,
        }, MAX_FILE_BYTES);
        if (body.length < 1 || body.length > MAX_FILE_BYTES) {
          await this.fail(owner, org, attempt, 'render_failed');
          return false;
        }
      } catch {
        await this.fail(owner, org, attempt, 'render_failed');
        return false;
      }
      const byteSize = body.length;
      const checksum = createHash('sha256').update(body).digest('hex');
      try {
        const uploaded = await this.transaction(async tx => {
          const gate = await tx.execute<{ ok: boolean }>(sql`
            SELECT export_subscription_upload_gate(${owner}::uuid,${org}::uuid,${attempt}::uuid) ok
          `);
          if (!gate.rows[0]?.ok) return false;
          try {
            await this.storage.put(this.env.S3_BUCKET_FILES, attempt, body, mime(claim.format));
            await verifyStoredContent(this.storage, this.env.S3_BUCKET_FILES, attempt, { byteSize, checksum }, false);
          } catch (error) {
            throw new SubscriptionStorageFailure(error);
          }
          const completed = await tx.execute<{ ok: boolean }>(sql`
            SELECT export_subscription_upload_record(${owner}::uuid,${org}::uuid,${attempt}::uuid,${byteSize}::bigint,
              ${checksum},${rendered.prepared.rows.length}::int,${rendered.prepared.snapshotTime}::timestamptz,
              ${rendered.policySha},${rendered.focal},${rendered.tier3}) ok
          `);
          return completed.rows[0]?.ok === true;
        });
        if (!uploaded) return false;
      } catch (error) {
        if (!(error instanceof SubscriptionStorageFailure)) throw error;
        this.logDeferred('upload', error.cause);
        await this.fail(owner, org, attempt, 'storage_unavailable');
        return false;
      }
    }
    // If COMMIT or the worker acknowledgement is lost, a later poll resumes the uploaded proof or finds the one terminal slot.
    const result = await this.transaction(tx => tx.execute<{ id: string | null }>(sql`
      SELECT export_subscription_publish(${owner}::uuid,${org}::uuid,${attempt}::uuid) id
    `));
    return !!result.rows[0]?.id;
  }

  private async render(actor: AuthUser, claim: Claim) {
    return catalogSnapshot(this.db, this.audit, actor, 'catalog.export', 'export_subscription', async (tx, auth) => {
      if (auth?.scope !== 'visible' || auth.policy.can('operator', 'subscriptions.manage', 'd_operator') !== 'own') {
        throw new ProblemException(403, 'forbidden', 'Нет прав на это действие');
      }
      const { rows } = await tx.execute<{ sha: string }>(sql`
        SELECT export_subscription_policy_sha(${actor.id}::uuid,${actor.organizationId}::uuid) sha
      `);
      const policySha = z.string().regex(/^[a-f0-9]{64}$/).parse(rows[0]?.sha);
      if (policySha !== claim.authoritySha) return null;
      const prepared = await this.catalog.prepareExport(tx, actor, catalogFilterSchema.parse(claim.filters), 'visible', claim.groupAndType,
        SUBSCRIPTION_RENDER_BUDGET);
      return { prepared, policySha,
        focal: !!auth.policy.can('operator', 'focal_point.read', 'b_manufacturer'),
        tier3: !!auth.policy.can('operator', 'tier.read_products', 'a_register') };
    });
  }

  private async fail(owner: string, org: string, attempt: string, reason: Failure) {
    await this.transaction(tx => tx.execute(sql`
      SELECT export_subscription_fail_attempt(${owner}::uuid,${org}::uuid,${attempt}::uuid,${reason})
    `)).catch(error => {
      // Inactivation/policy revocation wins; the abandoned iterator reclaims the never-bound key.
      if (sqlState(error) !== '42501') throw error;
    });
  }

  async deliverNotices() {
    const { rows } = await this.db.execute<{ id: string }>(sql`
      SELECT id FROM export_subscription_notice_candidates(20) AS t(id)
    `);
    let sent = 0;
    let failed = 0;
    for (const { id } of rows) {
      try {
        if (await this.deliverNotice(id)) sent++;
      } catch (error) {
        failed++;
        this.logDeferred('notice', error);
        await this.transaction(tx => tx.execute(sql`SELECT export_subscription_notice_defer(${id}::uuid)`))
          .catch(deferError => this.logDeferred('notice retry', deferError));
      }
    }
    return { sent, failed };
  }

  private async deliverNotice(fileId: string): Promise<boolean> {
    return this.transaction(async tx => {
      // Older supported migration boundaries use the very same owner/download proof without file facts.
      const hasFacts = (await tx.execute<{available:boolean}>(sql`select to_regprocedure('public.export_subscription_notice_v2(uuid)') is not null available`)).rows[0]?.available;
      const proof = hasFacts ? sql`export_subscription_notice_v2(${fileId}::uuid)` : sql`export_subscription_notice_open(${fileId}::uuid)`;
      const { rows } = await tx.execute<{owner_id:string;email:string;locale:string;name?:string;format?:string;row_count?:number;export_date?:string}>(
        sql`SELECT * FROM ${proof}`);
      const recipient = rows[0];
      if (!recipient || !z.email().safeParse(recipient.email.trim()).success) {
        await tx.execute(sql`SELECT export_subscription_notice_defer(${fileId}::uuid)`);
        return false;
      }
      const language = toLocale(recipient.locale);
      const result = await this.mail.sendOnceInTransaction(tx, {
        ruleCode: 'NOT-09', eventKey: `subscription-export:${fileId}`,
        to: recipient.email, accountId: recipient.owner_id, language,
        related: { type: 'export_file', id: fileId },
      }, renderNotification('NOT-09', language, {
        name: recipient.name ?? '', format: recipient.format?.toUpperCase() ?? '', count: recipient.row_count == null ? '' : String(recipient.row_count), date: recipient.export_date ?? '',
        link: appLink(this.env.PUBLIC_URL, subscriptionDownloadPath(fileId)),
      }));
      await tx.execute(sql`SELECT export_subscription_notice_finish(${fileId}::uuid)`);
      return result === 'sent';
    });
  }

  async purgeExpiredAndAbandoned(size = 100) {
    const { rows: expired } = await this.db.execute<{ id: string }>(sql`
      SELECT id FROM export_subscription_expired_candidates(${size}::integer) AS t(id)
    `);
    const { rows: abandoned } = await this.db.execute<{ id: string }>(sql`
      SELECT id FROM export_subscription_abandoned_candidates(${size}::integer) AS t(id)
    `);
    let purged = 0;
    let failed = 0;
    for (const [candidates, kind] of [[expired, 'expired'], [abandoned, 'abandoned']] as const) {
      for (const { id } of candidates) {
        try {
          if (await this.transaction(async tx => {
            const { rows } = await tx.execute<{ storage_key: string | null }>(kind === 'expired'
              ? sql`SELECT export_subscription_expired_remove_claim(${id}::uuid) storage_key`
              : sql`SELECT export_subscription_abandoned_remove_claim(${id}::uuid) storage_key`);
            const key = rows[0]?.storage_key;
            if (!key) return false;
            // A declined delete rolls back that candidate's permission and bindings. Retrying is safe after ambiguous S3 ACK.
            await this.storage.remove(this.env.S3_BUCKET_FILES, key).catch(error => {
              if (!(error instanceof ObjectStorageError) || !error.missing) throw error;
            });
            return true;
          })) purged++;
        } catch (error) {
          failed++;
          this.logDeferred('purge', error);
          await this.transaction(tx => tx.execute(sql`
            SELECT export_subscription_purge_defer(${id}::uuid,${kind === 'abandoned'}::boolean)
          `)).catch(deferError => this.logDeferred('purge retry', deferError));
        }
      }
    }
    return { purged, failed };
  }

  private transaction<T>(run: (tx: Database) => Promise<T>): Promise<T> {
    return this.db.transaction(async raw => {
      const tx = raw as unknown as Database;
      await boundLockWaits(tx);
      return run(tx);
    }, { isolationLevel: 'read committed' });
  }

  private logDeferred(phase: string, error: unknown) {
    this.logger.warn(databaseErrorSummary(error) ?? {
      code: error instanceof ObjectStorageError ? error.reason : error instanceof StoredContentCorrupt ? error.kind : 'deferred',
    }, `Subscription export ${phase} will be reconsidered`);
  }
}

class SubscriptionStorageFailure extends Error {
  constructor(cause: unknown) {
    super('Subscription export was not verified in storage', { cause });
  }
}
