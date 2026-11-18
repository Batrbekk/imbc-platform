import {
  lpsEvidencePageSchema,
  lpsSourceResolutionPageSchema,
  lpsSourceResolutionSchema,
  type LpsEvidenceQuery,
  type LpsSourceResolution,
  type LpsSourceResolutionWrite,
} from '@imbc/contracts';
import { sql } from 'drizzle-orm';
import type { AuditService } from '../../common/audit.service.js';
import { ProblemException } from '../../common/problem.js';
import type { Database } from '../../database/database.module.js';
import { auditEntries, lpsSourceResolution } from '../../database/schema/index.js';
import type { AuthUser } from '../auth/auth.types.js';

type EvidenceContext = { actor: AuthUser; ip: string | null };
const titles = {
  lps_evidence_missing: {
    kk: 'LPS жазбасы немесе оның бастапқы дерегі табылмады.',
    ru: 'Запись LPS или связанная исходная строка не найдена.',
    en: 'The LPS entry or its linked source row was not found.',
  },
  lps_evidence_conflict: {
    kk: 'Шешім өзгерді. Тарихты жаңартып, қайта көріңіз.',
    ru: 'Решение изменилось. Обновите историю и повторите попытку.',
    en: 'The decision changed. Refresh the history and try again.',
  },
  lps_evidence_operation_reused: {
    kk: 'Бұл әрекет кілті басқа шешімді сақтау үшін қолданылған.',
    ru: 'Ключ операции уже использован для другого решения.',
    en: 'This operation key was already used for a different decision.',
  },
} as const;
function fail(context: EvidenceContext, status: number, code: keyof typeof titles): never {
  const locale = context.actor.locale;
  throw new ProblemException(status, code, titles[code][locale === 'en' || locale === 'ru' ? locale : 'kk']);
}
const liveEntry = sql`select e.id from lps_entry e join lps_company c on c.id=e.lps_company_id
  where e.deleted_at is null and c.deleted_at is null`;
const resolutionColumns = sql`id,revision,supersedes_id "supersedesId",decision,
  recorded_by "recordedBy",recorded_at "recordedAt"`;
type StoredResolution = Omit<LpsSourceResolution, 'recordedAt'> & { recordedAt: Date | string };
const receipt = ({ recordedAt, ...rest }: StoredResolution) =>
  lpsSourceResolutionSchema.parse({ ...rest, recordedAt: new Date(recordedAt).toISOString() });

async function exactSource(tx: Database, context: EvidenceContext, entryId: string, rowId: string) {
  const result = (
    await tx.execute<{ targetId: string }>(sql`
    select s.target_id "targetId" from lps_entry_source s
    where s.lps_entry_id=${entryId} and s.import_row_id=${rowId} and s.lps_entry_id in (${liveEntry})`)
  ).rows[0];
  if (!result) fail(context, 404, 'lps_evidence_missing');
  return result;
}

/** Invoked only in the canonical LPS action transaction after the full staff scope check. */
export async function listLpsEvidence(
  tx: Database,
  audit: AuditService,
  context: EvidenceContext,
  entryId: string,
  query: LpsEvidenceQuery,
) {
  if (!(await tx.execute(sql`${liveEntry} and e.id=${entryId}`)).rows.length)
    fail(context, 404, 'lps_evidence_missing');
  const { limit, offset } = query;
  const count = await tx.execute<{ total: number }>(sql`
    select count(*)::int total from lps_entry_source where lps_entry_id=${entryId}`);
  const items = await tx.execute<{ currentResolution: StoredResolution | null }>(sql`
    select s.import_row_id "rowId", s.batch_id "batchId", b.source_filename "sourceFilename",
    b.source_sha256 "sourceSha256", original.raw_sha256 "rawSha256", original.raw,
    jsonb_build_object('id',p.id,'outcome',p.detail->'outcome',
      'reason',p.detail->'reason','evidenceCells',p.detail->'evidenceCells') "acceptedPlan",
    head.resolution as "currentResolution"
    from lps_entry_source s
    join import_row original on original.id=s.import_row_id and original.batch_id=s.batch_id
    join import_batch b on b.id=s.batch_id
    join import_resolution p on p.id=s.accepted_plan_id
    left join lateral (select jsonb_build_object('id',h.id,'revision',h.revision,'supersedesId',h.supersedes_id,
      'decision',h.decision,'recordedBy',h.recorded_by,'recordedAt',h.recorded_at) as resolution
      from lps_source_resolution h where h.lps_entry_id=s.lps_entry_id and h.row_id=s.import_row_id order by revision desc limit 1) head on true
    where s.lps_entry_id=${entryId} order by original.excel_row_number,s.import_row_id limit ${limit} offset ${offset}`);
  const page = lpsEvidencePageSchema.parse({
    entryId,
    total: count.rows[0]!.total,
    offset,
    limit,
    items: items.rows.map((row) => ({
      ...row,
      currentResolution: row.currentResolution ? receipt(row.currentResolution) : null,
    })),
  });
  await audit.record(
    {
      userId: context.actor.id,
      organizationId: context.actor.organizationId,
      action: 'lps.read',
      objectType: 'lps_entry',
      objectId: entryId,
      ip: context.ip,
      diff: { operation: 'source_evidence_read', offset, limit, count: page.items.length },
    },
    tx,
  );
  return page;
}

export async function listLpsResolutions(
  tx: Database,
  audit: AuditService,
  context: EvidenceContext,
  entryId: string,
  rowId: string,
  query: LpsEvidenceQuery,
) {
  await exactSource(tx, context, entryId, rowId);
  const { limit, offset } = query;
  const count = await tx.execute<{ total: number }>(sql`select count(*)::int total from lps_source_resolution
    where lps_entry_id=${entryId} and row_id=${rowId}`);
  const rows = await tx.execute<StoredResolution>(sql`select ${resolutionColumns} from lps_source_resolution
    where lps_entry_id=${entryId} and row_id=${rowId} order by revision desc limit ${limit} offset ${offset}`);
  const page = lpsSourceResolutionPageSchema.parse({
    entryId,
    rowId,
    total: count.rows[0]!.total,
    limit,
    offset,
    items: rows.rows.map(receipt),
  });
  await audit.record(
    {
      userId: context.actor.id,
      organizationId: context.actor.organizationId,
      action: 'lps.read',
      objectType: 'lps_entry',
      objectId: entryId,
      ip: context.ip,
      diff: { operation: 'source_resolution_history_read', rowId, offset, limit, count: page.items.length },
    },
    tx,
  );
  return page;
}

export async function appendLpsResolution(
  tx: Database,
  context: EvidenceContext,
  entryId: string,
  rowId: string,
  input: LpsSourceResolutionWrite,
) {
  const { targetId } = await exactSource(tx, context, entryId, rowId);
  const previous = (
    await tx.execute<StoredResolution>(sql`select ${resolutionColumns} from lps_source_resolution
    where lps_entry_id=${entryId} and row_id=${rowId} and recorded_by=${context.actor.id}
    and operation_key=${input.operationKey}`)
  ).rows[0];
  if (previous) {
    if (previous.supersedesId !== input.supersedesId || previous.decision !== input.decision)
      fail(context, 409, 'lps_evidence_operation_reused');
    return receipt(previous);
  }
  const head = (
    await tx.execute<StoredResolution>(sql`select ${resolutionColumns} from lps_source_resolution
    where lps_entry_id=${entryId} and row_id=${rowId} order by revision desc limit 1`)
  ).rows[0];
  if ((head?.id ?? null) !== input.supersedesId) fail(context, 409, 'lps_evidence_conflict');
  const recordedAt = new Date();
  const id = (await tx.execute<{ id: string }>(sql`select uuidv7() id`)).rows[0]!.id;
  const result = receipt({
    id,
    revision: (head?.revision ?? 0) + 1,
    supersedesId: input.supersedesId,
    decision: input.decision,
    recordedBy: context.actor.id,
    recordedAt,
  });
  const [audit] = await tx
    .insert(auditEntries)
    .values({
      userId: context.actor.id,
      organizationId: context.actor.organizationId,
      action: 'lps.edit',
      objectType: 'lps_entry',
      objectId: entryId,
      ip: context.ip,
      at: recordedAt,
      diff: { operation: 'source_resolution', rowId, before: head ? receipt(head) : null, after: result },
    })
    .returning({ id: auditEntries.id });
  await tx.insert(lpsSourceResolution).values({
    ...result,
    entryId,
    rowId,
    targetId,
    recordedAt,
    operationKey: input.operationKey,
    auditEntryId: audit!.id,
  });
  return result;
}
