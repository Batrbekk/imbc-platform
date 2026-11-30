/**
 * Одноразовая идемпотентная загрузка снимка Adata от 27.11.2026 (IMBC-07, IMBC-10, MAN-06/07, MIG-09/10).
 * Пишет то же, что терминальная транзакция worker после настоящего ответа (worker/adata-prefill.job.ts `received`):
 * попытка `import` в состоянии received, named Main subset, предзаполненные значения, outbox Main и неизменяемый
 * нормализованный DD receipt с outbox. Дальше штатные worker'ы строят ревизию Main и текущую запись DD.
 * Без вызова Adata и без единицы квоты: `adata_allowance` не меняется, `allowance_period` пуст — это расход
 * аналитика 27.11, а не наш. Опубликованный отчёт DD (portal_diligence_report) и уровень риска ставит только SME.
 */
import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { AuditService } from '../../common/audit.service.js';
import type { Database } from '../../database/database.module.js';
import * as schema from '../../database/schema/index.js';
import { recordDiligenceSourceReceipt } from '../due-diligence/source-snapshot-store.js';
import { requestMainSourceRefresh } from '../profiles/main-source-refresh.service.js';
import {
  PROTOTYPE_SNAPSHOT_DATE,
  PROTOTYPE_SNAPSHOT_SOURCE,
  type PrototypeLegalFacts,
  type PrototypeSnapshotReport,
} from './prototype-snapshot.js';

export const PROTOTYPE_SNAPSHOT_AUDIT_ACTION = 'adata.snapshot_loaded';
export const PROTOTYPE_SNAPSHOT_AUDIT_OBJECT = 'adata_snapshot';

export type LoadOutcome =
  | 'loaded'
  | 'already_loaded'
  | 'newer_answer'
  | 'active_attempt'
  | 'no_profile'
  | 'deleted_organization'
  | 'scope_conflict';

export interface PrototypeLoadSummary {
  bins: number;
  outcomes: Record<LoadOutcome, number>;
  /** Статусы снимка у загруженных компаний — справка, не риск. */
  loadedStatuses: Record<string, number>;
  prefilledValues: number;
  receipts: Record<string, number>;
  failed: Record<string, number>;
}

const zero = (): Record<LoadOutcome, number> => ({
  loaded: 0, already_loaded: 0, newer_answer: 0, active_attempt: 0, no_profile: 0, deleted_organization: 0, scope_conflict: 0,
});
const add = (c: Record<string, number>, k: string, by = 1) => {
  c[k] = (c[k] ?? 0) + by;
};
const sqlState = (error: unknown) => {
  const e = error as { code?: unknown; cause?: { code?: unknown } } | null;
  const code = e?.code ?? e?.cause?.code;
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : 'unknown';
};

/** Одна компания — одна транзакция, порядок блокировок как у производителей попыток: профиль → организация → проверка. */
async function loadOne(tx: Database, report: PrototypeSnapshotReport): Promise<{ outcome: LoadOutcome; prefilled: number }> {
  await tx.execute(sql`set local lock_timeout = '5s'`);
  const { rows: profiles } = await tx.execute<{ profileId: string; organizationId: string; deleted: boolean }>(sql`
    select p.id as "profileId",p.organization_id as "organizationId",
      exists(select 1 from admin_organization_deletion d where d.organization_id=o.id) as deleted
    from organizations o join manufacturer_profile p on p.organization_id=o.id
    where o.bin=${report.bin} and o.type='manufacturer'
    for no key update of p`);
  if (profiles.length !== 1) return { outcome: profiles.length ? 'scope_conflict' : 'no_profile', prefilled: 0 };
  const { profileId, organizationId, deleted } = profiles[0]!;
  if (deleted) return { outcome: 'deleted_organization', prefilled: 0 };
  await tx.execute(sql`select 1 from organizations where id=${organizationId} for share`);
  const checks = await tx.execute<{ id: string; organizationId: string; isMock: boolean }>(sql`
    select id,organization_id as "organizationId",is_mock as "isMock" from external_check
    where profile_id=${profileId} and connector='adata' for no key update`);
  let checkId = checks.rows[0]?.id;
  if (checks.rows[0] && (checks.rows[0].isMock || checks.rows[0].organizationId !== organizationId))
    return { outcome: 'scope_conflict', prefilled: 0 };
  if (checkId) {
    const { rows: [state] } = await tx.execute<{ loaded: boolean; active: boolean; newer: boolean }>(sql`
      select
        exists(select 1 from external_check_attempt where external_check_id=${checkId} and source=${PROTOTYPE_SNAPSHOT_SOURCE}) as loaded,
        exists(select 1 from external_check_attempt where external_check_id=${checkId} and state in ('queued','polling')) as active,
        exists(select 1 from external_check_attempt where external_check_id=${checkId} and state='received'
          and not is_test_data and completed_at>${report.checkedAt}::timestamptz) as newer`);
    if (state!.loaded) return { outcome: 'already_loaded', prefilled: 0 };
    if (state!.active) return { outcome: 'active_attempt', prefilled: 0 };
    if (state!.newer) return { outcome: 'newer_answer', prefilled: 0 };
  } else {
    const [created] = await tx
      .insert(schema.externalCheck)
      .values({ profileId, organizationId, connector: 'adata' })
      .onConflictDoNothing({ target: [schema.externalCheck.profileId, schema.externalCheck.connector] })
      .returning({ id: schema.externalCheck.id });
    // A concurrent producer created the check after our read: let the next run decide on its attempts.
    if (!created) return { outcome: 'active_attempt', prefilled: 0 };
    checkId = created.id;
  }
  // request_sent_at is the analyst's read of 27.11: the dispatcher's "last verified" date and the IMBC-07 quarter count
  // from it. allowance_period stays empty: our counter did not reserve this unit.
  const { rows: [attempt] } = await tx.execute<{ id: string; completedAt: string }>(sql`
    insert into external_check_attempt
      (external_check_id,"trigger",state,bin,requested_at,request_sent_at,completed_at,value,source,is_test_data)
    values (${checkId},'import','received',${report.bin},${report.checkedAt}::timestamptz,${report.checkedAt}::timestamptz,
      ${report.checkedAt}::timestamptz,${JSON.stringify(report.main)}::jsonb,${PROTOTYPE_SNAPSHOT_SOURCE},false)
    returning id,completed_at::text as "completedAt"`);
  await tx.execute(sql`update external_check set latest_attempt_id=${attempt!.id} where id=${checkId}`);
  if (report.prefill.length)
    await tx
      .insert(schema.prefilledValue)
      .values(report.prefill.map((r) => ({
        profileId, organizationId, attemptId: attempt!.id, source: 'adata' as const,
        field: r.field, position: r.position, value: r.value, label: r.label, readAt: new Date(report.checkedAt),
      })))
      .onConflictDoNothing();
  if (!(await requestMainSourceRefresh(tx, profileId, organizationId, attempt!.id)))
    throw new Error('Main source refresh was not requested');
  if (!(await recordDiligenceSourceReceipt(tx, { profileId, organizationId, attemptId: attempt!.id, ...report.receipt })))
    throw new Error('Diligence receipt was not recorded');
  return { outcome: 'loaded', prefilled: report.prefill.length };
}

export async function loadPrototypeSnapshot(
  pool: pg.Pool,
  reports: readonly PrototypeSnapshotReport[],
  snapshotSha256: string,
): Promise<PrototypeLoadSummary> {
  const db = drizzle(pool, { schema, casing: 'snake_case' }) as unknown as Database;
  const summary: PrototypeLoadSummary = {
    bins: reports.length, outcomes: zero(), loadedStatuses: {}, prefilledValues: 0, receipts: {}, failed: {},
  };
  for (const report of reports) {
    try {
      const result = await db.transaction((tx) => loadOne(tx as unknown as Database, report));
      add(summary.outcomes, result.outcome);
      if (result.outcome === 'loaded') {
        summary.prefilledValues += result.prefilled;
        add(summary.loadedStatuses, report.status);
        add(summary.receipts, report.receipt.state);
      }
    } catch (error) {
      // Only SQLSTATE: a database message could quote the packet.
      add(summary.failed, sqlState(error));
    }
  }
  // AUD-01: one load event with numbers only. No BIN, name or value.
  await new AuditService(db).record({
    action: PROTOTYPE_SNAPSHOT_AUDIT_ACTION,
    objectType: PROTOTYPE_SNAPSHOT_AUDIT_OBJECT,
    objectId: null,
    outcome: Object.keys(summary.failed).length ? 'failed' : 'ok',
    diff: { snapshotDate: PROTOTYPE_SNAPSHOT_DATE, source: PROTOTYPE_SNAPSHOT_SOURCE, snapshotSha256, ...summary },
  });
  return summary;
}

// --- Сверка с черновиком из данных аналитика (MIG-09/10) ---

export const RECONCILED_FIELDS = ['name', 'director', 'legalAddress', 'oked', 'legalForm', 'registered'] as const;
export type ReconciledField = (typeof RECONCILED_FIELDS)[number];
export type FieldStatus = 'match' | 'differs' | 'empty_ours' | 'empty_adata' | 'empty_both';
export interface ReconciliationRow {
  bin: string;
  /** no_profile — БИН нет у нас; no_draft — нет ревизии Main из начального импорта. */
  scope: 'draft' | 'no_profile' | 'no_draft';
  snapshotStatus: string;
  fields: Record<ReconciledField, { status: FieldStatus; ours: string | null; adata: string | null }>;
}
export interface ReconciliationSummary {
  bins: number;
  scopes: Record<string, number>;
  fields: Record<ReconciledField, Record<FieldStatus, number>>;
  binsWithDifferences: number;
}

/** Регистр, пробелы и кавычки (а также NFKC-формы тех же знаков). */
export function normalizeForComparison(value: string | null): string | null {
  if (value === null) return null;
  const s = value
    .normalize('NFKC')
    .replace(/["'`«»„“”‘’‚‹›]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
    .toLocaleLowerCase('ru');
  return s || null;
}
function compare(ours: string | null, adata: string | null): FieldStatus {
  const a = normalizeForComparison(ours), b = normalizeForComparison(adata);
  if (a === null && b === null) return 'empty_both';
  if (a === null) return 'empty_ours';
  if (b === null) return 'empty_adata';
  return a === b ? 'match' : 'differs';
}
const okedText = (codes: readonly string[]) => (codes.length ? [...new Set(codes.map((c) => c.trim()))].sort().join('; ') : null);

/**
 * Черновик из данных аналитика — ревизия Main с origin='migration' (initial-targets.ts), а не текущая рабочая:
 * после загрузки worker кладёт сведения Adata в новую ревизию source_refresh, и сверка остаётся повторяемой.
 */
export async function reconcilePrototypeSnapshot(
  pool: pg.Pool,
  reports: readonly PrototypeSnapshotReport[],
): Promise<{ summary: ReconciliationSummary; rows: ReconciliationRow[] }> {
  const bins = reports.map((r) => r.bin);
  const { rows: drafts } = await pool.query<{
    bin: string; hasProfile: boolean; name: string | null; director: string | null; legalAddress: string | null;
    legalForm: string | null; registered: string | null; okeds: string[] | null; hasDraft: boolean;
  }>(
    `select o.bin, p.id is not null as "hasProfile", m.id is not null as "hasDraft",
       m.legal_name as name, m.director_full_name as director, m.legal_address as "legalAddress",
       coalesce(m.legal_form_source_name, le.code) as "legalForm", m.state_registered_on::text as registered,
       (select array_agg(k.code order by k.position) from main_information_oked k where k.main_information_id=m.id) as okeds
     from unnest($1::text[]) b(bin)
     join organizations o on o.bin=b.bin and o.type='manufacturer'
     left join manufacturer_profile p on p.organization_id=o.id
     left join lateral (
       select r.id from profile_section s join section_revision r on r.profile_section_id=s.id and r.organization_id=s.organization_id
       where s.profile_id=p.id and s.kind='main_information' and r.origin='migration'
       order by r.revision_number desc limit 1) mr on true
     left join main_information m on m.section_revision_id=mr.id and m.organization_id=o.id
     left join dictionary_entry le on le.id=m.legal_form_id`,
    [bins],
  );
  const byBin = new Map(drafts.map((d) => [d.bin, d]));
  const summary: ReconciliationSummary = {
    bins: reports.length,
    scopes: {},
    fields: Object.fromEntries(RECONCILED_FIELDS.map((f) => [f, { match: 0, differs: 0, empty_ours: 0, empty_adata: 0, empty_both: 0 }])) as ReconciliationSummary['fields'],
    binsWithDifferences: 0,
  };
  const rows: ReconciliationRow[] = [];
  for (const report of reports) {
    const draft = byBin.get(report.bin);
    const scope: ReconciliationRow['scope'] = !draft?.hasProfile ? 'no_profile' : !draft.hasDraft ? 'no_draft' : 'draft';
    add(summary.scopes, scope);
    const adata: Record<ReconciledField, string | null> = adataValues(report.legal);
    const ours: Record<ReconciledField, string | null> = scope === 'draft'
      ? { name: draft!.name, director: draft!.director, legalAddress: draft!.legalAddress, oked: okedText(draft!.okeds ?? []), legalForm: draft!.legalForm, registered: draft!.registered }
      : { name: null, director: null, legalAddress: null, oked: null, legalForm: null, registered: null };
    const fields = Object.fromEntries(RECONCILED_FIELDS.map((f) => {
      const status = f === 'oked' ? compareCodes(draft && scope === 'draft' ? draft.okeds ?? [] : [], report.legal.okeds) : compare(ours[f], adata[f]);
      if (scope === 'draft') summary.fields[f][status]++;
      return [f, { status, ours: ours[f], adata: adata[f] }];
    })) as ReconciliationRow['fields'];
    const row = { bin: report.bin, scope, snapshotStatus: report.status, fields };
    if (scope !== 'draft' || RECONCILED_FIELDS.some((f) => fields[f].status !== 'match' && fields[f].status !== 'empty_both')) {
      rows.push(row);
      summary.binsWithDifferences++;
    }
  }
  return { summary, rows };
}
function adataValues(legal: PrototypeLegalFacts): Record<ReconciledField, string | null> {
  return {
    name: legal.name, director: legal.director, legalAddress: legal.legalAddress, oked: okedText(legal.okeds),
    legalForm: legal.legalForm, registered: legal.registered?.slice(0, 10) ?? null,
  };
}
/** ОКЭД — множество кодов: порядок не важен. */
function compareCodes(ours: readonly string[], adata: readonly string[]): FieldStatus {
  const a = okedText(ours), b = okedText(adata);
  if (a === null && b === null) return 'empty_both';
  if (a === null) return 'empty_ours';
  if (b === null) return 'empty_adata';
  return a === b ? 'match' : 'differs';
}

/** CSV для аналитика: UTF-8 с BOM, все поля в кавычках, защита от формул в Excel. */
export function reconciliationCsv(rows: readonly ReconciliationRow[]): string {
  const cell = (v: string | null) => {
    const s = v ?? '';
    const safe = /^[=+\-@\t\r]/u.test(s) ? `'${s}` : s;
    return `"${safe.replaceAll('"', '""')}"`;
  };
  const header = ['bin', 'scope', 'snapshot_status', ...RECONCILED_FIELDS.flatMap((f) => [`${f}_status`, `${f}_ours`, `${f}_adata`])];
  const lines = rows.map((r) => [r.bin, r.scope, r.snapshotStatus, ...RECONCILED_FIELDS.flatMap((f) => [r.fields[f].status, r.fields[f].ours, r.fields[f].adata])].map(cell).join(','));
  return '﻿' + [header.map(cell).join(','), ...lines].join('\r\n') + '\r\n';
}

export const snapshotSha256 = (input: Buffer) => createHash('sha256').update(input).digest('hex');
