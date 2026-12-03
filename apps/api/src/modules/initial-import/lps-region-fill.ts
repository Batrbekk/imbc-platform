/**
 * Регион проектов LPS начального импорта из книги аналитика (MIG-09/10, LPS-05; аудит дизайнера 02.12.2026,
 * «Проекты по локализации»). Команда `import-enrich lps-regions plan|apply`.
 *
 * Откуда. Столбец Region (N) строки книги LPS, из которой создан проект (import_target 'lps_entry' →
 * import_source_link → import_row.raw). При импорте 30.11 специалист оставил столбец N без решения: «Регион без записи
 * справочника или пара не подтверждена» — справочника регионов тогда не было; город (M) перенесён. Теперь коды регионов
 * в справочнике есть. Сопоставление — region-match.ts, как у площадок производителей.
 *
 * Правила, чтобы не выдумывать:
 * - одна локация с городом и без региона, столбец N называет один регион, город ему не противоречит (город другого
 *   региона — conflict) → регион ставится на эту локацию (filled);
 * - у проекта нет локаций, столбец N называет один или несколько регионов через «;» и каждый узнаётся однозначно →
 *   по локации на регион, только с регионом: город специалист не подтвердил (added);
 * - N пуст — no_region; регион не узнаётся или их больше, чем можно сопоставить с локациями, — ambiguous; кода нет в
 *   справочнике — not_in_dictionary; у локаций уже есть регион — has_region;
 * - проект, который после импорта менял человек (updated_at или updated_by отличаются от создания), удалён или без
 *   строки книги, не трогается.
 *
 * Потенциал локализации в книге LPS не указан (столбцов 19, такого нет) и в планах специалиста его нет: команда его не
 * заполняет, только считает «не оценён».
 *
 * Как применяется. Транзакция на проект, под блокировкой проекта; lps_entry не меняется (дата и автор изменения
 * остаются импортными, правка человека и дальше отличается от импорта). Писем, уведомлений, заданий и новостей нет:
 * на lps_location нет триггеров уведомлений, новости LPS — только на вставку проекта, уведомление — на смену стадии.
 * В журнал — одно событие на запуск, только числа; в консоль — только числа.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { AuditService } from '../../common/audit.service.js';
import type { Database } from '../../database/database.module.js';
import { add, database, sqlState, zero, type Counts } from './import-enrichment.js';
import { matchRegion, REGION_CODES, type RegionCode } from './region-match.js';

export const LPS_REGIONS_ACTION = 'migration.lps_regions_filled';
export const LPS_REGIONS_NOTE = 'исправление импорта: регион проектов LPS из столбца Region книги аналитика';

export const LPS_REGION_OUTCOMES = [
  'filled',
  'added',
  'has_region',
  'no_region',
  'ambiguous',
  'conflict',
  'not_in_dictionary',
  'edited_by_person',
  'no_source_row',
] as const;
export type LpsRegionOutcome = (typeof LPS_REGION_OUTCOMES)[number];

const cell = (column: string) =>
  sql`(select c->>'value' from jsonb_array_elements(r.raw->'cells') c where c->>'address'=${column}||r.excel_row_number::text limit 1)`;

type Location = { id: string; city: string | null; regionId: string | null };
type Decision =
  | { outcome: 'filled'; locationId: string; regionId: string; codes: RegionCode[] }
  | { outcome: 'added'; regionIds: string[]; codes: RegionCode[] }
  | { outcome: Exclude<LpsRegionOutcome, 'filled' | 'added'> };

/** Регионы столбца N: каждая часть через «;» — ровно один регион, иначе null. */
function workbookRegions(value: string): RegionCode[] | null {
  const parts = value
    .split(';')
    .map((p) => p.trim())
    .filter(Boolean);
  const codes: RegionCode[] = [];
  for (const part of parts) {
    const match = matchRegion(part);
    if (match.state !== 'matched') return null;
    if (!codes.includes(match.code)) codes.push(match.code);
  }
  return codes.length ? codes : null;
}

/** Решение по одному проекту. Только чтение. */
async function decide(tx: Database, entryId: string, regions: Map<string, string>, lock: boolean): Promise<Decision> {
  const entry = (
    await tx.execute<{ untouched: boolean }>(sql`
    select e.updated_at=e.created_at and e.updated_by=e.created_by as untouched
    from lps_entry e join lps_company c on c.id=e.lps_company_id and c.deleted_at is null
    where e.id=${entryId} and e.deleted_at is null ${lock ? sql`for update of e` : sql``}`)
  ).rows[0];
  if (!entry?.untouched) return { outcome: 'edited_by_person' };
  const source = (
    await tx.execute<{ region: string | null }>(sql`
    select ${cell('N')} as region from import_target t
    join import_source_link l on l.target_id=t.id and l.batch_id=t.batch_id
    join import_row r on r.id=l.row_id and r.batch_id=l.batch_id
    where t.target_kind='lps_entry' and t.target_id=${entryId} order by r.excel_row_number`)
  ).rows;
  if (!source.length) return { outcome: 'no_source_row' };
  const locations = (
    await tx.execute<Location>(sql`select id,city,region_id as "regionId" from lps_location
      where lps_entry_id=${entryId} order by sort_order,id`)
  ).rows;
  if (locations.some((l) => l.regionId)) return { outcome: 'has_region' };
  const values = [...new Set(source.map((s) => (s.region ?? '').trim()).filter(Boolean))];
  if (!values.length) return { outcome: 'no_region' };
  if (values.length > 1) return { outcome: 'ambiguous' };
  const codes = workbookRegions(values[0]!);
  if (!codes) return { outcome: 'ambiguous' };
  if (codes.some((c) => !regions.has(c))) return { outcome: 'not_in_dictionary' };
  if (!locations.length) return { outcome: 'added', regionIds: codes.map((c) => regions.get(c)!), codes };
  if (locations.length > 1 || codes.length > 1) return { outcome: 'ambiguous' };
  const city = matchRegion(locations[0]!.city);
  if (city.state === 'ambiguous' || (city.state === 'matched' && city.code !== codes[0]))
    return { outcome: 'conflict' };
  return { outcome: 'filled', locationId: locations[0]!.id, regionId: regions.get(codes[0]!)!, codes };
}

async function regionsOf(tx: Database) {
  const rows = (
    await tx.execute<{ id: string; code: string }>(sql`
    select e.id,e.code from dictionary_entry e join dictionary d on d.id=e.dictionary_id and d.code='region'
    where e.retired_at is null`)
  ).rows;
  return new Map(rows.map((r) => [r.code.toUpperCase(), r.id]));
}

/** Проекты, созданные импортом: с migration_key и строкой import_target. */
const importedEntries = async (db: Database) =>
  (
    await db.execute<{ id: string }>(sql`
    select e.id from lps_entry e where e.migration_key is not null and e.deleted_at is null
      and exists(select 1 from import_target t where t.target_kind='lps_entry' and t.target_id=e.id)
    order by e.id`)
  ).rows;

/** Числа реестра LPS для сверки: проекты импорта и созданные в портале, удалённые, потенциал. */
async function registry(db: Database) {
  const row = (
    await db.execute<{
      imported: number;
      createdInPortal: number;
      deleted: number;
      high: number;
      medium: number;
      low: number;
      notAssessed: number;
      importedNotAssessed: number;
    }>(sql`
    select count(*) filter (where e.deleted_at is null and e.migration_key is not null)::int as imported,
      count(*) filter (where e.deleted_at is null and e.migration_key is null)::int as "createdInPortal",
      count(*) filter (where e.deleted_at is not null)::int as deleted,
      count(*) filter (where e.deleted_at is null and e.localization_potential='high')::int as high,
      count(*) filter (where e.deleted_at is null and e.localization_potential='medium')::int as medium,
      count(*) filter (where e.deleted_at is null and e.localization_potential='low')::int as low,
      count(*) filter (where e.deleted_at is null and e.localization_potential is null)::int as "notAssessed",
      count(*) filter (where e.deleted_at is null and e.migration_key is not null and e.localization_potential is null)::int as "importedNotAssessed"
    from lps_entry e`)
  ).rows[0]!;
  return {
    entries: { imported: row.imported, createdInPortal: row.createdInPortal, deleted: row.deleted },
    potential: { high: row.high, medium: row.medium, low: row.low, notAssessed: row.notAssessed },
    importedNotAssessed: row.importedNotAssessed,
  };
}

const sortedRegions = (byRegion: Record<string, number>) =>
  Object.fromEntries(REGION_CODES.flatMap((code) => (byRegion[code] ? [[code, byRegion[code]]] : [])));

type Registry = Awaited<ReturnType<typeof registry>>;
export interface LpsRegionsPlan extends Registry {
  mode: 'lps-regions-plan';
  /** Проекты импорта, которые проверяются. */
  checked: number;
  outcomes: Counts<LpsRegionOutcome>;
  /** Регионы, которые получат проекты (filled + added), по кодам справочника. */
  byRegion: Record<string, number>;
}
export interface LpsRegionsApply extends Omit<LpsRegionsPlan, 'mode'> {
  mode: 'lps-regions-apply';
  runId: string;
  /** Локаций изменено (filled) и добавлено (added). */
  locations: { updated: number; inserted: number };
  failed: Record<string, number>;
}

export async function planLpsRegions(pool: pg.Pool): Promise<LpsRegionsPlan> {
  const db = database(pool);
  return db.transaction(
    async (tx) => {
      const regions = await regionsOf(tx);
      const entries = await importedEntries(tx);
      const outcomes = zero(LPS_REGION_OUTCOMES);
      const byRegion: Record<string, number> = {};
      for (const { id } of entries) {
        const d = await decide(tx, id, regions, false);
        add(outcomes, d.outcome);
        if (d.outcome === 'filled' || d.outcome === 'added') for (const c of d.codes) add(byRegion, c);
      }
      return {
        mode: 'lps-regions-plan' as const,
        checked: entries.length,
        outcomes,
        byRegion: sortedRegions(byRegion),
        ...(await registry(tx)),
      };
    },
    { accessMode: 'read only' },
  );
}

export async function applyLpsRegions(pool: pg.Pool): Promise<LpsRegionsApply> {
  const db = database(pool);
  const audit = new AuditService(db);
  const runId = randomUUID();
  const outcomes = zero(LPS_REGION_OUTCOMES);
  const byRegion: Record<string, number> = {};
  const locations = { updated: 0, inserted: 0 };
  const failed: Record<string, number> = {};
  const regions = await db.transaction((tx) => regionsOf(tx));
  const entries = await importedEntries(db);
  for (const { id } of entries) {
    try {
      const d = await db.transaction(async (tx) => {
        await tx.execute(sql`set local lock_timeout = '5s'`);
        const decision = await decide(tx, id, regions, true);
        if (decision.outcome === 'filled') {
          const updated = await tx.execute(sql`update lps_location set region_id=${decision.regionId}
            where id=${decision.locationId} and lps_entry_id=${id} and region_id is null`);
          if (updated.rowCount !== 1) throw new Error('location changed');
        } else if (decision.outcome === 'added')
          for (const [position, regionId] of decision.regionIds.entries())
            await tx.execute(sql`insert into lps_location(lps_entry_id,city,region_id,sort_order)
              values(${id},null,${regionId},${position})`);
        return decision;
      });
      add(outcomes, d.outcome);
      if (d.outcome === 'filled') locations.updated++;
      if (d.outcome === 'added') locations.inserted += d.regionIds.length;
      if (d.outcome === 'filled' || d.outcome === 'added') for (const c of d.codes) add(byRegion, c);
    } catch (error) {
      // Only SQLSTATE: a database message could quote project data.
      add(failed, sqlState(error));
    }
  }
  const result: LpsRegionsApply = {
    mode: 'lps-regions-apply',
    runId,
    checked: entries.length,
    outcomes,
    byRegion: sortedRegions(byRegion),
    locations,
    ...(await registry(db)),
    failed,
  };
  const { mode: _mode, runId: _run, ...numbers } = result;
  await audit.record({
    action: LPS_REGIONS_ACTION,
    objectType: 'initial_migration',
    objectId: runId,
    outcome: Object.keys(failed).length ? 'failed' : 'ok',
    diff: { note: LPS_REGIONS_NOTE, ...numbers },
  });
  return result;
}
