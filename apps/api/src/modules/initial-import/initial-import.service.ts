import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import type { DictionaryCode } from '@imbc/contracts';
import { z } from 'zod';
import { actorTransaction, notFound } from '../../common/actor-transaction.js';
import { AuditService } from '../../common/audit.service.js';
import { policyForTransaction } from '../../common/policy.js';
import { parseOrThrow, ProblemException } from '../../common/problem.js';
import { PG_POOL, type Database } from '../../database/database.module.js';
import type { AuthUser } from '../auth/auth.types.js';
import { applyInitialTargets } from './initial-targets.js';
import { readInitialWorkbook, type OriginalRow, type SourceKind } from './workbook.js';
import { rowPlanSchema, validateRowPlan, validateResolvedRows, type ResolvedRow } from './import-plan.js';

type Batch = {
  id: string;
  source_kind: SourceKind;
  source_sha256: string;
  row_count: number;
  sheet_name: string;
  source_metadata: unknown;
};
const denied = () => new ProblemException(403, 'forbidden', 'Нет прав на исходные данные миграции.');
const conflict = (code: string) => new ProblemException(409, code, 'Миграция требует сверки исходных данных.');
const acceptanceSchema = z.strictObject({
  reviewedRowIds: z.array(z.uuid()).min(1).max(2000),
  fieldsCompared: z.number().int().positive(),
  mismatchedFields: z.number().int().nonnegative(),
  conclusion: z.string().trim().min(1).max(10000),
});
const resolutionSchema = z.strictObject({ supersedesId: z.uuid().nullable(), plan: rowPlanSchema });
const pageSchema = z.strictObject({
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
@Injectable()
export class InitialImportService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    private readonly audit: AuditService,
  ) {}
  /** Technical fault boundary for causal rollback tests; no test business implementation. */
  protected async mutationHook(
    _phase: 'staged' | 'resolved' | 'sealed' | 'targets' | 'applied',
    _tx: Database,
  ): Promise<void> {}
  private async scope(tx: Database, actor: AuthUser, kind: SourceKind, write: boolean, accept = false) {
    const actual = (
      await tx.execute<{ role: string; organizationId: string; type: string }>(sql`
   select a.role,a.organization_id as "organizationId",o.type from user_accounts a join organizations o on o.id=a.organization_id
   where a.id=${actor.id} and a.state='active' for share of o`)
    ).rows[0];
    const roles = accept
      ? ['expert', 'director']
      : write
        ? ['expert']
        : kind === 'manufacturer'
          ? ['expert', 'director']
          : ['expert', 'director', 'administrator'];
    if (
      !actual ||
      actual.role !== actor.role ||
      actual.organizationId !== actor.organizationId ||
      actual.type !== 'imbc' ||
      actor.organizationType !== actual.type ||
      !roles.includes(actual.role)
    )
      throw denied();
    const action =
      kind === 'manufacturer'
        ? write && !accept
          ? 'imbc_records.edit'
          : 'imbc_records.read'
        : write && !accept
          ? 'lps.edit'
          : 'lps.read';
    if (
      (await policyForTransaction(tx)).can(actor.role, action, kind === 'manufacturer' ? 'c_imbc' : 'g_lps') !== 'all'
    )
      throw denied();
  }
  private async run<T>(
    actor: AuthUser,
    batchId: string | null,
    kind: SourceKind | null,
    write: boolean,
    ip: string | null,
    work: (tx: Database, batch: Batch | null) => Promise<T>,
    accept = false,
  ): Promise<T> {
    try {
      return await actorTransaction(
        this.pool,
        this.audit,
        actor,
        { action: write ? 'lps.edit' : 'lps.read', route: '/v1/initial-migration/:batchId', ip },
        async (tx) => {
          if (batchId && !z.uuid().safeParse(batchId).success) throw notFound();
          // Global initial-migration lock precedes source/target rows. It serializes seal, revision and apply.
          await tx.execute(
            write || accept
              ? sql`select pg_advisory_xact_lock(2146711115,0)`
              : sql`select pg_advisory_xact_lock_shared(2146711115,0)`,
          );
          const batch = batchId
            ? ((await tx.execute<Batch>(sql`select * from import_batch where id=${batchId} for share`)).rows[0] ?? null)
            : null;
          if (batchId && !batch) throw notFound();
          const sourceKind = batch?.source_kind ?? kind;
          if (!sourceKind) throw notFound();
          await this.scope(tx, actor, sourceKind, write, accept);
          return work(tx, batch);
        },
      );
    } catch (error) {
      if (error instanceof ProblemException && error.getStatus() === 403)
        try {
          await this.audit.record({
            userId: actor.id,
            organizationId: actor.organizationId,
            action: 'migration.access',
            objectType: 'initial_migration',
            objectId: batchId,
            outcome: 'denied',
            ip,
          });
        } catch {}
      throw error;
    }
  }
  private async record(
    tx: Database,
    actor: AuthUser,
    batchId: string,
    action: string,
    diff: unknown,
    ip: string | null,
  ) {
    return (
      await tx.execute<{
        id: string;
      }>(sql`insert into audit_entries(user_id,organization_id,action,object_type,object_id,outcome,diff,ip)
   values(${actor.id},${actor.organizationId},${action},'initial_migration',${batchId},'ok',${JSON.stringify(diff)}::jsonb,${ip}::inet) returning id`)
    ).rows[0]!.id;
  }
  /** Reuse the persisted Class-C migration authority and canonical lock order for the explicit PDF-map contour. */
  withManufacturerScope<T>(
    actor: AuthUser,
    batchId: string,
    write: boolean,
    ip: string | null,
    work: (tx: Database, batch: Batch) => Promise<T>,
  ) {
    return this.run(actor, batchId, null, write, ip, async (tx, batch) => {
      if (batch!.source_kind !== 'manufacturer') throw denied();
      return work(tx, batch!);
    });
  }
  /** CLI-only trial staging. Each corrected source is retained; only one accepted initial source per kind may be applied. */
  async stage(actor: AuthUser, kind: SourceKind, filename: string, bytes: Buffer, ip: string | null = null) {
    if (
      !['manufacturer', 'lps'].includes(kind) ||
      !filename ||
      filename.length > 255 ||
      /[\/\\\x00-\x1f]/.test(filename)
    )
      throw new ProblemException(400, 'migration_filename', 'Некорректное имя файла.');
    const evidence = await readInitialWorkbook(bytes, kind);
    return this.run(actor, null, kind, true, ip, async (tx) => {
      const existing = (
        await tx.execute<Batch>(
          sql`select * from import_batch where source_kind=${kind} and source_sha256=${evidence.sha256} for share`,
        )
      ).rows[0];
      if (existing) return { batchId: existing.id, rows: existing.row_count, replayed: true };
      const id = randomUUID(),
        auditId = await this.record(
          tx,
          actor,
          id,
          'migration.staged',
          { kind, sourceSha256: evidence.sha256, rows: evidence.rows.length, trial: true },
          ip,
        );
      const metadata = { dateSystem: evidence.dateSystem, columns: evidence.columns, header: evidence.header };
      await tx.execute(sql`insert into import_batch(id,source_kind,source_filename,source_sha256,source_bytes,sheet_name,source_metadata,row_count,started_by,audit_entry_id)
    values(${id},${kind},${filename},${evidence.sha256},${evidence.byteLength},${evidence.sheet},${JSON.stringify(metadata)}::jsonb,${evidence.rows.length},${actor.id},${auditId})`);
      for (const row of evidence.rows) {
        const payload = JSON.stringify(row);
        await tx.execute(sql`insert into import_row(batch_id,bin,sheet_name,excel_row_number,outcome,reason,raw,flags,raw_sha256)
     values(${id},${row.bin},${row.sheet},${row.row},'flagged','SME reconciliation required',${payload}::jsonb,${JSON.stringify(row.flags)}::jsonb,
      encode(sha256(convert_to((${payload}::jsonb)::text,'UTF8')),'hex'))`);
      }
      await this.mutationHook('staged', tx);
      return { batchId: id, rows: evidence.rows.length, replayed: false };
    });
  }
  async rows(actor: AuthUser, batchId: string, query: unknown, ip: string | null = null) {
    const page = parseOrThrow(pageSchema, query);
    return this.run(actor, batchId, null, false, ip, async (tx, b) => {
      const rows = (
        await tx.execute(sql`select r.id,r.excel_row_number,r.outcome,r.reason,r.raw,r.flags,r.raw_sha256,
    (select jsonb_build_object('id',s.id,'plan',s.detail,'resolvedAt',s.resolved_at,'resolvedBy',s.resolved_by)
     from import_resolution s where s.row_id=r.id order by s.resolved_at desc,s.id desc limit 1) as resolution
    from import_row r where r.batch_id=${batchId} order by r.excel_row_number limit ${page.limit} offset ${page.offset}`)
      ).rows;
      return { batchId, sourceKind: b!.source_kind, total: b!.row_count, ...page, rows };
    });
  }
  async resolve(actor: AuthUser, batchId: string, rowId: string, body: unknown, ip: string | null = null) {
    const input = parseOrThrow(resolutionSchema, body);
    return this.run(actor, batchId, null, true, ip, async (tx, b) => {
      if (!z.uuid().safeParse(rowId).success) throw notFound();
      const row = (
        await tx.execute<{ raw: OriginalRow }>(
          sql`select raw from import_row where id=${rowId} and batch_id=${batchId} for share`,
        )
      ).rows[0];
      if (!row) throw notFound();
      if ((await tx.execute(sql`select 1 from import_attestation where batch_id=${batchId}`)).rows.length)
        throw conflict('migration_sealed');
      const prior = (
        await tx.execute<{ id: string; detail: unknown }>(
          sql`select id,detail from import_resolution where row_id=${rowId} and batch_id=${batchId} order by resolved_at desc,id desc limit 1`,
        )
      ).rows[0];
      if ((prior?.id ?? null) !== input.supersedesId) throw conflict('migration_resolution_changed');
      validateRowPlan(b!.source_kind, row.raw, input.plan);
      await this.references(tx, b!.source_kind, [
        {
          id: rowId,
          row: row.raw.row,
          raw: row.raw,
          resolutionId: input.supersedesId ?? randomUUID(),
          plan: input.plan,
        },
      ]);
      const id = randomUUID(),
        auditId = await this.record(
          tx,
          actor,
          batchId,
          'migration.resolved',
          { rowId, resolutionId: id, supersedesId: input.supersedesId },
          ip,
        );
      await tx.execute(sql`insert into import_resolution(id,batch_id,row_id,kind,detail,resolved_by,supersedes_id,audit_entry_id)
    values(${id},${batchId},${rowId},'row_plan',${JSON.stringify(input.plan)}::jsonb,${actor.id},${input.supersedesId},${auditId})`);
      await this.mutationHook('resolved', tx);
      return { resolutionId: id };
    });
  }
  private async resolved(tx: Database, batchId: string): Promise<ResolvedRow[]> {
    const rows = (
      await tx.execute<{ id: string; row: number; raw: OriginalRow; resolutionId: string | null; plan: unknown }>(sql`
   select r.id,r.excel_row_number as row,r.raw,s.id as "resolutionId",s.detail as plan from import_row r
   left join lateral(select id,detail from import_resolution where row_id=r.id and batch_id=r.batch_id order by resolved_at desc,id desc limit 1)s on true
   where r.batch_id=${batchId} order by r.excel_row_number`)
    ).rows;
    if (rows.some((r) => !r.resolutionId)) throw conflict('migration_rows_unresolved');
    return rows.map((r) => ({ ...r, resolutionId: r.resolutionId!, plan: parseOrThrow(rowPlanSchema, r.plan) }));
  }
  private async manifest(tx: Database, batchId: string) {
    return (
      await tx.execute<{
        manifest: unknown;
        sha256: string;
      }>(sql`with m as (select coalesce(jsonb_agg(jsonb_build_object('rowId',r.id,'rowNumber',r.excel_row_number,
   'rawSha256',r.raw_sha256,'resolutionId',s.id,'planSha256',encode(sha256(convert_to(s.detail::text,'UTF8')),'hex')) order by r.excel_row_number),'[]'::jsonb) value
   from import_row r join lateral(select id,detail from import_resolution where row_id=r.id and batch_id=r.batch_id order by resolved_at desc,id desc limit 1)s on true where r.batch_id=${batchId})
   select value manifest,encode(sha256(convert_to(value::text,'UTF8')),'hex') sha256 from m`)
    ).rows[0]!;
  }
  async dryRun(actor: AuthUser, batchId: string, ip: string | null = null) {
    return this.run(actor, batchId, null, false, ip, async (tx, b) => {
      const resolved = await this.resolved(tx, batchId);
      validateResolvedRows(b!.source_kind, resolved);
      await this.references(tx, b!.source_kind, resolved);
      const m = await this.manifest(tx, batchId);
      return {
        batchId,
        rows: resolved.length,
        manifestSha256: m.sha256,
        imported: resolved.filter((r) => r.plan.outcome === 'imported').length,
        flagged: resolved.filter((r) => r.plan.outcome === 'flagged').length,
        rejected: resolved.filter((r) => r.plan.outcome === 'rejected').length,
        writes: 0,
        emails: 0,
      };
    });
  }
  async seal(actor: AuthUser, batchId: string, ip: string | null = null) {
    return this.run(actor, batchId, null, true, ip, async (tx, b) => {
      const rows = await this.resolved(tx, batchId);
      validateResolvedRows(b!.source_kind, rows);
      await this.references(tx, b!.source_kind, rows);
      const m = await this.manifest(tx, batchId),
        prior = (
          await tx.execute<{ id: string; manifest_sha256: string }>(
            sql`select id,manifest_sha256 from import_attestation where batch_id=${batchId} and kind='sme_seal'`,
          )
        ).rows[0];
      if (prior) {
        if (prior.manifest_sha256 !== m.sha256) throw conflict('migration_manifest_changed');
        return { sealId: prior.id, manifestSha256: m.sha256, replayed: true };
      }
      const id = randomUUID(),
        auditId = await this.record(
          tx,
          actor,
          batchId,
          'migration.sme_seal',
          { attestationId: id, manifestSha256: m.sha256 },
          ip,
        );
      await tx.execute(sql`insert into import_attestation(id,batch_id,kind,manifest_sha256,manifest,detail,attested_by,audit_entry_id)
    values(${id},${batchId},'sme_seal',${m.sha256},${JSON.stringify(m.manifest)}::jsonb,'{}'::jsonb,${actor.id},${auditId})`);
      await this.mutationHook('sealed', tx);
      return { sealId: id, manifestSha256: m.sha256, replayed: false };
    });
  }
  async accept(actor: AuthUser, batchId: string, body: unknown, ip: string | null = null) {
    const input = parseOrThrow(acceptanceSchema, body);
    return this.run(
      actor,
      batchId,
      null,
      false,
      ip,
      async (tx, b) => {
        const seal = (
          await tx.execute<{ id: string; manifest: unknown; manifest_sha256: string }>(
            sql`select id,manifest,manifest_sha256 from import_attestation where batch_id=${batchId} and kind='sme_seal'`,
          )
        ).rows[0];
        if (!seal) throw conflict('migration_not_sealed');
        const all = (
          await tx.execute<{ id: string }>(sql`select id from import_row where batch_id=${batchId} order by id`)
        ).rows.map((r) => r.id);
        const reviewed = new Set(input.reviewedRowIds);
        if (
          reviewed.size !== input.reviewedRowIds.length ||
          [...reviewed].some((id) => !all.includes(id)) ||
          reviewed.size < (b!.source_kind === 'lps' ? all.length : Math.min(200, all.length)) ||
          input.mismatchedFields * 100 >= input.fieldsCompared * 5
        )
          throw conflict('migration_acceptance_incomplete');
        const prior = (
          await tx.execute<{ id: string; detail: unknown }>(
            sql`select id,detail from import_attestation where batch_id=${batchId} and kind='imbc_acceptance'`,
          )
        ).rows[0];
        if (prior) {
          if (!isDeepStrictEqual(prior.detail, input)) throw conflict('migration_acceptance_changed');
          return { acceptanceId: prior.id, replayed: true };
        }
        const id = randomUUID(),
          auditId = await this.record(
            tx,
            actor,
            batchId,
            'migration.imbc_acceptance',
            {
              attestationId: id,
              manifestSha256: seal.manifest_sha256,
              reviewedRows: reviewed.size,
              fieldsCompared: input.fieldsCompared,
              mismatchedFields: input.mismatchedFields,
            },
            ip,
          );
        await tx.execute(sql`insert into import_attestation(id,batch_id,kind,manifest_sha256,manifest,detail,attested_by,audit_entry_id)
    values(${id},${batchId},'imbc_acceptance',${seal.manifest_sha256},${JSON.stringify(seal.manifest)}::jsonb,${JSON.stringify(input)}::jsonb,${actor.id},${auditId})`);
        return { acceptanceId: id, replayed: false };
      },
      true,
    );
  }
  /** No HTTP apply route. The reviewed CLI operation pins both real attestation IDs and exact source SHA. */
  async apply(
    actor: AuthUser,
    batchId: string,
    pins: { sourceSha256: string; sealId: string; acceptanceId: string; manifestSha256: string },
    ip: string | null = null,
  ) {
    return this.run(actor, batchId, null, true, ip, async (tx, b) => {
      const seal = (
        await tx.execute<{ id: string; manifest_sha256: string; manifest: unknown }>(
          sql`select id,manifest_sha256,manifest from import_attestation where batch_id=${batchId} and kind='sme_seal'`,
        )
      ).rows[0];
      const accepted = (
        await tx.execute<{ id: string }>(
          sql`select id from import_attestation where batch_id=${batchId} and kind='imbc_acceptance'`,
        )
      ).rows[0];
      if (
        !seal ||
        !accepted ||
        b!.source_sha256 !== pins.sourceSha256 ||
        seal.id !== pins.sealId ||
        accepted.id !== pins.acceptanceId ||
        seal.manifest_sha256 !== pins.manifestSha256
      )
        throw conflict('migration_apply_pins');
      const prior = (
        await tx.execute<{ id: string; report: unknown }>(
          sql`select id,report from import_apply_run where batch_id=${batchId}`,
        )
      ).rows[0];
      if (prior) return { runId: prior.id, report: prior.report, noChange: true };
      if ((await tx.execute(sql`select 1 from import_apply_run where source_kind=${b!.source_kind}`)).rows.length)
        throw conflict('migration_initial_source_already_applied');
      const rows = await this.resolved(tx, batchId);
      validateResolvedRows(b!.source_kind, rows);
      await this.references(tx, b!.source_kind, rows);
      const m = await this.manifest(tx, batchId);
      if (m.sha256 !== pins.manifestSha256) throw conflict('migration_manifest_changed');
      const report = await applyInitialTargets(tx, actor, batchId, b!.source_kind, rows, ip);
      await this.mutationHook('targets', tx);
      const id = randomUUID(),
        auditId = await this.record(
          tx,
          actor,
          batchId,
          'migration.applied',
          { runId: id, manifestSha256: m.sha256, ...report },
          ip,
        );
      await tx.execute(sql`insert into import_apply_run(id,batch_id,source_kind,sme_seal_id,acceptance_id,manifest_sha256,applied_by,report,audit_entry_id)
    values(${id},${batchId},${b!.source_kind},${seal.id},${accepted.id},${m.sha256},${actor.id},${JSON.stringify(report)}::jsonb,${auditId})`);
      await this.mutationHook('applied', tx);
      return { runId: id, report, noChange: false };
    });
  }
  private async references(tx: Database, kind: SourceKind, rows: ResolvedRow[]) {
    await tx.execute(sql`select pg_advisory_xact_lock_shared(2146711107,3)`);
    // Коды справочников — только из DICTIONARY_CODES: опечатка в коде (раньше `priority` и `kp_ved`)
    // отклоняла каждую строку с приоритетом IMBC или КПВЭД как migration_reference_unapproved (MIG-03, MIG-09).
    const references: { id: string; dictionary: DictionaryCode; code?: string }[] = [];
    const add = (id: string | null, dictionary: DictionaryCode) => {
      if (id) references.push({ id, dictionary });
    };
    for (const r of rows) {
      if (r.plan.outcome === 'rejected') continue;
      if (kind === 'lps')
        for (const p of r.plan.lps) {
          add(p.sourceTypeId, 'programme');
          add(p.statusId, 'lps_status');
          for (const id of p.countryIds) add(id, 'country');
          for (const id of p.commodityTypeIds) add(id, 'commodity_type');
          for (const l of p.locations) add(l.regionId, 'region');
        }
      else {
        const p = r.plan.manufacturer!;
        for (const site of p.company.sites) add(site.regionId, 'region');
        for (const product of p.products) {
          add(product.commodityTypeId, 'commodity_type');
          add(product.programmeId, 'programme');
          add(product.priorityId, 'imbc_priority');
          if (product.tnved?.entryId)
            references.push({ id: product.tnved.entryId, dictionary: 'tn_ved', code: product.tnved.code });
          for (const c of product.kpved)
            if (c.entryId) references.push({ id: c.entryId, dictionary: 'kpved', code: c.code });
        }
        for (const id of p.engagement?.sourceEntryIds ?? []) add(id, 'acquisition_source');
        for (const claim of p.certificates) add(claim.typeId, 'certificate_type');
        for (const id of p.cooperationOperatorIds) {
          const operator = (
            await tx.execute<{ code: string }>(
              sql`select c.code from canonical_major_operator c join organizations o on o.id=c.organization_id and o.type='operator' and o.is_major_operator where c.organization_id=${id} for share of o`,
            )
          ).rows[0];
          const source = r.raw.cells.find((cell) => cell.address === 'Q' + r.row)?.value ?? '';
          if (!operator || !new RegExp(`(^|[^A-Z0-9])${operator.code}([^A-Z0-9]|$)`, 'i').test(source))
            throw conflict('migration_cooperation_source_unresolved');
        }
        if (p.surveys.some((s) => s.fileReference !== null)) throw conflict('migration_pdf_mapping_required');
      }
    }
    for (const ref of references) {
      const record = (
        await tx.execute<{
          code: string;
          dictionary: string;
          retired: boolean;
          parent_code: string | null;
          parent_dictionary: string | null;
        }>(sql`
   select e.code,d.code dictionary,e.retired_at is not null retired,p.code parent_code,pd.code parent_dictionary from dictionary_entry e join dictionary d on d.id=e.dictionary_id
   left join dictionary_entry p on p.id=e.parent_entry_id left join dictionary pd on pd.id=p.dictionary_id where e.id=${ref.id} for share of e`)
      ).rows[0];
      if (
        !record ||
        record.retired ||
        record.dictionary !== ref.dictionary ||
        (ref.code && ref.code !== record.code) ||
        (ref.dictionary === 'commodity_type' &&
          (record.parent_dictionary !== 'commodity_group' ||
            !['A', 'B', 'C', 'D', 'E'].includes(record.parent_code ?? ''))) ||
        (ref.dictionary === 'programme' && !['LC', 'LPS'].includes(record.code)) ||
        (ref.dictionary === 'country' && !/^[A-Z]{2}$/.test(record.code))
      )
        throw conflict('migration_reference_unapproved');
    }
  }
}
