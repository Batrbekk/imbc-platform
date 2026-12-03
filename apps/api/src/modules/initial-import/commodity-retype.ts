/**
 * Перенос позиций начального импорта с временных типов «Прочее (группа X), временно» на товарные виды книги аналитика
 * (MIG-09/10, MAN-23; аудит дизайнера 02.12.2026, «Товарные виды и названия компаний»). Команда
 * `import-enrich retype plan|apply`.
 *
 * Что делает apply:
 * - расширяет справочник commodity_type 22 видами книги (workbook-commodity-types.ts) штатным загрузчиком
 *   loadReferenceFile со статусом provisional; существующие значения не меняются, Valves остаётся `valves`;
 * - для каждого тестово опубликованного профиля, которого не меняли люди (те же правила kept, что у revert), в одной
 *   транзакции: revert тестовой публикации → в новой рабочей редакции «Продукции» позиция с типом other_group_X
 *   получает вид по столбцам Commodity type (E) и Commodity group (F) своей строки книги → снова тестовая публикация.
 *   Не прошла повторная публикация — профиль откатывается целиком и остаётся как был (refused);
 * - временный тип, на который больше не ссылается ни одна текущая редакция профиля (рабочая, проверенная или на
 *   проверке) и проект LPS, выводится из оборота штатно (retired_at, DATA-04): в истории он
 *   остаётся, для новых записей не предлагается. Используемый — остаётся действующим и считается.
 *
 * Вид определяется только по своей строке книги: строки позиции с разными группами, другая группа, чем у временного
 * типа, или написание не из перечня — позиция остаётся на временном типе и считается. Писем, уведомлений, заданий и
 * новостей нет — это свойство revert/publish тестовой публикации. В журнал — одно событие на запуск, только числа;
 * на профиль — события тестовой публикации, на выведенный тип — dictionary.entry_retired без автора.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { AuditService } from '../../common/audit.service.js';
import type { Database } from '../../database/database.module.js';
import { loadReferenceFile } from '../../database/reference-data.js';
import {
  activeMarkers,
  add,
  database,
  provisionalTypeCode,
  Refused,
  revisionsOf,
  sqlState,
  zero,
  type Counts,
} from './import-enrichment.js';
import { COMMODITY_GROUP_CODES, commodityGroupOf, comparableTypeName, type GroupCode } from './region-match.js';
import {
  KEEP_REASONS,
  TEST_PUBLICATION_DECISION,
  TEST_PUBLICATION_OBJECT,
  markerState,
  publishOne,
  revertOne,
  type KeepReason,
} from './test-publication.js';
import {
  EXISTING_WORKBOOK_TYPES,
  WORKBOOK_COMMODITY_TYPES,
  WORKBOOK_TYPES,
  workbookTypeCode,
  workbookTypeSpellings,
} from './workbook-commodity-types.js';

export const IMPORT_RETYPE_ACTION = 'migration.import_retyped';
export const IMPORT_RETYPE_NOTE =
  'исправление импорта: товарные виды книги аналитика вместо временных «Прочее (группа X)», до перечня IMBC';

export const RETYPE_OUTCOMES = [
  'retype',
  'no_source_row',
  'group_conflict',
  'unmapped_type',
  'type_unavailable',
] as const;
export type RetypeOutcome = (typeof RETYPE_OUTCOMES)[number];

/** Все коды видов книги в порядке вывода: существующие, затем новые. */
const TYPE_CODES = [...EXISTING_WORKBOOK_TYPES.map((t) => t.code), ...WORKBOOK_TYPES.map((t) => t.code)];
const PROVISIONAL_CODES = new Map(COMMODITY_GROUP_CODES.map((g) => [provisionalTypeCode(g), g] as const));

type Scope = { profileId: string; organizationId: string };
type TypeRef = { id: string; code: string; group: string; en: string | null };
/** Значения справочника, нужные переносу: временные типы (с выведенными) и действующие виды книги. */
type Refs = {
  provisional: Map<string, { group: GroupCode; code: string; retired: boolean }>;
  workbook: Map<string, TypeRef>;
};

async function refsOf(tx: Database): Promise<Refs> {
  const rows = (
    await tx.execute<TypeRef & { retired: boolean }>(sql`
    select e.id,e.code,p.code as "group",t.name as en,e.retired_at is not null as retired
    from dictionary_entry e join dictionary d on d.id=e.dictionary_id and d.code='commodity_type'
    left join dictionary_entry p on p.id=e.parent_entry_id
    left join dictionary_entry_translation t on t.dictionary_entry_id=e.id and t.language='en'`)
  ).rows;
  const provisional: Refs['provisional'] = new Map();
  const workbook: Refs['workbook'] = new Map();
  for (const row of rows) {
    const code = row.code.toLowerCase();
    const group = PROVISIONAL_CODES.get(code);
    if (group && row.group === group) provisional.set(row.id, { group, code, retired: row.retired });
    // A workbook code taken by another meaning (other group or name, e.g. created by an administrator) is not used.
    else if (
      TYPE_CODES.includes(code) &&
      !row.retired &&
      workbookTypeSpellings(code).includes(comparableTypeName(row.en)) &&
      row.group === groupOfCode(code)
    )
      workbook.set(code, row);
  }
  return { provisional, workbook };
}
const groupOfCode = (code: string) =>
  EXISTING_WORKBOOK_TYPES.find((t) => t.code === code)?.group ?? WORKBOOK_TYPES.find((t) => t.code === code)?.group;

const cell = (column: string) =>
  sql`(select c->>'value' from jsonb_array_elements(r.raw->'cells') c where c->>'address'=${column}||r.excel_row_number::text limit 1)`;

type Change = { identityId: string; fromId: string; code: string; toId: string | null };
type Retyping = { lines: { outcome: RetypeOutcome; code: string | null }[]; changes: Change[] };

/** Позиции опубликованной «Продукции» с временным типом и вид для каждой по её строке книги. Только чтение. */
async function retypingFor(tx: Database, scope: Scope, productsRevision: string, refs: Refs, resolve: boolean) {
  const provisionalIds = [...refs.provisional.keys()];
  if (!provisionalIds.length) return { lines: [], changes: [] } satisfies Retyping;
  const rows = (
    await tx.execute<{
      identityId: string;
      typeId: string;
      group: string | null;
      type: string | null;
      sourced: boolean;
    }>(sql`
    select p.identity_id as "identityId",p.commodity_type_id as "typeId",src.group,src.type,src.row_id is not null as sourced
    from product_line p
    left join lateral (
      select r.id as row_id,${cell('F')} as "group",${cell('E')} as type
      from import_target t
      join import_source_link l on l.target_id=t.id and l.batch_id=t.batch_id
      join import_row r on r.id=l.row_id and r.batch_id=l.batch_id
      where t.target_kind='product_line_identity' and t.target_id=p.identity_id and t.organization_id=p.organization_id) src on true
    where p.section_revision_id=${productsRevision} and p.organization_id=${scope.organizationId}
      and p.commodity_type_id=any(${sql.param(provisionalIds)}::uuid[])
    order by p.position_in_list,p.identity_id`)
  ).rows;
  const byLine = new Map<string, typeof rows>();
  for (const row of rows) byLine.set(row.identityId, [...(byLine.get(row.identityId) ?? []), row]);
  const result: Retyping = { lines: [], changes: [] };
  for (const [identityId, source] of byLine) {
    const from = refs.provisional.get(source[0]!.typeId)!;
    const outcome = (o: RetypeOutcome, code: string | null = null) => result.lines.push({ outcome: o, code });
    if (!source.some((s) => s.sourced)) {
      outcome('no_source_row');
      continue;
    }
    const groups = new Set(source.map((s) => commodityGroupOf(s.group)));
    if (groups.size > 1 || !groups.has(from.group)) {
      outcome('group_conflict');
      continue;
    }
    const codes = new Set(source.map((s) => workbookTypeCode(from.group, s.type)));
    const [code] = codes;
    if (codes.size !== 1 || !code) {
      outcome('unmapped_type');
      continue;
    }
    const target = refs.workbook.get(code);
    // In plan the workbook types may not be loaded yet: apply loads them before the first profile.
    if (!target && resolve) {
      outcome('type_unavailable');
      continue;
    }
    result.changes.push({ identityId, fromId: source[0]!.typeId, code, toId: target?.id ?? null });
    outcome('retype', code);
  }
  return result;
}

/** Пишет виды в рабочую редакцию «Продукции», созданную revert. */
async function writeRetyping(tx: Database, scope: Scope, changes: Change[]) {
  const revision = (
    await tx.execute<{ id: string }>(sql`
    select s.working_revision_id as id from profile_section s
    join section_revision r on r.id=s.working_revision_id and r.organization_id=s.organization_id and r.state='working' and r.author_id is null
    where s.profile_id=${scope.profileId} and s.organization_id=${scope.organizationId} and s.kind='products'`)
  ).rows[0]?.id;
  if (!revision) throw new Refused('draft_changed');
  for (const change of changes) {
    if (!change.toId) throw new Refused('type_unavailable');
    const updated = await tx.execute(sql`update product_line set commodity_type_id=${change.toId}
      where section_revision_id=${revision} and organization_id=${scope.organizationId}
        and identity_id=${change.identityId} and commodity_type_id=${change.fromId}`);
    if (updated.rowCount !== 1) throw new Refused('draft_changed');
  }
}

/**
 * Ссылки на тип из текущих данных: редакции профилей (рабочая, проверенная, на проверке) и проекты LPS.
 * forecast_classification роли приложения недоступна, и у неё нет пишущих в рантайме (app-role.ts): временный тип
 * туда попасть не мог.
 */
const currentUses = (typeId: string) => sql`
  (select count(*)::int from product_line l join profile_section s
     on l.section_revision_id in (s.working_revision_id,s.verified_revision_id,s.pending_revision_id)
     and l.organization_id=s.organization_id
   where l.commodity_type_id=${typeId})
  + (select count(*)::int from lps_entry_commodity c join lps_entry e on e.id=c.lps_entry_id and e.deleted_at is null
     where c.commodity_type_id=${typeId})`;

type Totals = { lines: Counts<RetypeOutcome>; byType: Record<string, number> };
const totals = (): Totals => ({ lines: zero(RETYPE_OUTCOMES), byType: {} });
function count(t: Totals, r: Retyping) {
  for (const line of r.lines) {
    add(t.lines, line.outcome);
    if (line.code) add(t.byType, line.code);
  }
}
const sortedTypes = (byType: Record<string, number>) =>
  Object.fromEntries(TYPE_CODES.flatMap((code) => (byType[code] ? [[code, byType[code]]] : [])));

export interface ImportRetypePlan {
  mode: 'retype-plan';
  testPublished: number;
  kept: Counts<KeepReason>;
  /** Профили, у которых есть позиции для переноса. */
  toRetype: number;
  unchanged: number;
  /** Позиции на временном типе: получат вид, нет строки книги, группа расходится, написание не из перечня, вида нет. */
  productLines: Counts<RetypeOutcome>;
  /** Позиции, которые получат вид, по кодам видов. */
  byType: Record<string, number>;
  /** Новые виды книги: уже в справочнике и будут добавлены (из 22). */
  workbookTypes: { present: number; toAdd: number };
  /** Временные типы: действующие; будут выведены после переноса; останутся в употреблении; уже выведены. */
  provisionalTypes: { active: number; toRetire: number; stayInUse: number; retired: number };
}

export async function planImportRetype(pool: pg.Pool): Promise<ImportRetypePlan> {
  const db = database(pool);
  const t = totals();
  const plan: ImportRetypePlan = {
    mode: 'retype-plan',
    testPublished: 0,
    kept: zero(KEEP_REASONS),
    toRetype: 0,
    unchanged: 0,
    productLines: t.lines,
    byType: {},
    workbookTypes: { present: 0, toAdd: 0 },
    provisionalTypes: { active: 0, toRetire: 0, stayInUse: 0, retired: 0 },
  };
  await db.transaction(
    async (tx) => {
      const refs = await refsOf(tx);
      plan.workbookTypes.present = WORKBOOK_TYPES.filter((w) => refs.workbook.has(w.code)).length;
      plan.workbookTypes.toAdd = WORKBOOK_TYPES.length - plan.workbookTypes.present;
      const leaving: Record<string, number> = {};
      const markers = await activeMarkers(tx);
      plan.testPublished = markers.length;
      for (const { id } of markers) {
        const state = await markerState(tx, id, false);
        if (!state) continue;
        if (state.keep) {
          add(plan.kept, state.keep);
          continue;
        }
        const r = await retypingFor(tx, state.scope, revisionsOf(state.marker).products, refs, false);
        count(t, r);
        for (const change of r.changes) add(leaving, change.fromId);
        if (r.changes.length) plan.toRetype++;
        else plan.unchanged++;
      }
      for (const [typeId, type] of refs.provisional) {
        if (type.retired) {
          plan.provisionalTypes.retired++;
          continue;
        }
        plan.provisionalTypes.active++;
        const uses = (await tx.execute<{ n: number }>(sql`select ${currentUses(typeId)} as n`)).rows[0]!.n;
        if (uses - (leaving[typeId] ?? 0) > 0) plan.provisionalTypes.stayInUse++;
        else plan.provisionalTypes.toRetire++;
      }
    },
    { accessMode: 'read only' },
  );
  plan.byType = sortedTypes(t.byType);
  return plan;
}

export interface ImportRetypeApply {
  mode: 'retype-apply';
  runId: string;
  testPublished: number;
  kept: Counts<KeepReason>;
  retyped: number;
  unchanged: number;
  productLines: Counts<RetypeOutcome>;
  byType: Record<string, number>;
  /** Сколько видов книги добавлено в справочник в этом запуске. */
  workbookTypesAdded: number;
  /** Перенесённые профили, видимые оператору и наблюдателю после повторной публикации (OPR-01). */
  catalogVisible: number;
  /** Временные типы: выведены в этом запуске; остались в употреблении; были выведены раньше. */
  provisionalTypes: { retired: number; stayInUse: number; alreadyRetired: number };
  /** Повторная публикация или revert отказали: профиль не изменён. */
  refused: Record<string, number>;
  failed: Record<string, number>;
}

export async function applyImportRetype(pool: pg.Pool): Promise<ImportRetypeApply> {
  const db = database(pool);
  const audit = new AuditService(db);
  const runId = randomUUID();
  const t = totals();
  const result: ImportRetypeApply = {
    mode: 'retype-apply',
    runId,
    testPublished: 0,
    kept: zero(KEEP_REASONS),
    retyped: 0,
    unchanged: 0,
    productLines: t.lines,
    byType: {},
    workbookTypesAdded: 0,
    catalogVisible: 0,
    provisionalTypes: { retired: 0, stayInUse: 0, alreadyRetired: 0 },
    refused: {},
    failed: {},
  };
  // The workbook types first, once (idempotent loader; values an administrator deleted are not brought back, DATA-04).
  result.workbookTypesAdded = (await loadReferenceFile(db, WORKBOOK_COMMODITY_TYPES, 'provisional')).inserted;
  const refs = await db.transaction((tx) => refsOf(tx));
  const markers = await activeMarkers(db);
  result.testPublished = markers.length;
  for (const { id } of markers) {
    try {
      const done = await db
        .transaction(async (tx) => {
          await tx.execute(sql`set local lock_timeout = '5s'`);
          const state = await markerState(tx, id, true);
          if (!state) return { outcome: 'gone' as const };
          if (state.keep) return { outcome: 'kept' as const, keep: state.keep };
          const r = await retypingFor(tx, state.scope, revisionsOf(state.marker).products, refs, true);
          if (!r.changes.length) return { outcome: 'unchanged' as const, r };
          const reverted = await revertOne(tx, id, runId, audit);
          if (reverted.outcome !== 'reverted') throw new Refused(reverted.outcome);
          await writeRetyping(tx, state.scope, r.changes);
          const published = await publishOne(tx, state.scope, runId, audit);
          if (published.outcome !== 'published') throw new Refused(published.outcome);
          return { outcome: 'retyped' as const, r, visible: published.visible === true };
        })
        .catch((error: unknown) => {
          if (error instanceof Refused) return { outcome: 'refused' as const, reason: error.reason };
          throw error;
        });
      if (done.outcome === 'kept') add(result.kept, done.keep);
      else if (done.outcome === 'refused') add(result.refused, done.reason);
      else if (done.outcome === 'unchanged') {
        result.unchanged++;
        count(t, done.r);
      } else if (done.outcome === 'retyped') {
        result.retyped++;
        count(t, done.r);
        if (done.visible) result.catalogVisible++;
      }
    } catch (error) {
      // Only SQLSTATE: a database message could quote profile data.
      add(result.failed, sqlState(error));
    }
  }
  // Retire the provisional types nothing current uses any more (DATA-04: they stay in history, not offered for new data).
  try {
    await db.transaction(async (tx) => {
      for (const typeId of refs.provisional.keys()) {
        const row = (
          await tx.execute<{ retired: boolean }>(
            sql`select retired_at is not null as retired from dictionary_entry where id=${typeId} for update`,
          )
        ).rows[0];
        if (!row) continue;
        if (row.retired) {
          result.provisionalTypes.alreadyRetired++;
          continue;
        }
        const uses = (await tx.execute<{ n: number }>(sql`select ${currentUses(typeId)} as n`)).rows[0]!.n;
        if (uses > 0) {
          result.provisionalTypes.stayInUse++;
          continue;
        }
        await tx.execute(sql`update dictionary_entry set retired_at=now() where id=${typeId} and retired_at is null`);
        // The same trail as an administrator's retirement (dictionaries.service.ts), without an author.
        await audit.record(
          {
            action: 'dictionary.entry_retired',
            objectType: 'dictionary_entry',
            objectId: typeId,
            isAccountEvent: false,
          },
          tx,
        );
        result.provisionalTypes.retired++;
      }
    });
  } catch (error) {
    add(result.failed, sqlState(error));
  }
  result.byType = sortedTypes(t.byType);
  const { mode: _mode, runId: _run, ...numbers } = result;
  await audit.record({
    action: IMPORT_RETYPE_ACTION,
    objectType: TEST_PUBLICATION_OBJECT,
    objectId: runId,
    outcome: Object.keys(result.failed).length ? 'failed' : 'ok',
    diff: { note: IMPORT_RETYPE_NOTE, decision: TEST_PUBLICATION_DECISION, ...numbers },
  });
  return result;
}
