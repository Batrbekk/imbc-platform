/**
 * Историческая «Оценка IMBC» из книги аналитика (просьба IMBC 03.12.2026, B12; решение команды 05.12.2026: аналитик
 * подтвердил, что значения соответствуют проведённым визитам; MIG-09). Команда `import-enrich assessment plan|apply`.
 *
 * Откуда. Строки книги производителей: по умолчанию — строки последнего пакета производителей на стенде
 * (import_row.raw), либо файл той же книги (`--book`, readInitialWorkbook). БИН — столбец D (import_row.bin). Оценка —
 * столбец AA «Overall ranking» (доля 0–1, на платформе — проценты с одной десятой), визит — X «Site visit conducted» и
 * Y «Site visit dates».
 *
 * Параметры (ответы IMBC меняют только их; `--column`, `--scale`, `--pick`, правило границ — в контрактах):
 * - `column` — какой столбец считать оценкой (вопрос 1: «Overall ranking — та самая оценка?»);
 * - `scale` — `fraction`: в ячейке доля 0–1 (×100); `percent`: уже проценты 0–100;
 * - `pick` — как брать оценку у завода с несколькими значениями (вопрос 3): `latest_visit` (по умолчанию) — значение строки
 *   с самой поздней датой визита (Y), при равной дате или без дат — наибольшее; `max`; `min`.
 * Нечисловая ячейка и значение вне шкалы пропускаются и считаются (nonNumeric, outOfRange).
 *
 * Куда (честнее — к визиту). Оценка привязывается к записи обследования той же строки книги, если она есть на стенде:
 * сначала по связи импорта (import_source_link → import_target `site_survey_record`), иначе по дате визита из Y среди
 * обследований этой компании. Если такой записи нет, создаётся отдельная историческая оценка с датой визита из Y, если
 * она разбирается, иначе с датой импорта книги (начало пакета, Asia/Almaty; для `--book` — день запуска).
 *
 * Повтор и обновление. Своя запись помечается в source_reference: метка команды, записанное значение и отпечаток
 * источника. Повтор ничего не меняет. Новое значение или привязка обновляют только свою нетронутую запись. Не трогаются:
 * оценка SME того же визита (keptOtherSource) и своя запись, значение которой после загрузки изменил человек
 * (keptPersonChange). Писем, уведомлений, заданий и новостей нет; событие журнала одно, outcome 'ok'. Вывод — только
 * числа: ни БИН, ни названий, ни значений.
 */
import { createHash, randomUUID } from 'node:crypto';
import { IMBC_ASSESSMENT_BAND_KEYS, imbcAssessmentBand, type ImbcAssessmentBand } from '@imbc/contracts';
import type pg from 'pg';
import { readInitialWorkbook } from './workbook.js';

export const ASSESSMENT_ACTION = 'migration.imbc_assessment_imported';
export const ASSESSMENT_NOTE = 'историческая «Оценка IMBC» из книги аналитика (Overall ranking)';
export const ASSESSMENT_MARKER = 'imbc:import-enrich:assessment:v1';

export const ASSESSMENT_PICKS = ['latest_visit', 'max', 'min'] as const;
export type AssessmentPick = (typeof ASSESSMENT_PICKS)[number];
export const ASSESSMENT_SCALES = ['fraction', 'percent'] as const;
export type AssessmentScale = (typeof ASSESSMENT_SCALES)[number];
export type AssessmentRules = {
  column: string;
  visitColumn: string;
  datesColumn: string;
  scale: AssessmentScale;
  pick: AssessmentPick;
};
/** Решение команды 05.12.2026, до ответа IMBC: AA — оценка в долях, у нескольких значений — по последнему визиту. */
export const DEFAULT_ASSESSMENT_RULES: Readonly<AssessmentRules> = Object.freeze({
  column: 'AA',
  visitColumn: 'X',
  datesColumn: 'Y',
  scale: 'fraction',
  pick: 'latest_visit',
});

export type CellValue = { type: string; value: string | null } | null;
export type AssessmentSourceRow = {
  bin: string | null;
  /** import_row.id; у файла книги — null. */
  rowId: string | null;
  assessment: CellValue;
  visit: CellValue;
  dates: CellValue;
};
type Parsed = { kind: 'blank' } | { kind: 'nonNumeric' } | { kind: 'outOfRange' } | { kind: 'ok'; percent: number };

/** Ячейка оценки → проценты с одной десятой. Пустая и из пробелов — не значение. */
export function parseAssessmentCell(cell: CellValue, scale: AssessmentScale): Parsed {
  const text = cell?.value?.trim() ?? '';
  if (!text) return { kind: 'blank' };
  if (!/^[+]?(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?$/i.test(text)) return { kind: 'nonNumeric' };
  const number = Number(text);
  if (!Number.isFinite(number)) return { kind: 'nonNumeric' };
  const limit = scale === 'fraction' ? 1 : 100;
  if (number < 0 || number > limit) return { kind: 'outOfRange' };
  const percent = Math.round((scale === 'fraction' ? number * 100 : number) * 10) / 10;
  return { kind: 'ok', percent };
}

const realDay = (y: number, m: number, d: number) => {
  const date = new Date(Date.UTC(y, m - 1, d));
  return y >= 1990 && y <= 2100 && date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
    ? date.toISOString().slice(0, 10)
    : null;
};
/**
 * Даты визитов столбца Y: `dd.mm.yyyy`, диапазон `dd.mm.yyyy - dd.mm.yyyy`, несколько визитов через `;`, `/` или
 * перевод строки, а также `yyyy-mm-dd[ hh:mm:ss]`. Числовая ячейка — не дата. Несуществующая дата отбрасывается.
 */
export function parseVisitDates(cell: CellValue): string[] {
  if (!cell?.value || cell.type === 'n') return [];
  const found = new Set<string>();
  for (const m of cell.value.matchAll(/(?<!\d)(\d{1,2})\.(\d{1,2})\.(\d{4})(?!\d)/g)) {
    const day = realDay(Number(m[3]), Number(m[2]), Number(m[1]));
    if (day) found.add(day);
  }
  for (const m of cell.value.matchAll(/(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g)) {
    const day = realDay(Number(m[1]), Number(m[2]), Number(m[3]));
    if (day) found.add(day);
  }
  return [...found].sort();
}
const isYes = (cell: CellValue) => cell?.value?.trim().toLowerCase() === 'yes';

export type AssessmentEntry = {
  bin: string;
  percent: number;
  /** Самая поздняя дата визита выбранной строки, или null. */
  visitOn: string | null;
  /** Все даты визитов выбранных строк (для привязки к обследованию). */
  visitDates: string[];
  /** import_row.id строк с выбранным значением. */
  rowIds: string[];
};
type BandCounts = Record<ImbcAssessmentBand, number>;
const zeroBands = (): BandCounts => Object.fromEntries(IMBC_ASSESSMENT_BAND_KEYS.map((k) => [k, 0])) as BandCounts;
export interface AssessmentBookSummary {
  /** Строки с непустой ячейкой оценки. */
  rowsWithValue: number;
  nonNumeric: number;
  outOfRange: number;
  invalidBin: number;
  /** БИН хотя бы с одним числовым значением в шкале. */
  bins: number;
  /** Из них: у БИН несколько разных значений. */
  multipleValues: number;
  /** Из них: правило `latest_visit` решило по дате (иначе — максимум). */
  pickedByDate: number;
  /** Из них: в одной из строк БИН визит «Yes». */
  withVisitYes: number;
  /** Из них: выбранное значение без разборной даты визита. */
  withoutVisitDate: number;
  /** По диапазонам выбранного значения (правило границ из контрактов). */
  byBand: BandCounts;
  /** По диапазонам наибольшего значения — для сверки с подсчётом по книге. */
  byBandMax: BandCounts;
}

/** Строки книги → по одной оценке на БИН. Только чистая функция. */
export function assessmentsFromRows(rows: readonly AssessmentSourceRow[], rules: AssessmentRules = DEFAULT_ASSESSMENT_RULES) {
  const summary: AssessmentBookSummary = {
    rowsWithValue: 0,
    nonNumeric: 0,
    outOfRange: 0,
    invalidBin: 0,
    bins: 0,
    multipleValues: 0,
    pickedByDate: 0,
    withVisitYes: 0,
    withoutVisitDate: 0,
    byBand: zeroBands(),
    byBandMax: zeroBands(),
  };
  type Candidate = { percent: number; dates: string[]; rowId: string | null };
  const byBin = new Map<string, { candidates: Candidate[]; yes: boolean }>();
  for (const row of rows) {
    const parsed = parseAssessmentCell(row.assessment, rules.scale);
    if (parsed.kind === 'blank') continue;
    summary.rowsWithValue++;
    if (parsed.kind === 'nonNumeric') {
      summary.nonNumeric++;
      continue;
    }
    if (parsed.kind === 'outOfRange') {
      summary.outOfRange++;
      continue;
    }
    const bin = row.bin?.trim() ?? '';
    if (!/^\d{12}$/.test(bin)) {
      summary.invalidBin++;
      continue;
    }
    const entry = byBin.get(bin) ?? { candidates: [], yes: false };
    byBin.set(bin, entry);
    entry.yes ||= isYes(row.visit);
    entry.candidates.push({ percent: parsed.percent, dates: parseVisitDates(row.dates), rowId: row.rowId });
  }
  const entries: AssessmentEntry[] = [];
  summary.bins = byBin.size;
  for (const [bin, { candidates, yes }] of [...byBin].sort(([a], [b]) => a.localeCompare(b))) {
    const values = new Set(candidates.map((c) => c.percent));
    if (values.size > 1) summary.multipleValues++;
    if (yes) summary.withVisitYes++;
    const latest = (c: Candidate) => c.dates.at(-1) ?? null;
    const top = Math.max(...candidates.map((c) => c.percent));
    let chosen: Candidate[];
    if (rules.pick === 'latest_visit') {
      const dated = candidates.filter((c) => latest(c) !== null);
      if (dated.length) {
        const last = dated.map((c) => latest(c)!).sort().at(-1)!;
        const sameDay = dated.filter((c) => latest(c) === last);
        const best = Math.max(...sameDay.map((c) => c.percent));
        chosen = sameDay.filter((c) => c.percent === best);
        if (values.size > 1) summary.pickedByDate++;
      } else chosen = candidates.filter((c) => c.percent === top);
    } else {
      const edge = rules.pick === 'max' ? top : Math.min(...candidates.map((c) => c.percent));
      chosen = candidates.filter((c) => c.percent === edge);
    }
    const percent = chosen[0]!.percent;
    const visitDates = [...new Set(chosen.flatMap((c) => c.dates))].sort();
    const visitOn = visitDates.at(-1) ?? null;
    if (!visitOn) summary.withoutVisitDate++;
    summary.byBand[imbcAssessmentBand(percent)]++;
    summary.byBandMax[imbcAssessmentBand(top)]++;
    entries.push({ bin, percent, visitOn, visitDates, rowIds: chosen.flatMap((c) => (c.rowId ? [c.rowId] : [])) });
  }
  return { entries, summary };
}

/** Метка своей записи: версия, записанное значение и отпечаток источника. */
export const assessmentMarker = (percent: number, sourceSha256: string) =>
  `${ASSESSMENT_MARKER} percent=${percent.toFixed(1)} source=${sourceSha256.slice(0, 16)}`;
/** Значение, записанное командой, или null для чужой записи. */
export function markerPercent(reference: string | null): number | null {
  const match = reference?.match(/^imbc:import-enrich:assessment:v1 percent=(\d{1,3}\.\d) source=[0-9a-f]{16}$/);
  return match ? Number(match[1]) : null;
}

export type ExistingAssessment = {
  id: string;
  source: 'expert' | 'analyst_workbook';
  percent: number;
  surveyRecordId: string | null;
  visitOn: string | null;
  sourceReference: string | null;
};
/** Куда класть оценку компании: запись обследования (attach) или отдельная историческая (standalone). */
export type AssessmentTarget = { surveyRecordId: string; visitOn: null } | { surveyRecordId: null; visitOn: string };
export const ASSESSMENT_OUTCOMES = [
  'inserted',
  'updated',
  'unchanged',
  'keptOtherSource',
  'keptPersonChange',
  'notFound',
] as const;
export type AssessmentOutcome = (typeof ASSESSMENT_OUTCOMES)[number];
export type AssessmentDecision =
  | { outcome: 'inserted'; target: AssessmentTarget; percent: number }
  | { outcome: 'updated'; id: string; target: AssessmentTarget; percent: number }
  | { outcome: Exclude<AssessmentOutcome, 'inserted' | 'updated'> };

/**
 * Решение по одной компании. `own` — своя запись команды у профиля (не больше одной), `occupied` — оценка, уже стоящая
 * на выбранной записи обследования (SME или своя). Только чистая функция.
 */
export function decideAssessment(input: {
  found: boolean;
  percent: number;
  target: AssessmentTarget;
  own: ExistingAssessment | null;
  occupied: ExistingAssessment | null;
}): AssessmentDecision {
  if (!input.found) return { outcome: 'notFound' };
  const { own, occupied, target, percent } = input;
  if (occupied && occupied.source !== 'analyst_workbook') return { outcome: 'keptOtherSource' };
  if (!own) return { outcome: 'inserted', target, percent };
  if (markerPercent(own.sourceReference) !== own.percent) return { outcome: 'keptPersonChange' };
  const same =
    own.percent === percent && own.surveyRecordId === target.surveyRecordId && (own.visitOn ?? null) === (target.visitOn ?? null);
  return same ? { outcome: 'unchanged' } : { outcome: 'updated', id: own.id, target, percent };
}

export type AssessmentOptions = { book?: Buffer; rules?: AssessmentRules };
export interface AssessmentResult {
  mode: 'assessment-plan' | 'assessment-apply';
  runId?: string;
  source: 'import_row' | 'book';
  rules: AssessmentRules;
  book: AssessmentBookSummary;
  database: {
    found: number;
    notFound: number;
    published: number;
    visibleToOperators: number;
    /** Куда легла бы оценка: к записи обследования по связи импорта, по дате визита, отдельно (с датой Y или импорта). */
    attachedByImportLink: number;
    attachedByVisitDate: number;
    standaloneWithVisitDate: number;
    standaloneWithImportDate: number;
  };
  changes: Record<AssessmentOutcome, number>;
  /** Видимые операторам компании с оценкой после запуска (у plan — какими станут), по диапазонам текущей оценки. */
  visibleAfter: { assessed: number; byBand: BandCounts };
}

class AssessmentCommandError extends Error {}
export const ASSESSMENT_ERRORS = ['database_owner_required', 'no_manufacturer_batch', 'concurrent_import_retry'] as const;
const cell = (address: string) =>
  `(select jsonb_build_object('type',c->>'type','value',c->>'value') from jsonb_array_elements(r.raw->'cells') c where c->>'address'=${address}||r.excel_row_number::text limit 1)`;
const column = (value: string) => {
  if (!/^[A-Z]{1,3}$/.test(value)) throw new AssessmentCommandError('invalid_column');
  return `'${value}'`;
};

async function sourceRows(client: pg.PoolClient, book: Buffer | undefined, rules: AssessmentRules) {
  if (book) {
    const evidence = await readInitialWorkbook(book, 'manufacturer');
    const pick = (row: (typeof evidence.rows)[number], col: string): CellValue => {
      const found = row.cells.find((c) => c.address === col + row.row);
      return found ? { type: found.type, value: found.value } : null;
    };
    const today = (
      await client.query<{ d: string }>("select (current_timestamp at time zone 'Asia/Almaty')::date::text as d")
    ).rows[0]!.d;
    return {
      kind: 'book' as const,
      sha256: evidence.sha256,
      importedOn: today,
      rows: evidence.rows.map((row) => ({
        bin: row.bin,
        rowId: null,
        assessment: pick(row, rules.column),
        visit: pick(row, rules.visitColumn),
        dates: pick(row, rules.datesColumn),
      })),
    };
  }
  const batch = (
    await client.query<{ id: string; sha: string; day: string }>(
      `select id,source_sha256 as sha,(started_at at time zone 'Asia/Almaty')::date::text as day from import_batch
       where source_kind='manufacturer' order by started_at desc,id desc limit 1`,
    )
  ).rows[0];
  if (!batch) throw new AssessmentCommandError('no_manufacturer_batch');
  const rows = (
    await client.query<AssessmentSourceRow>(
      `select r.bin,r.id as "rowId",${cell(column(rules.column))} as assessment,${cell(column(rules.visitColumn))} as visit,
         ${cell(column(rules.datesColumn))} as dates
       from import_row r where r.batch_id=$1 order by r.excel_row_number`,
      [batch.id],
    )
  ).rows;
  return { kind: 'import_row' as const, sha256: batch.sha, importedOn: batch.day, rows };
}

async function ownerCheck(client: pg.PoolClient) {
  const owner = (
    await client.query<{ owner: boolean }>(`select pg_has_role(current_user,c.relowner,'USAGE') as owner
      from pg_class c where c.oid='public.imbc_assessment'::regclass`)
  ).rows[0]?.owner;
  if (!owner) throw new AssessmentCommandError('database_owner_required');
}

const existingColumns = `a.id,a.source,a.percent::float8 as percent,a.survey_record_id as "surveyRecordId",a.visit_on::text as "visitOn",
  a.source_reference as "sourceReference"`;

type Write = Extract<AssessmentDecision, { outcome: 'inserted' | 'updated' }> & { profileId: string; organizationId: string };

async function planInTransaction(client: pg.PoolClient, options: AssessmentOptions, mode: AssessmentResult['mode']) {
  await ownerCheck(client);
  const rules = options.rules ?? DEFAULT_ASSESSMENT_RULES;
  const source = await sourceRows(client, options.book, rules);
  const { entries, summary } = assessmentsFromRows(source.rows, rules);
  const profiles = new Map(
    (
      await client.query<{ bin: string; profileId: string; organizationId: string; published: boolean; visible: boolean }>(
        `select o.bin,p.id as "profileId",p.organization_id as "organizationId",p.status='verified' as published,
           exists(select 1 from catalog_visible c where c.profile_id=p.id and catalog_projection_current_cached(p.id)) as visible
         from organizations o join manufacturer_profile p on p.organization_id=o.id
         where o.type='manufacturer' and o.bin=any($1::text[])`,
        [entries.map((e) => e.bin)],
      )
    ).rows.map((row) => [row.bin, row]),
  );
  const ids = [...profiles.values()].map((p) => p.profileId);
  // Обследования компаний: связь со строкой импорта и даты визита.
  const surveys = (
    await client.query<{ id: string; profileId: string; started: string; ended: string | null; rowIds: string[] }>(
      `select r.id,r.profile_id as "profileId",r.visit_started_on::text as started,r.visit_ended_on::text as ended,
         coalesce((select array_agg(l.row_id) from import_target t join import_source_link l on l.target_id=t.id
           where t.target_kind='site_survey_record' and t.target_id=r.id),'{}') as "rowIds"
       from site_survey_record r where r.profile_id=any($1::uuid[])`,
      [ids],
    )
  ).rows;
  const existing = (
    await client.query<ExistingAssessment & { profileId: string }>(
      `select ${existingColumns},a.profile_id as "profileId" from imbc_assessment a where a.profile_id=any($1::uuid[])`,
      [ids],
    )
  ).rows;
  const result: AssessmentResult = {
    mode,
    source: source.kind,
    rules,
    book: summary,
    database: {
      found: 0,
      notFound: 0,
      published: 0,
      visibleToOperators: 0,
      attachedByImportLink: 0,
      attachedByVisitDate: 0,
      standaloneWithVisitDate: 0,
      standaloneWithImportDate: 0,
    },
    changes: Object.fromEntries(ASSESSMENT_OUTCOMES.map((k) => [k, 0])) as Record<AssessmentOutcome, number>,
    visibleAfter: { assessed: 0, byBand: zeroBands() },
  };
  const writes: Write[] = [];
  const latestOf = (rows: typeof surveys) =>
    [...rows].sort((a, b) => (a.ended ?? a.started).localeCompare(b.ended ?? b.started) || a.id.localeCompare(b.id)).at(-1);
  for (const entry of entries) {
    const profile = profiles.get(entry.bin);
    if (!profile) {
      result.changes.notFound++;
      result.database.notFound++;
      continue;
    }
    result.database.found++;
    if (profile.published) result.database.published++;
    if (profile.visible) result.database.visibleToOperators++;
    const own = surveys.filter((s) => s.profileId === profile.profileId);
    const linked = latestOf(own.filter((s) => s.rowIds.some((id) => entry.rowIds.includes(id))));
    const dated = linked ? undefined : latestOf(own.filter((s) => entry.visitDates.includes(s.started) || (s.ended !== null && entry.visitDates.includes(s.ended))));
    const record = linked ?? dated;
    const target: AssessmentTarget = record
      ? { surveyRecordId: record.id, visitOn: null }
      : { surveyRecordId: null, visitOn: entry.visitOn ?? source.importedOn };
    if (linked) result.database.attachedByImportLink++;
    else if (dated) result.database.attachedByVisitDate++;
    else if (entry.visitOn) result.database.standaloneWithVisitDate++;
    else result.database.standaloneWithImportDate++;
    const rows = existing.filter((a) => a.profileId === profile.profileId);
    const decision = decideAssessment({
      found: true,
      percent: entry.percent,
      target,
      own: rows.find((a) => a.source === 'analyst_workbook') ?? null,
      occupied: record ? (rows.find((a) => a.surveyRecordId === record.id) ?? null) : null,
    });
    result.changes[decision.outcome]++;
    if (decision.outcome === 'inserted' || decision.outcome === 'updated')
      writes.push({ ...decision, profileId: profile.profileId, organizationId: profile.organizationId });
  }
  return { result, writes, sourceSha256: source.sha256 };
}

/** Видимые операторам компании с оценкой, по диапазонам текущей оценки (вид 0122), в снимке этой транзакции. */
async function visibleAfter(client: pg.PoolClient, result: AssessmentResult) {
  const rows = (
    await client.query<{ percent: number }>(`select a.percent::float8 as percent from imbc_assessment_current a
      join catalog_visible c on c.profile_id=a.profile_id where catalog_projection_current_cached(a.profile_id)`)
  ).rows;
  result.visibleAfter = { assessed: rows.length, byBand: zeroBands() };
  for (const { percent } of rows) result.visibleAfter.byBand[imbcAssessmentBand(Number(percent))]++;
}

const settings = async (client: pg.PoolClient) => {
  await client.query('set local search_path = pg_catalog, public, pg_temp');
  await client.query("set local lock_timeout='5s'");
  await client.query("set local statement_timeout='60s'");
};

async function writeAll(client: pg.PoolClient, writes: readonly Write[], sourceSha256: string) {
  const rows = writes.map((w) => ({
    id: w.outcome === 'updated' ? w.id : randomUUID(),
    profile_id: w.profileId,
    organization_id: w.organizationId,
    survey_record_id: w.target.surveyRecordId,
    visit_on: w.target.visitOn,
    percent: w.percent,
    source_reference: assessmentMarker(w.percent, sourceSha256),
  }));
  const inserted = rows.filter((_, i) => writes[i]!.outcome === 'inserted');
  const updated = rows.filter((_, i) => writes[i]!.outcome === 'updated');
  if (inserted.length) {
    const done = await client.query(
      `insert into imbc_assessment(id,profile_id,organization_id,survey_record_id,visit_on,percent,source,source_reference)
       select i.id,i.profile_id,i.organization_id,i.survey_record_id,i.visit_on,i.percent,'analyst_workbook',i.source_reference
       from jsonb_to_recordset($1::jsonb) i(id uuid,profile_id uuid,organization_id uuid,survey_record_id uuid,visit_on date,percent numeric,source_reference text)`,
      [JSON.stringify(inserted)],
    );
    if (done.rowCount !== inserted.length) throw new AssessmentCommandError('concurrent_import_retry');
  }
  if (updated.length) {
    const done = await client.query(
      `update imbc_assessment a set percent=i.percent,survey_record_id=i.survey_record_id,visit_on=i.visit_on,
         source_reference=i.source_reference,updated_at=greatest(now(),a.recorded_at)
       from jsonb_to_recordset($1::jsonb) i(id uuid,survey_record_id uuid,visit_on date,percent numeric,source_reference text)
       where a.id=i.id and a.source='analyst_workbook'`,
      [JSON.stringify(updated)],
    );
    if (done.rowCount !== updated.length) throw new AssessmentCommandError('concurrent_import_retry');
  }
}

/** Только чтение: транзакция read only, ничего не пишется. Нужен владелец таблицы. */
export async function planAssessment(pool: pg.Pool, options: AssessmentOptions = {}): Promise<AssessmentResult> {
  const client = await pool.connect();
  try {
    await client.query('begin isolation level repeatable read read only');
    try {
      await settings(client);
      const { result, writes } = await planInTransaction(client, options, 'assessment-plan');
      // Как станет: те же видимые компании, текущая оценка — с учётом своих записей плана (новее по дате визита).
      await visibleAfter(client, result);
      if (writes.length) {
        const preview = await client.query<{ percent: number }>(
          `with planned as (select * from jsonb_to_recordset($1::jsonb) i(profile_id uuid,survey_record_id uuid,visit_on date,percent numeric)),
           merged as (
             select a.profile_id,a.percent,coalesce(r.visit_ended_on,r.visit_started_on,a.visit_on) as day,a.recorded_at as at from imbc_assessment a
               left join site_survey_record r on r.id=a.survey_record_id
               where not (a.source='analyst_workbook' and a.profile_id in (select profile_id from planned))
             union all
             select p.profile_id,p.percent,coalesce(r.visit_ended_on,r.visit_started_on,p.visit_on),now() from planned p
               left join site_survey_record r on r.id=p.survey_record_id),
           current as (select distinct on (profile_id) profile_id,percent from merged order by profile_id,day desc nulls last,at desc)
           select c.percent::float8 as percent from current c join catalog_visible v on v.profile_id=c.profile_id
           where catalog_projection_current_cached(c.profile_id)`,
          [JSON.stringify(writes.map((w) => ({ profile_id: w.profileId, survey_record_id: w.target.surveyRecordId, visit_on: w.target.visitOn, percent: w.percent })))],
        );
        result.visibleAfter = { assessed: preview.rows.length, byBand: zeroBands() };
        for (const { percent } of preview.rows) result.visibleAfter.byBand[imbcAssessmentBand(Number(percent))]++;
      }
      return result;
    } finally {
      await client.query('rollback');
    }
  } finally {
    client.release();
  }
}

/** Одна транзакция: план под блокировкой таблицы, запись, одно событие журнала. Любая ошибка — ничего не записано. */
export async function applyAssessment(pool: pg.Pool, options: AssessmentOptions = {}): Promise<AssessmentResult> {
  const client = await pool.connect();
  try {
    await client.query('begin isolation level serializable read write');
    try {
      await settings(client);
      await ownerCheck(client);
      await client.query('lock table public.imbc_assessment in share row exclusive mode nowait');
      const { result, writes, sourceSha256 } = await planInTransaction(client, options, 'assessment-apply');
      await writeAll(client, writes, sourceSha256);
      await visibleAfter(client, result);
      const runId = randomUUID();
      result.runId = runId;
      const { mode: _mode, runId: _run, ...numbers } = result;
      await client.query(
        `insert into audit_entries(action,object_type,object_id,outcome,diff) values($1,'initial_migration',$2,'ok',$3::jsonb)`,
        [
          ASSESSMENT_ACTION,
          runId,
          JSON.stringify({
            note: ASSESSMENT_NOTE,
            ...numbers,
            sourceSha256,
            rulesSha256: createHash('sha256').update(JSON.stringify(result.rules)).digest('hex'),
          }),
        ],
      );
      await client.query('commit');
      return result;
    } catch (error) {
      await client.query('rollback');
      const code = (error as { code?: unknown } | null)?.code;
      if (typeof code === 'string' && ['55P03', '40001', '40P01'].includes(code))
        throw new AssessmentCommandError('concurrent_import_retry');
      throw error;
    }
  } finally {
    client.release();
  }
}

/** Код ошибки команды без данных профиля и подключения, или null. */
export const assessmentErrorCode = (error: unknown) =>
  error instanceof AssessmentCommandError && ([...ASSESSMENT_ERRORS, 'invalid_column'] as readonly string[]).includes(error.message)
    ? error.message
    : null;
