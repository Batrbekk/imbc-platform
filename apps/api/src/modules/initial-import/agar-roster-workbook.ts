/**
 * Участники программы AGAR/CDP из книги аналитика (IMBC-23/24, OP-01, MIG-09/10; комментарий Специалиста IMBC от
 * 03.12.2026, решение владельца 04.12.2026). Команда `import-enrich agar-roster plan|apply`.
 *
 * Откуда. Столбец AF «Status CDP / AGAR» строк книги производителей: по умолчанию — строки последнего пакета
 * производителей на стенде (import_row.raw), либо файл той же книги (`--book`, readInitialWorkbook). БИН — столбец D
 * (import_row.bin). Столбец AE «Year Added to IMBC Database» — год добавления в базу, а не год программы; год состава —
 * `--year`, по умолчанию текущий год Asia/Almaty, тот же, что показывает блок AGAR на «Обзоре».
 *
 * Куда. Годовой состав agar_program_participant — то же, что загружает утилита владельца agar-roster-import (OPR-04):
 * статусы AGAR_PROGRAM_STATUSES, ключ «год + профиль», запись только владельцем таблицы (0063). Отличия от CSV-утилиты:
 * компания сопоставляется по БИН с любым профилем (опубликован он или нет — каталог и обзор и так считают только видимых,
 * OPR-01), и в журнал пишется одно событие на запуск с числами, как у остальных подкоманд import-enrich.
 *
 * Сопоставление статусов — правила `{ match, status }` (DEFAULT_AGAR_STATUS_RULES или файл `--map`): первая подстрока,
 * найденная в нормализованном тексте ячейки, задаёт статус платформы. Без совпадения строка не пишется (unmappedStatus).
 *
 * Повтор и обновление. Своя запись помечается в source_reference: метка команды, записанный статус и отпечаток
 * источника. Повтор с тем же источником ничего не меняет. Новый источник или новое сопоставление обновляют статус своих
 * записей. Не трогаются: запись другого источника (утверждённый CSV владельца) и запись, статус которой после команды
 * изменил человек (решение SME по оценке AGAR, 0089). Компании, которых нет в новом источнике, только считаются
 * (missingFromSource); с `--prune` их свои записи удаляются.
 *
 * Писем, уведомлений, заданий и новостей нет: у agar_program_participant нет триггеров, кроме защиты владельца; событие
 * журнала — outcome 'ok', оно не попадает в ленту уведомлений. Вывод — только числа: ни БИН, ни названий, ни текста ячеек.
 */
import { createHash, randomUUID } from 'node:crypto';
import { AGAR_PROGRAM_STATUSES } from '@imbc/contracts';
import type pg from 'pg';
import { z } from 'zod';
import { readInitialWorkbook } from './workbook.js';

export type AgarProgramStatus = (typeof AGAR_PROGRAM_STATUSES)[number];
export const AGAR_ROSTER_ACTION = 'migration.agar_roster_imported';
export const AGAR_ROSTER_NOTE = 'участники AGAR/CDP из столбца AF книги аналитика';
/** Метка своей записи в source_reference; дальше — записанный статус и отпечаток источника. */
export const AGAR_ROSTER_MARKER = 'imbc:import-enrich:agar-roster:v1';
const STATUS_COLUMN = 'AF';

export type AgarStatusRule = { match: string; status: AgarProgramStatus };
/**
 * Сопоставление по умолчанию (задание от 03.12.2026, решение владельца 04.12.2026):
 * - «Completed – Recommended» — рекомендации выданы → recommendations_issued;
 * - «Completed – Implementation in Progress» — рекомендации внедряются → in_implementation;
 * - «Shortlisted – Pre-CDP Stage» — отобрана, оценка не завершена → under_assessment;
 * - «Engagements started. … disengaged …» и «Engagements started. No SME currently …» — работа остановлена → ceased.
 * Порядок важен: первая найденная подстрока побеждает.
 */
export const DEFAULT_AGAR_STATUS_RULES: readonly AgarStatusRule[] = Object.freeze([
  { match: 'completed - recommended', status: 'recommendations_issued' },
  { match: 'implementation in progress', status: 'in_implementation' },
  { match: 'shortlisted', status: 'under_assessment' },
  { match: 'pre-cdp', status: 'under_assessment' },
  { match: 'disengaged', status: 'ceased' },
  { match: 'engagements started', status: 'ceased' },
]);

/** Регистр, все виды тире и переносы строк книги не различаются. */
export function normalizeBookStatus(value: string): string {
  return value
    .toLowerCase()
    .replace(/[‐-―−]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

export const agarStatusRulesSchema = z
  .array(
    z.strictObject({
      match: z.string().transform(normalizeBookStatus).pipe(z.string().min(1).max(200)),
      status: z.enum(AGAR_PROGRAM_STATUSES),
    }),
  )
  .min(1)
  .max(100);
export const parseAgarStatusRules = (json: unknown): AgarStatusRule[] => agarStatusRulesSchema.parse(json);

export function mapBookStatus(value: string, rules: readonly AgarStatusRule[]): AgarStatusRule | null {
  const text = normalizeBookStatus(value);
  return rules.find((rule) => text.includes(rule.match)) ?? null;
}

export type SourceRow = { bin: string | null; status: string | null };
export type RosterEntry = { bin: string; status: AgarProgramStatus };
type StatusCounts = Record<AgarProgramStatus, number>;
const zeroStatuses = (): StatusCounts =>
  Object.fromEntries(AGAR_PROGRAM_STATUSES.map((s) => [s, 0])) as StatusCounts;

export interface BookSummary {
  /** Строки с непустым столбцом AF. */
  rowsWithStatus: number;
  /** Уникальные БИН этих строк. */
  bins: number;
  invalidBin: number;
  /** БИН, у которых ни одно правило не узнало статус. */
  unmappedStatus: number;
  /** БИН, у строк которого статусы платформы разные. */
  conflictingStatuses: number;
  /** БИН к записи, по статусам платформы. */
  byStatus: StatusCounts;
  /** БИН к записи, по правилу сопоставления (ключ — подстрока правила). */
  byRule: Record<string, number>;
}

/** Строки книги → по одной записи на БИН. Только чистая функция. */
export function rosterFromRows(rows: readonly SourceRow[], rules: readonly AgarStatusRule[]) {
  const byBin = new Map<string, { statuses: Set<AgarProgramStatus>; rules: Set<string>; unmapped: boolean }>();
  const summary: BookSummary = {
    rowsWithStatus: 0,
    bins: 0,
    invalidBin: 0,
    unmappedStatus: 0,
    conflictingStatuses: 0,
    byStatus: zeroStatuses(),
    byRule: {},
  };
  for (const row of rows) {
    const value = row.status?.trim();
    if (!value) continue;
    summary.rowsWithStatus++;
    const bin = row.bin?.trim() ?? '';
    if (!/^\d{12}$/.test(bin)) {
      summary.invalidBin++;
      continue;
    }
    const entry = byBin.get(bin) ?? { statuses: new Set(), rules: new Set(), unmapped: false };
    byBin.set(bin, entry);
    const rule = mapBookStatus(value, rules);
    if (!rule) entry.unmapped = true;
    else {
      entry.statuses.add(rule.status);
      entry.rules.add(rule.match);
    }
  }
  const entries: RosterEntry[] = [];
  summary.bins = byBin.size;
  for (const [bin, entry] of [...byBin].sort(([a], [b]) => a.localeCompare(b))) {
    if (entry.unmapped) summary.unmappedStatus++;
    else if (entry.statuses.size !== 1) summary.conflictingStatuses++;
    else {
      const status = [...entry.statuses][0]!;
      entries.push({ bin, status });
      summary.byStatus[status]++;
      const rule = [...entry.rules][0]!;
      summary.byRule[rule] = (summary.byRule[rule] ?? 0) + 1;
    }
  }
  return { entries, summary };
}

export const rosterMarker = (status: AgarProgramStatus, sourceSha256: string) =>
  `${AGAR_ROSTER_MARKER} status=${status} source=${sourceSha256.slice(0, 16)}`;
/** Статус, записанный командой, или null для записи другого источника. */
export function markerStatus(reference: string | null): AgarProgramStatus | null {
  const match = reference?.match(/^imbc:import-enrich:agar-roster:v1 status=([a-z_]+) source=[0-9a-f]{16}$/);
  const status = match?.[1];
  return status && (AGAR_PROGRAM_STATUSES as readonly string[]).includes(status) ? (status as AgarProgramStatus) : null;
}

export type ExistingRow = {
  profileId: string;
  status: AgarProgramStatus;
  sourceReference: string | null;
  /** По записи AGAR компании за этот год есть решение SME (sme_agar_decision, 0089). */
  smeDecided: boolean;
  visible: boolean;
};
export type MatchedEntry = RosterEntry & {
  profileId: string | null;
  published: boolean;
  visible: boolean;
  existing: ExistingRow | null;
};
export const CHANGE_OUTCOMES = [
  'inserted',
  'updated',
  'unchanged',
  'keptOtherSource',
  'keptPersonChange',
  'notFound',
] as const;
export type ChangeOutcome = (typeof CHANGE_OUTCOMES)[number];
export type Decision =
  | { outcome: 'inserted' | 'updated'; profileId: string; status: AgarProgramStatus }
  | { outcome: Exclude<ChangeOutcome, 'inserted' | 'updated'> };

/** Своя запись, статус которой после команды никто не менял. */
const untouched = (row: ExistingRow) => !row.smeDecided && markerStatus(row.sourceReference) === row.status;

/** Решение по одной компании источника. Только чистая функция. */
export function decide(entry: MatchedEntry): Decision {
  if (!entry.profileId) return { outcome: 'notFound' };
  const row = entry.existing;
  if (!row) return { outcome: 'inserted', profileId: entry.profileId, status: entry.status };
  if (row.status === entry.status) return { outcome: 'unchanged' };
  if (markerStatus(row.sourceReference) === null) return { outcome: 'keptOtherSource' };
  if (!untouched(row)) return { outcome: 'keptPersonChange' };
  return { outcome: 'updated', profileId: entry.profileId, status: entry.status };
}

/** Своя запись года, компании которой нет в источнике: удаляется только с --prune и только нетронутая. */
export function decideMissing(row: ExistingRow, prune: boolean): 'removed' | 'kept' | 'other' {
  if (markerStatus(row.sourceReference) === null) return 'other';
  return prune && untouched(row) ? 'removed' : 'kept';
}

export type AgarRosterOptions = { year?: number; book?: Buffer; rules?: readonly AgarStatusRule[]; prune?: boolean };
export interface AgarRosterResult {
  mode: 'agar-roster-plan' | 'agar-roster-apply';
  runId?: string;
  year: number;
  source: 'import_row' | 'book';
  prune: boolean;
  book: BookSummary;
  database: {
    /** БИН источника, для которых есть профиль производителя. */
    found: number;
    notFound: number;
    /** Из найденных: профиль опубликован (verified). */
    published: number;
    /** Из найденных: компания видна операторам (каталог, без красного DD, OPR-01). */
    visibleToOperators: number;
    visibleByStatus: StatusCounts;
  };
  changes: Record<ChangeOutcome, number> & {
    /** Свои записи года, компаний которых нет в источнике. */
    missingFromSource: number;
    removed: number;
  };
  /** Состав года после запуска (у plan — каким станет): все записи и видимые операторам, как на «Обзоре». */
  rosterAfter: { total: number; byStatus: StatusCounts; visibleToOperators: number; visibleByStatus: StatusCounts };
}

class RosterCommandError extends Error {}
export const AGAR_ROSTER_ERRORS = ['database_owner_required', 'no_manufacturer_batch', 'concurrent_import_retry'] as const;

/** Год состава по умолчанию — текущий год Asia/Almaty (блок AGAR на «Обзоре» показывает последний год не позже него). */
async function defaultYear(client: pg.PoolClient) {
  return (
    await client.query<{ y: number }>(
      "select extract(year from current_timestamp at time zone 'Asia/Almaty')::int as y",
    )
  ).rows[0]!.y;
}

const sourceCell = `(select c->>'value' from jsonb_array_elements(r.raw->'cells') c where c->>'address'='${STATUS_COLUMN}'||r.excel_row_number::text limit 1)`;

async function sourceRows(client: pg.PoolClient, book: Buffer | undefined) {
  if (book) {
    const evidence = await readInitialWorkbook(book, 'manufacturer');
    const rows = evidence.rows.map((row) => {
      const cell = row.cells.find((c) => c.address === STATUS_COLUMN + row.row);
      return { bin: row.bin, status: cell?.value == null ? null : String(cell.value) };
    });
    return { kind: 'book' as const, sha256: evidence.sha256, rows };
  }
  const batch = (
    await client.query<{ id: string; sha: string }>(
      "select id,source_sha256 as sha from import_batch where source_kind='manufacturer' order by started_at desc,id desc limit 1",
    )
  ).rows[0];
  if (!batch) throw new RosterCommandError('no_manufacturer_batch');
  const rows = (
    await client.query<SourceRow>(
      `select r.bin,${sourceCell} as status from import_row r where r.batch_id=$1 order by r.excel_row_number`,
      [batch.id],
    )
  ).rows;
  return { kind: 'import_row' as const, sha256: batch.sha, rows };
}

async function ownerCheck(client: pg.PoolClient) {
  const owner = (
    await client.query<{ owner: boolean }>(`select pg_has_role(current_user,c.relowner,'USAGE') as owner
      from pg_class c where c.oid='public.agar_program_participant'::regclass`)
  ).rows[0]?.owner;
  if (!owner) throw new RosterCommandError('database_owner_required');
}

const existingSql = `
  select a.profile_id as "profileId",a.status,a.source_reference as "sourceReference",
    exists(select 1 from sme_agar_decision d join agar_cdp_record x on x.id=d.record_id
      where x.profile_id=a.profile_id and d.program_year=a.program_year) as "smeDecided",
    exists(select 1 from catalog_visible c where c.profile_id=a.profile_id and catalog_projection_current(a.profile_id)) as visible
  from agar_program_participant a where a.program_year=$1`;

async function planInTransaction(client: pg.PoolClient, options: AgarRosterOptions, mode: AgarRosterResult['mode']) {
  await ownerCheck(client);
  const year = options.year ?? (await defaultYear(client));
  const source = await sourceRows(client, options.book);
  const { entries, summary } = rosterFromRows(source.rows, options.rules ?? DEFAULT_AGAR_STATUS_RULES);
  const existing = new Map(
    (await client.query<ExistingRow>(existingSql, [year])).rows.map((row) => [row.profileId, row]),
  );
  const profiles = new Map(
    (
      await client.query<{ bin: string; profileId: string; published: boolean; visible: boolean }>(
        `select o.bin,p.id as "profileId",p.status='verified' as published,
           exists(select 1 from catalog_visible c where c.profile_id=p.id and catalog_projection_current(p.id)) as visible
         from organizations o join manufacturer_profile p on p.organization_id=o.id
         where o.type='manufacturer' and o.bin=any($1::text[])`,
        [entries.map((e) => e.bin)],
      )
    ).rows.map((row) => [row.bin, row]),
  );
  const prune = options.prune ?? false;
  const result: AgarRosterResult = {
    mode,
    year,
    source: source.kind,
    prune,
    book: summary,
    database: { found: 0, notFound: 0, published: 0, visibleToOperators: 0, visibleByStatus: zeroStatuses() },
    changes: {
      ...(Object.fromEntries(CHANGE_OUTCOMES.map((k) => [k, 0])) as Record<ChangeOutcome, number>),
      missingFromSource: 0,
      removed: 0,
    },
    rosterAfter: { total: 0, byStatus: zeroStatuses(), visibleToOperators: 0, visibleByStatus: zeroStatuses() },
  };
  const writes: Extract<Decision, { profileId: string }>[] = [];
  const after = new Map<string, { status: AgarProgramStatus; visible: boolean }>(
    [...existing].map(([id, row]) => [id, { status: row.status, visible: row.visible }]),
  );
  const seen = new Set<string>();
  for (const entry of entries) {
    const profile = profiles.get(entry.bin);
    const decision = decide({
      ...entry,
      profileId: profile?.profileId ?? null,
      published: profile?.published ?? false,
      visible: profile?.visible ?? false,
      existing: profile ? (existing.get(profile.profileId) ?? null) : null,
    });
    result.changes[decision.outcome]++;
    if (!profile) {
      result.database.notFound++;
      continue;
    }
    seen.add(profile.profileId);
    result.database.found++;
    if (profile.published) result.database.published++;
    if (profile.visible) {
      result.database.visibleToOperators++;
      result.database.visibleByStatus[entry.status]++;
    }
    if (decision.outcome === 'inserted' || decision.outcome === 'updated') {
      writes.push(decision);
      after.set(profile.profileId, { status: decision.status, visible: profile.visible });
    }
  }
  const removals: string[] = [];
  for (const [profileId, row] of existing) {
    if (seen.has(profileId)) continue;
    const outcome = decideMissing(row, prune);
    if (outcome === 'other') continue;
    result.changes.missingFromSource++;
    if (outcome === 'removed') {
      removals.push(profileId);
      after.delete(profileId);
    }
  }
  result.changes.removed = removals.length;
  for (const { status, visible } of after.values()) {
    result.rosterAfter.total++;
    result.rosterAfter.byStatus[status]++;
    if (visible) {
      result.rosterAfter.visibleToOperators++;
      result.rosterAfter.visibleByStatus[status]++;
    }
  }
  return { result, writes, removals, sourceSha256: source.sha256 };
}

const settings = async (client: pg.PoolClient) => {
  await client.query('set local search_path = pg_catalog, public, pg_temp');
  await client.query("set local lock_timeout='5s'");
  await client.query("set local statement_timeout='60s'");
};

/** Только чтение: транзакция read only, ничего не пишется. Нужен владелец таблицы — метку источника читает только он. */
export async function planAgarRoster(pool: pg.Pool, options: AgarRosterOptions = {}): Promise<AgarRosterResult> {
  const client = await pool.connect();
  try {
    await client.query('begin isolation level repeatable read read only');
    try {
      await settings(client);
      return (await planInTransaction(client, options, 'agar-roster-plan')).result;
    } finally {
      await client.query('rollback');
    }
  } finally {
    client.release();
  }
}

/** Одна транзакция: план под блокировкой состава, запись, одно событие журнала. Любая ошибка — ничего не записано. */
export async function applyAgarRoster(pool: pg.Pool, options: AgarRosterOptions = {}): Promise<AgarRosterResult> {
  const client = await pool.connect();
  try {
    await client.query('begin isolation level serializable read write');
    try {
      await settings(client);
      await ownerCheck(client);
      await client.query('lock table public.agar_program_participant in share row exclusive mode nowait');
      const { result, writes, removals, sourceSha256 } = await planInTransaction(client, options, 'agar-roster-apply');
      const runId = randomUUID();
      result.runId = runId;
      const rows = writes.map((w) => ({
        profile_id: w.profileId,
        status: w.status,
        source_reference: rosterMarker(w.status, sourceSha256),
      }));
      if (rows.length) {
        const written = await client.query(
          `insert into agar_program_participant as target (program_year,profile_id,status,source_reference)
           select $1::smallint,i.profile_id,i.status,i.source_reference
           from jsonb_to_recordset($2::jsonb) i(profile_id uuid,status text,source_reference text)
           on conflict (program_year,profile_id) do update
             set status=excluded.status,source_reference=excluded.source_reference,updated_at=now()`,
          [result.year, JSON.stringify(rows)],
        );
        if (written.rowCount !== rows.length) throw new RosterCommandError('concurrent_import_retry');
      }
      if (removals.length) {
        const removed = await client.query(
          'delete from agar_program_participant where program_year=$1 and profile_id=any($2::uuid[])',
          [result.year, removals],
        );
        if (removed.rowCount !== removals.length) throw new RosterCommandError('concurrent_import_retry');
      }
      const { mode: _mode, runId: _run, ...numbers } = result;
      await client.query(
        `insert into audit_entries(action,object_type,object_id,outcome,diff) values($1,'initial_migration',$2,'ok',$3::jsonb)`,
        [
          AGAR_ROSTER_ACTION,
          runId,
          JSON.stringify({
            note: AGAR_ROSTER_NOTE,
            ...numbers,
            sourceSha256,
            rulesSha256: createHash('sha256')
              .update(JSON.stringify(options.rules ?? DEFAULT_AGAR_STATUS_RULES))
              .digest('hex'),
          }),
        ],
      );
      await client.query('commit');
      return result;
    } catch (error) {
      await client.query('rollback');
      const code = (error as { code?: unknown } | null)?.code;
      if (typeof code === 'string' && ['55P03', '40001', '40P01'].includes(code))
        throw new RosterCommandError('concurrent_import_retry');
      throw error;
    }
  } finally {
    client.release();
  }
}

/** Код ошибки команды без данных профиля и подключения, или null. */
export const agarRosterErrorCode = (error: unknown) =>
  error instanceof RosterCommandError && (AGAR_ROSTER_ERRORS as readonly string[]).includes(error.message)
    ? error.message
    : null;
