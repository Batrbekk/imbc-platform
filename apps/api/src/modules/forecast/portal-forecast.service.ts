import { Inject, Injectable } from '@nestjs/common';
import {
  MAX_FILE_BYTES,
  portalForecastDeskSchema,
  portalForecastDraftSchema,
  portalForecastReadSchema,
  portalForecastReleaseListSchema,
  portalForecastRestoreSchema,
  forecastPublishEditionSchema,
  forecastEditionPublicationReceiptSchema,
} from '@imbc/contracts';
import { sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type pg from 'pg';
import type { AuthUser } from '../auth/auth.types.js';
import { DB, PG_POOL, type Database } from '../../database/database.module.js';
import { withQueueTransaction } from '../../database/transaction.js';
import { boundLockWaits, lockWaitExceeded, sqlState } from '../../database/lock-waits.js';
import { ProblemException, parseOrThrow } from '../../common/problem.js';
import { parseResponse as checkResponse } from '../../common/response.js';
import { FilesService } from '../files/files.service.js';
import type { AcceptedUpload } from '../files/upload.js';
export const portalForecastPublish = forecastPublishEditionSchema.extend({
  revision: z.number().int().positive(),
  expectedCurrentReleaseId: z.uuid().nullable(),
});
const parseResponse = <T>(schema: z.ZodType<T>, data: unknown): T => checkResponse(schema, data, 'forecast edition');
const bindingSchema = z.strictObject({
  fileVersionId: z.uuid(),
  fileObjectId: z.uuid(),
  ownerId: z.uuid(),
  byteSize: z.number().int().positive().max(MAX_FILE_BYTES),
  checksum: z.string().regex(/^[0-9a-f]{64}$/),
});
const errors: Record<string, [number, string]> = {
  PFD01: [409, 'forecast_documents_required'],
  PFD02: [409, 'forecast_draft_changed'],
  PFD03: [409, 'forecast_restore_unavailable'],
  PFP01: [409, 'forecast_draft_not_editable'],
  PFP02: [409, 'forecast_preparation_missing'],
  PFP04: [400, 'forecast_resolution_invalid'],
  PFP05: [409, 'forecast_edition_changed'],
  PFP06: [409, 'forecast_edition_not_publishable'],
  PFP07: [409, 'forecast_edition_operation_reused'],
  PFP08: [404, 'forecast_version_not_found'],
  PFR04: [409, 'forecast_edition_changed'],
  '42501': [403, 'forbidden'],
  '22023': [400, 'bad_request'],
};
function mapErr(e: unknown): never {
  if (e instanceof ProblemException) throw e;
  if (lockWaitExceeded(e)) throw new ProblemException(503, 'busy', 'Попробуйте ещё раз.');
  const state = sqlState(e);
  const m = typeof state === 'string' ? errors[state] : undefined;
  if (m) throw new ProblemException(m[0], m[1], 'Не удалось выполнить операцию с прогнозом.');
  throw e;
}
const call = async (tx: Database, query: SQL) => (await tx.execute<{ value: unknown }>(query)).rows[0]?.value;
@Injectable()
export class PortalForecastService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    private readonly files: FilesService,
  ) {}
  private async tx<T>(fn: (tx: Database) => Promise<T>) {
    try {
      return await this.db.transaction(async (tx) => {
        await boundLockWaits(tx);
        return fn(tx as Database);
      });
    } catch (e) {
      return mapErr(e);
    }
  }
  async history(a: AuthUser, offset: number) {
    return this.tx(async (t) => {
      const h = parseResponse(
        portalForecastReleaseListSchema,
        await call(
          t,
          sql`select portal_forecast_history(${a.id}::uuid,${a.organizationId}::uuid,${offset}::int) value`,
        ),
      );
      const all = [...h.items, ...(h.current ? [h.current] : [])];
      if (!all.length) return h;
      const refs = all.map((r) => ({
        id: r.id,
        version: r.versionId,
        at: r.at,
        action: r.restoredFrom ? 'forecast.restored' : 'forecast.published',
      }));
      const res = await t.execute<{ id: string; author: string | null }>(
        sql`select x.id,case when count(distinct e.id)=1 then min(c.actor_name) else null end author from jsonb_to_recordset(${JSON.stringify(refs)}::jsonb) x(id uuid,version uuid,at timestamptz,action text) left join audit_entries e on e.object_type='forecast_version' and e.object_id=x.version::text and e.at=x.at and e.action=x.action left join audit_event_actor_context c on c.event_id=e.id group by x.id`,
      );
      const names = new Map(res.rows.map((r) => [r.id, r.author]));
      const enrich = (r: (typeof all)[number]) => ({ ...r, author: names.get(r.id) ?? null });
      return { ...h, items: h.items.map(enrich), current: h.current && enrich(h.current) };
    });
  }
  private async getDesk(t: Database, a: AuthUser, v: string) {
    return parseResponse(
      portalForecastDeskSchema,
      await call(
        t,
        sql`select portal_forecast_admin_desk(${a.id}::uuid,${a.organizationId}::uuid,${v}::uuid,${a.locale}) value`,
      ),
    );
  }
  async desk(a: AuthUser, v: string) {
    return this.tx((t) => this.getDesk(t, a, v));
  }
  async save(a: AuthUser, v: string, input: unknown, ip: string | null) {
    const b = parseOrThrow(portalForecastDraftSchema, input);
    return this.tx(async (t) => {
      await call(
        t,
        sql`select portal_forecast_save(${a.id}::uuid,${a.organizationId}::uuid,${v}::uuid,${b.revision}::int,${b.title},${b.notes},${ip}::inet) value`,
      );
      return this.getDesk(t, a, v);
    });
  }
  /** A-22: «Отменить импорт» — the unpublished prepared book leaves «Prepared books»; its evidence stays. */
  async discard(a: AuthUser, v: string, ip: string | null) {
    await this.tx((t) =>
      call(t, sql`select portal_forecast_discard(${a.id}::uuid,${a.organizationId}::uuid,${v}::uuid,${ip}::inet) value`),
    );
  }
  async upload(a: AuthUser, v: string, c: string, revision: number, up: AcceptedUpload, ip: string | null) {
    if (up.mediaType !== 'application/pdf') throw new ProblemException(415, 'forecast_pdf_required', 'Загрузите PDF.');
    const desk = await this.desk(a, v);
    const item = desk.items.find((i) => i.commodityId === c);
    // ADM-12–14, решение владельца 01.12.2026: PDF optional; a published category gets its missing PDF later.
    const published = desk.state !== 'draft';
    if (desk.revision !== revision || !item || (published && item.document !== null))
      throw new ProblemException(409, 'forecast_draft_changed', 'Черновик изменился.');
    try {
      return await this.files.withStagedObject(up, (key) =>
        withQueueTransaction(this.pool, async (t, queue) => {
          await boundLockWaits(t);
          const version = await this.files.recordNew(t, queue, {
            organizationId: a.organizationId,
            purpose: 'forecast_commodity_pdf',
            dataClass: 'f_forecast',
            uploadedBy: a.id,
            upload: up,
            storageKey: key,
          });
          await call(
            t,
            published
              ? sql`select portal_forecast_attach_published(${a.id}::uuid,${a.organizationId}::uuid,${v}::uuid,${c}::uuid,${version.versionId}::uuid,${ip}::inet) value`
              : sql`select portal_forecast_bind(${a.id}::uuid,${a.organizationId}::uuid,${v}::uuid,${c}::uuid,${version.versionId}::uuid,${revision}::int,${ip}::inet) value`,
          );
          return this.getDesk(t, a, v);
        }),
      );
    } catch (e) {
      return mapErr(e);
    }
  }
  async publish(a: AuthUser, v: string, input: unknown, ip: string | null) {
    const b = parseOrThrow(portalForecastPublish, input);
    return this.tx(async (t) => {
      await t.execute(sql`set local statement_timeout='60s'`);
      return parseResponse(
        forecastEditionPublicationReceiptSchema,
        await call(
          t,
          sql`select portal_forecast_publish(${a.id}::uuid,${a.organizationId}::uuid,${v}::uuid,${b.operationKey}::uuid,${b.expectedCurrentVersionId}::uuid,${b.reviewedScopeSha256},${b.statement},${b.revision}::int,${b.expectedCurrentReleaseId}::uuid,${ip}::inet) value`,
        ),
      );
    });
  }
  async restore(a: AuthUser, id: string, input: unknown, ip: string | null) {
    const b = parseOrThrow(portalForecastRestoreSchema, input);
    return this.tx(async (t) => ({
      id: parseResponse(
        z.uuid(),
        await call(
          t,
          sql`select portal_forecast_restore(${a.id}::uuid,${a.organizationId}::uuid,${id}::uuid,${b.expectedCurrentReleaseId}::uuid,${b.operationKey}::uuid,${b.reason},${ip}::inet) value`,
        ),
      ),
    }));
  }
  private async readGate(t: Database, a: AuthUser, r: string | null, c: string | null) {
    const raw = await call(
      t,
      sql`select portal_forecast_documents(${a.role},${a.id}::uuid,${a.organizationId}::uuid,${a.locale},${r}::uuid,${c}::uuid) value`,
    );
    const gate = z.object({ status: z.string() }).parse(raw);
    if (gate.status !== 'ok') throw new ProblemException(403, gate.status, 'Нет доступа к прогнозу.');
    return raw as Record<string, unknown>;
  }
  async read(a: AuthUser) {
    return this.tx(async (t) => {
      const { status: _, ...out } = await this.readGate(t, a, null, null);
      return parseResponse(portalForecastReadSchema, out);
    });
  }
  async binding(a: AuthUser, target: string, c: string, admin: boolean, connection?: Database) {
    const run = async (t: Database) => {
      if (!admin) return parseResponse(bindingSchema, (await this.readGate(t, a, target, c)).binding);
      await t.execute(
        sql`select public.forecast_admin_version_detail(${a.id}::uuid,${a.organizationId}::uuid,${target}::uuid)`,
      );
      const desk = await this.getDesk(t, a, target);
      const file = desk.items.find((x) => x.commodityId === c)?.document;
      if (!file) throw new ProblemException(404, 'forecast_document_unavailable', 'Документ недоступен.');
      const result = await call(
        t,
        sql`select jsonb_build_object('fileObjectId',o.id,'fileVersionId',f.id,'ownerId',o.organization_id,'byteSize',f.byte_size,'checksum',f.checksum) value from file_object o join file_version f on f.file_object_id=o.id where f.id=${file.fileVersionId}::uuid and o.purpose::text='forecast_commodity_pdf' and o.data_class='f_forecast' and o.purge_requested_at is null and f.storage_verified_at is not null and f.detected_media_type='application/pdf' for share of o,f`,
      );
      if (!result) throw new ProblemException(404, 'forecast_document_unavailable', 'Документ недоступен.');
      return parseResponse(bindingSchema, result);
    };
    if (connection) {
      try {
        return await run(connection);
      } catch (e) {
        return mapErr(e);
      }
    }
    return this.tx(run);
  }
}
