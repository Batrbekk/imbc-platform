import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { notFound } from '../../common/actor-transaction.js';
import { parseOrThrow, ProblemException } from '../../common/problem.js';
import type { Database } from '../../database/database.module.js';
import type { AuthUser } from '../auth/auth.types.js';
import { SiteSurveyPublicationService } from '../site-survey/site-survey-publication.service.js';
import { captureSurveyReport } from '../site-survey/survey-report.js';
import { lockedSurveyRecord, normalizeSurveyRecord, surveyClock, surveyViews } from '../site-survey/survey-store.js';
import { replaceSurveyRecord } from '../site-survey/survey-operation.js';
import { InitialImportService } from './initial-import.service.js';
import { readPdfMappingSource, type PdfMappingRow } from './pdf-mapping-source.js';
import { sha } from './import-plan.js';
const conflict = (code: string) =>
  new ProblemException(409, code, 'Нужна точная сверка таблицы соответствий и подписанного PDF.');
const attachSchema = z.strictObject({
  sourceSha256: z.string().regex(/^[0-9a-f]{64}$/),
  bin: z.string().regex(/^\d{12}$/),
  reference: z.string().min(1).max(512),
  surveyRecordId: z.uuid(),
  fileObjectId: z.uuid(),
  fileVersionId: z.uuid(),
  expectedUpdatedAt: z.string().datetime({ offset: true }),
  signed: z.literal(true),
  decision: z.string().trim().min(1).max(10000),
});
@Injectable()
export class PdfMappingService {
  constructor(private readonly imports: InitialImportService) {}
  protected async mutationHook(_phase: 'record' | 'projection' | 'resolution', _tx: Database): Promise<void> {}
  private async accepted(tx: Database, batchId: string) {
    const accepted = (
      await tx.execute<{ id: string }>(sql`select a.id from import_apply_run r join import_attestation a
  on a.id=r.acceptance_id and a.batch_id=r.batch_id and a.kind='imbc_acceptance' and a.manifest_sha256=r.manifest_sha256
  join import_attestation s on s.id=r.sme_seal_id and s.batch_id=r.batch_id and s.kind='sme_seal' and s.manifest_sha256=r.manifest_sha256
  where r.batch_id=${batchId} and r.source_kind='manufacturer'`)
    ).rows[0];
    if (!accepted) throw conflict('migration_pdf_parent_not_applied');
    return accepted.id;
  }
  private async audit(
    tx: Database,
    actor: AuthUser,
    batchId: string,
    action: string,
    diff: unknown,
    ip: string | null,
  ) {
    return (
      await tx.execute<{ id: string }>(sql`
  insert into audit_entries(user_id,organization_id,action,object_type,object_id,outcome,diff,ip)
  values(${actor.id},${actor.organizationId},${action},'initial_migration',${batchId},'ok',${JSON.stringify(diff)}::jsonb,${ip}::inet)returning id`)
    ).rows[0]!.id;
  }
  /** Files are registered/scanned through the existing file contour; this accepts only an explicit table, never PDF bytes. */
  async stage(actor: AuthUser, batchId: string, filename: string, bytes: Buffer, ip: string | null = null) {
    if (!filename || filename.length > 255 || /[\/\\\x00-\x1f]/.test(filename))
      throw conflict('migration_pdf_map_filename');
    const evidence = await readPdfMappingSource(bytes, filename);
    return this.imports.withManufacturerScope(actor, batchId, true, ip, async (tx) => {
      const acceptedId = await this.accepted(tx, batchId),
        prior = (
          await tx.execute<{ id: string; row_count: number }>(
            sql`select id,row_count from import_pdf_map_batch where batch_id=${batchId} and source_sha256=${evidence.sha256}`,
          )
        ).rows[0];
      if (prior) return { mapId: prior.id, rows: prior.row_count, replayed: true };
      const id = randomUUID(),
        audit = await this.audit(
          tx,
          actor,
          batchId,
          'migration.pdf_map_staged',
          { mapId: id, sourceSha256: evidence.sha256, rows: evidence.rows.length },
          ip,
        );
      await tx.execute(sql`insert into import_pdf_map_batch(id,batch_id,accepted_attestation_id,source_filename,source_sha256,source_bytes,source_metadata,row_count,staged_by,audit_entry_id)
    values(${id},${batchId},${acceptedId},${filename},${evidence.sha256},${evidence.byteLength},${JSON.stringify({ format: evidence.format, sheet: evidence.sheet, dateSystem: evidence.dateSystem, header: evidence.header })}::jsonb,${evidence.rows.length},${actor.id},${audit})`);
      for (const row of evidence.rows) {
        const raw = JSON.stringify(row);
        await tx.execute(sql`insert into import_pdf_map_row(map_id,batch_id,source_row_number,raw,raw_sha256)
    values(${id},${batchId},${row.row},${raw}::jsonb,encode(sha256(convert_to((${raw}::jsonb)::text,'UTF8')),'hex'))`);
      }
      return { mapId: id, rows: evidence.rows.length, replayed: false };
    });
  }
  async rows(actor: AuthUser, batchId: string, mapId: string, query: unknown, ip: string | null = null) {
    const page = parseOrThrow(
      z.strictObject({
        limit: z.coerce.number().int().min(1).max(100).default(50),
        offset: z.coerce.number().int().nonnegative().default(0),
      }),
      query,
    );
    return this.imports.withManufacturerScope(actor, batchId, false, ip, async (tx) => {
      const map = await this.map(tx, batchId, mapId);
      return {
        mapId,
        sourceSha256: map.source_sha256,
        total: map.row_count,
        ...page,
        rows: (
          await tx.execute(sql`select r.id,r.source_row_number,r.raw,r.raw_sha256,s.id as resolution_id,s.detail,s.receipt
    from import_pdf_map_row r left join import_pdf_map_resolution s on s.row_id=r.id and s.batch_id=r.batch_id
    where r.map_id=${mapId} and r.batch_id=${batchId} order by r.source_row_number limit ${page.limit} offset ${page.offset}`)
        ).rows,
      };
    });
  }
  private async map(tx: Database, batchId: string, mapId: string) {
    if (!z.uuid().safeParse(mapId).success) throw notFound();
    const map = (
      await tx.execute<{ source_sha256: string; row_count: number }>(sql`
  select source_sha256,row_count from import_pdf_map_batch where id=${mapId} and batch_id=${batchId} for share`)
    ).rows[0];
    if (!map) throw notFound();
    return map;
  }
  async attach(
    actor: AuthUser,
    batchId: string,
    mapId: string,
    rowId: string,
    body: unknown,
    ip: string | null = null,
  ) {
    const input = parseOrThrow(attachSchema, body);
    return this.imports.withManufacturerScope(actor, batchId, true, ip, async (tx) => {
      const map = await this.map(tx, batchId, mapId),
        acceptedId = await this.accepted(tx, batchId);
      if (map.source_sha256 !== input.sourceSha256) throw conflict('migration_pdf_map_pins');
      if (!z.uuid().safeParse(rowId).success) throw notFound();
      const row = (
        await tx.execute<{ raw: PdfMappingRow; raw_sha256: string }>(sql`
    select raw,raw_sha256 from import_pdf_map_row where id=${rowId} and map_id=${mapId} and batch_id=${batchId} for share`)
      ).rows[0];
      if (!row) throw notFound();
      if (
        row.raw.flags.some((f) => f !== 'bin_numeric_source') ||
        row.raw.bin !== input.bin ||
        (row.raw.reference ?? row.raw.filename) !== input.reference
      )
        throw conflict('migration_pdf_source_unresolved');
      const prior = (
        await tx.execute<{ id: string; detail: unknown; receipt: unknown }>(
          sql`select id,detail,receipt from import_pdf_map_resolution where row_id=${rowId}`,
        )
      ).rows[0];
      if (prior) {
        if (!isDeepStrictEqual(prior.detail, input)) throw conflict('migration_pdf_resolution_changed');
        return { resolutionId: prior.id, receipt: prior.receipt, replayed: true };
      }
      const scope = (
        await tx.execute<{
          profileId: string;
          organizationId: string;
          organizationName: string;
          profileStatus: 'draft' | 'submitted' | 'verified' | 'revision_required';
        }>(sql`
    select p.id as "profileId",p.organization_id as "organizationId",o.name as "organizationName",p.status as "profileStatus" from import_target t
    join manufacturer_profile p on p.id=t.target_id and p.organization_id=t.organization_id join organizations o on o.id=p.organization_id and o.bin=${input.bin} and o.type='manufacturer'
    where t.batch_id=${batchId} and t.target_kind='manufacturer_profile' and t.scope_key=${input.bin} for no key update of p`)
      ).rows[0];
      if (!scope) throw conflict('migration_pdf_company_scope');
      const proof = (
        await tx.execute(sql`select 1 from import_target t join import_source_link l on l.target_id=t.id and l.batch_id=t.batch_id
    where t.batch_id=${batchId} and t.target_kind='site_survey_record'and t.target_id=${input.surveyRecordId} and t.organization_id=${scope.organizationId}`)
      ).rows[0];
      if (!proof) throw conflict('migration_pdf_survey_scope');
      const before = await lockedSurveyRecord(tx, scope, input.surveyRecordId);
      if (
        !before ||
        before.source !== 'migration' ||
        before.updated_at !== input.expectedUpdatedAt ||
        before.file_object_id !== null
      )
        throw conflict('migration_pdf_survey_changed');
      const publication = new SiteSurveyPublicationService(),
        observation = await publication.observeBeforeMutation(tx, scope);
      const version = await captureSurveyReport(tx, scope, input.fileObjectId, null);
      if (version !== input.fileVersionId) throw conflict('migration_pdf_file_version_changed');
      const file = (
        await tx.execute<{ original_name: string; media: string; declared: string }>(
          sql`select original_name,detected_media_type media,declared_media_type declared from file_version where id=${version}`,
        )
      ).rows[0];
      if (
        !file ||
        file.media !== 'application/pdf' ||
        file.declared !== 'application/pdf' ||
        (row.raw.filename && row.raw.filename !== file.original_name)
      )
        throw conflict('migration_pdf_file_reference');
      const after = await normalizeSurveyRecord(tx, {
        ...before,
        file_object_id: input.fileObjectId,
        file_version_id: input.fileVersionId,
        updated_at: await surveyClock(tx, before),
      });
      const receipt = (await surveyViews(tx, scope, [after]))[0]!,
        beforeView = (await surveyViews(tx, scope, [before]))[0]!;
      await replaceSurveyRecord(tx, {
        actorId: actor.id,
        ip,
        before,
        after,
        beforeView,
        afterView: receipt,
        idempotencyKey: randomUUID(),
        requestFingerprint: sha({ mapId, rowId, ...input }),
      });
      await this.mutationHook('record', tx);
      await publication.refreshAfterMutation(tx, scope, observation);
      await this.mutationHook('projection', tx);
      const id = randomUUID(),
        audit = await this.audit(
          tx,
          actor,
          batchId,
          'migration.pdf_attached',
          {
            resolutionId: id,
            mapId,
            rowId,
            sourceSha256: input.sourceSha256,
            rawSha256: row.raw_sha256,
            acceptedId,
            profileId: scope.profileId,
            recordId: before.id,
          },
          ip,
        );
      await tx.execute(sql`insert into import_pdf_map_resolution(id,row_id,map_id,batch_id,accepted_attestation_id,survey_record_id,organization_id,file_object_id,file_version_id,detail,receipt,before_record,after_record,resolved_by,audit_entry_id)
    values(${id},${rowId},${mapId},${batchId},${acceptedId},${before.id},${scope.organizationId},${input.fileObjectId},${input.fileVersionId},${JSON.stringify(input)}::jsonb,${JSON.stringify(receipt)}::jsonb,${JSON.stringify(before)}::jsonb,${JSON.stringify(after)}::jsonb,${actor.id},${audit})`);
      await this.mutationHook('resolution', tx);
      return { resolutionId: id, receipt, replayed: false };
    });
  }
}
