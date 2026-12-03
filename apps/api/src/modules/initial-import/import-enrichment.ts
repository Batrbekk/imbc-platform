/**
 * Исправление начального импорта для тестово опубликованных профилей (MIG-09/10, MAN-11, MAN-23; решение владельца
 * 01.12.2026): регион площадки и товарная группа A–E из уже имеющихся источников, без выдумывания.
 *
 * Откуда что берётся:
 * - регион — столбец Region (G) строк книги аналитика, из которых создан профиль (import_target → import_source_link →
 *   import_row.raw), а если там пусто или неоднозначно — юридический адрес Adata (main_information.legal_address
 *   опубликованной редакции, снимок 27.11). Сопоставление — region-match.ts. Регион ставится туда, откуда его берёт
 *   каталог: на производственную площадку раздела «Основная информация» (catalog-projection.ts → sites[].regionCode →
 *   catalog_profile_facet region). Площадка создаётся только у профиля без площадок, только с регионом: адрес и город
 *   книги аналитик не подтвердил как производственные, их не пишем. Владелец значения — legacy_unknown, как у импорта;
 * - товарная группа — столбец Commodity group (F) строки книги, из которой создана позиция продукции. Модель хранит
 *   группу только через тип (commodity_type.parent → commodity_group, MAN-23), поэтому позиция получает тип: тот
 *   существующий тип, чьё английское название совпадает со столбцом Commodity type (E) строки и чья группа равна
 *   группе строки; иначе — временный тип «Прочее (группа X)» (PROVISIONAL_COMMODITY_TYPES), который говорит только
 *   то, что известно, — группу. Чужие значения справочника не меняются. «OUT OF», «N/A» и пусто — без группы.
 *
 * Как применяется. Проверенные редакции неизменяемы (DATA-01), поэтому для каждого тестово опубликованного профиля,
 * который никто из людей не менял, в одной транзакции: revert тестовой публикации (новые рабочие редакции из
 * проверенных) → дополнение рабочих редакций (без автора, происхождение migration остаётся) → снова тестовая
 * публикация. Не прошла повторная публикация (например, наступило квартальное напоминание) — откатывается весь профиль,
 * он остаётся опубликованным как был. Профиль, которому нечего добавить, не трогается: повтор ничего не меняет.
 * Писем, уведомлений, заданий и новостей нет — это свойство revert/publish тестовой публикации. В журнал — одно
 * событие на запуск, только числа; в консоль — только числа.
 */
import { randomUUID } from 'node:crypto';
import type { ReferenceFile } from '@imbc/contracts';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { AuditService } from '../../common/audit.service.js';
import type { Database } from '../../database/database.module.js';
import { loadReferenceFile } from '../../database/reference-data.js';
import * as schema from '../../database/schema/index.js';
import {
  COMMODITY_GROUP_CODES,
  REGION_CODES,
  commodityGroupOf,
  comparableTypeName,
  decideRegion,
  type GroupCode,
  type RegionCode,
} from './region-match.js';
import {
  KEEP_REASONS,
  TEST_PUBLICATION_DECISION,
  TEST_PUBLICATION_OBJECT,
  markerState,
  publishOne,
  revertOne,
  type KeepReason,
} from './test-publication.js';
import { workbookTypeCode } from './workbook-commodity-types.js';

export const IMPORT_ENRICHMENT_ACTION = 'migration.import_enriched';
export const IMPORT_ENRICHMENT_NOTE = 'исправление импорта: регион и товарная группа из книги аналитика и Adata';

/** Временные типы «Прочее (группа X)» — расширение справочника до перечня IMBC; существующие значения не меняются. */
export const PROVISIONAL_COMMODITY_TYPES: ReferenceFile = {
  dictionary: 'commodity_type',
  status: 'provisional',
  source:
    'Временно, до перечня IMBC: тип «Прочее» под группой A–E для позиций начального импорта, у которых аналитик указал товарную группу (столбец Commodity group), а тип не сопоставлен со справочником (MIG-09/10, MAN-23)',
  entries: COMMODITY_GROUP_CODES.map((group, index) => ({
    code: provisionalTypeCode(group),
    parent: group,
    names: {
      kk: `Басқа (${group} тобы), уақытша`,
      ru: `Прочее (группа ${group}), временно`,
      en: `Other (Group ${group}), provisional`,
    },
    customNameAllowed: false,
    sortOrder: 900 + index,
  })),
};
export function provisionalTypeCode(group: GroupCode) {
  return `other_group_${group.toLowerCase()}`;
}

export const REGION_OUTCOMES = ['workbook', 'adata', 'ambiguous', 'unknown', 'not_in_dictionary', 'has_site'] as const;
export type RegionOutcome = (typeof REGION_OUTCOMES)[number];
export const LINE_OUTCOMES = [
  'existing_type',
  'provisional_type',
  'no_group',
  'group_conflict',
  'type_unavailable',
  'already_typed',
  'no_source_row',
] as const;
export type LineOutcome = (typeof LINE_OUTCOMES)[number];

export type Counts<K extends string> = Record<K, number>;
export const zero = <K extends string>(keys: readonly K[]) => Object.fromEntries(keys.map((k) => [k, 0])) as Counts<K>;
export const add = (c: Record<string, number>, k: string, by = 1) => {
  c[k] = (c[k] ?? 0) + by;
};
export const sqlState = (error: unknown) => {
  const e = error as { code?: unknown; cause?: { code?: unknown } } | null;
  const code = e?.code ?? e?.cause?.code;
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : 'unknown';
};
export const database = (pool: pg.Pool) => drizzle(pool, { schema, casing: 'snake_case' }) as unknown as Database;
type Scope = { profileId: string; organizationId: string };

/** Справочники, на которые ссылается исправление: коды регионов и типы товаров с их группой и английским названием. */
type References = {
  regions: Map<string, string>;
  types: { id: string; code: string; group: string; en: string | null }[];
  provisional: Map<GroupCode, string>;
};
async function references(tx: Database): Promise<References> {
  const regions = (
    await tx.execute<{ id: string; code: string }>(sql`
    select e.id,e.code from dictionary_entry e join dictionary d on d.id=e.dictionary_id and d.code='region'
    where e.retired_at is null`)
  ).rows;
  const types = (
    await tx.execute<{ id: string; code: string; group: string; en: string | null }>(sql`
    select e.id,e.code,p.code as "group",t.name as en
    from dictionary_entry e join dictionary d on d.id=e.dictionary_id and d.code='commodity_type'
    join dictionary_entry p on p.id=e.parent_entry_id and p.retired_at is null
    join dictionary pd on pd.id=p.dictionary_id and pd.code='commodity_group'
    left join dictionary_entry_translation t on t.dictionary_entry_id=e.id and t.language='en'
    where e.retired_at is null`)
  ).rows;
  const provisionalCodes = new Map(COMMODITY_GROUP_CODES.map((g) => [provisionalTypeCode(g), g] as const));
  const provisional = new Map<GroupCode, string>();
  for (const t of types) {
    const group = provisionalCodes.get(t.code.toLowerCase());
    if (group && t.group === group) provisional.set(group, t.id);
  }
  return {
    regions: new Map(regions.map((r) => [r.code.toUpperCase(), r.id])),
    types: types.filter((t) => !provisionalCodes.has(t.code.toLowerCase())),
    provisional,
  };
}

/** Значение ячейки исходной строки книги, как её сохранил stage (import_row.raw, без вычислений). */
const cell = (column: string) =>
  sql`(select c->>'value' from jsonb_array_elements(r.raw->'cells') c where c->>'address'=${column}||r.excel_row_number::text limit 1)`;

type LineChange = { identityId: string; group: GroupCode; typeId: string | null; existing: boolean };
export type Enrichment = {
  region: RegionOutcome;
  regionCode: RegionCode | null;
  regionId: string | null;
  lines: { outcome: LineOutcome; group: GroupCode | null }[];
  changes: LineChange[];
};

/** Что добавить профилю по его опубликованным редакциям «Основная информация» и «Продукция». Только чтение. */
async function enrichmentFor(
  tx: Database,
  scope: Scope,
  revisions: { main: string; products: string },
  refs: References,
  /** apply: a provisional type absent from the dictionary (an administrator deleted its code, DATA-04) is not guessed. */
  resolveProvisional: boolean,
): Promise<Enrichment> {
  const main = (
    await tx.execute<{ legalAddress: string | null; sites: number }>(sql`
    select m.legal_address as "legalAddress",
      (select count(*)::int from production_site s where s.main_information_id=m.id and s.organization_id=m.organization_id) as sites
    from main_information m where m.section_revision_id=${revisions.main} and m.organization_id=${scope.organizationId}`)
  ).rows[0];
  const workbook = (
    await tx.execute<{ region: string | null }>(sql`
    select ${cell('G')} as region
    from import_target t
    join import_source_link l on l.target_id=t.id and l.batch_id=t.batch_id
    join import_row r on r.id=l.row_id and r.batch_id=l.batch_id
    where t.target_kind='manufacturer_profile' and t.target_id=${scope.profileId} and t.organization_id=${scope.organizationId}
    order by r.excel_row_number`)
  ).rows;
  let region: RegionOutcome;
  let regionCode: RegionCode | null = null;
  let regionId: string | null = null;
  if (!main || main.sites > 0) region = 'has_site';
  else {
    const decision = decideRegion(
      workbook.map((w) => w.region),
      main.legalAddress,
    );
    if (decision.state !== 'matched') region = decision.state;
    else if (!refs.regions.has(decision.code)) region = 'not_in_dictionary';
    else {
      region = decision.source;
      regionCode = decision.code;
      regionId = refs.regions.get(decision.code)!;
    }
  }
  const rows = (
    await tx.execute<{
      identityId: string;
      typed: boolean;
      group: string | null;
      type: string | null;
      sourced: boolean;
    }>(sql`
    select p.identity_id as "identityId",p.commodity_type_id is not null as typed,src.group,src.type,src.row_id is not null as sourced
    from product_line p
    left join lateral (
      select r.id as row_id,${cell('F')} as "group",${cell('E')} as type
      from import_target t
      join import_source_link l on l.target_id=t.id and l.batch_id=t.batch_id
      join import_row r on r.id=l.row_id and r.batch_id=l.batch_id
      where t.target_kind='product_line_identity' and t.target_id=p.identity_id and t.organization_id=p.organization_id) src on true
    where p.section_revision_id=${revisions.products} and p.organization_id=${scope.organizationId}
    order by p.position_in_list,p.identity_id`)
  ).rows;
  const byLine = new Map<string, typeof rows>();
  for (const row of rows) byLine.set(row.identityId, [...(byLine.get(row.identityId) ?? []), row]);
  const lines: Enrichment['lines'] = [];
  const changes: LineChange[] = [];
  for (const [identityId, source] of byLine) {
    if (source[0]!.typed) {
      lines.push({ outcome: 'already_typed', group: null });
      continue;
    }
    if (!source.some((s) => s.sourced)) {
      lines.push({ outcome: 'no_source_row', group: null });
      continue;
    }
    const groups = new Set(source.map((s) => commodityGroupOf(s.group)));
    if (groups.size > 1) {
      lines.push({ outcome: 'group_conflict', group: null });
      continue;
    }
    const [group] = groups;
    if (!group) {
      lines.push({ outcome: 'no_group', group: null });
      continue;
    }
    const names = new Set(source.map((s) => comparableTypeName(s.type)));
    const [name] = names;
    // The workbook's own types (workbook-commodity-types.ts), once loaded, are found by any of their spellings.
    const workbook = names.size === 1 ? workbookTypeCode(group, source[0]!.type) : null;
    const existing =
      names.size === 1 && name
        ? refs.types.filter((t) => t.group === group && (comparableTypeName(t.en) === name || t.code === workbook))
        : [];
    if (existing.length === 1) {
      changes.push({ identityId, group, typeId: existing[0]!.id, existing: true });
      lines.push({ outcome: 'existing_type', group });
    } else if (refs.provisional.has(group) || !resolveProvisional) {
      // In plan the provisional type may not be loaded yet: apply loads it before the first profile.
      changes.push({ identityId, group, typeId: refs.provisional.get(group) ?? null, existing: false });
      lines.push({ outcome: 'provisional_type', group });
    } else lines.push({ outcome: 'type_unavailable', group: null });
  }
  return { region, regionCode, regionId, lines, changes };
}

const hasChanges = (e: Enrichment) => e.regionId !== null || e.changes.length > 0;

/** Revert, исправление или повторная публикация не прошли: профиль откатывается целиком и остаётся опубликованным как был. */
export class Refused extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

/** Пишет исправление в рабочие редакции, созданные revert: площадка с регионом и типы позиций. */
async function writeEnrichment(tx: Database, scope: Scope, enrichment: Enrichment) {
  const working = (
    await tx.execute<{ kind: string; revisionId: string }>(sql`
    select s.kind,s.working_revision_id as "revisionId" from profile_section s
    join section_revision r on r.id=s.working_revision_id and r.organization_id=s.organization_id and r.state='working' and r.author_id is null
    where s.profile_id=${scope.profileId} and s.organization_id=${scope.organizationId} and s.kind in ('main_information','products')`)
  ).rows;
  const revision = (kind: string) => {
    const found = working.find((w) => w.kind === kind)?.revisionId;
    if (!found) throw new Refused('draft_changed');
    return found;
  };
  if (enrichment.regionId) {
    const main = (
      await tx.execute<{ id: string; sites: number }>(sql`
      select m.id,(select count(*)::int from production_site s where s.main_information_id=m.id) as sites
      from main_information m where m.section_revision_id=${revision('main_information')} and m.organization_id=${scope.organizationId}`)
    ).rows[0];
    // A system draft written after the publication (source refresh) stays the draft; one with sites is not guessed into.
    if (!main || main.sites > 0) throw new Refused('draft_changed');
    const identity = (
      await tx.execute<{ id: string }>(sql`insert into production_site_identity(profile_id,organization_id)
        values(${scope.profileId},${scope.organizationId}) returning id`)
    ).rows[0]!.id;
    // Region only: the workbook address is not a confirmed production address (row plans, column J).
    await tx.execute(sql`insert into production_site(main_information_id,organization_id,identity_id,address,city,region_id,position_in_list)
      values(${main.id},${scope.organizationId},${identity},null,null,${enrichment.regionId},0)`);
    await tx.execute(sql`insert into main_site_ownership(main_information_id,organization_id,identity_id,address_owner,city_owner,region_owner,deleted)
      values(${main.id},${scope.organizationId},${identity},'unclaimed','unclaimed','legacy_unknown',false)`);
  }
  for (const change of enrichment.changes) {
    if (!change.typeId) throw new Refused('type_unavailable');
    const updated = await tx.execute(sql`update product_line set commodity_type_id=${change.typeId}
      where section_revision_id=${revision('products')} and organization_id=${scope.organizationId}
        and identity_id=${change.identityId} and commodity_type_id is null`);
    if (updated.rowCount !== 1) throw new Refused('draft_changed');
  }
}

type Totals = {
  region: Counts<RegionOutcome>;
  byRegion: Record<string, number>;
  lines: Counts<LineOutcome>;
  byGroup: Counts<GroupCode>;
};
const totals = (): Totals => ({
  region: zero(REGION_OUTCOMES),
  byRegion: {},
  lines: zero(LINE_OUTCOMES),
  byGroup: zero(COMMODITY_GROUP_CODES),
});
function count(t: Totals, e: Enrichment) {
  add(t.region, e.region);
  if (e.regionCode) add(t.byRegion, e.regionCode);
  for (const line of e.lines) {
    add(t.lines, line.outcome);
    if (line.group) add(t.byGroup, line.group);
  }
}
const sortedRegions = (byRegion: Totals['byRegion']) =>
  Object.fromEntries(REGION_CODES.flatMap((code) => (byRegion[code] ? [[code, byRegion[code]]] : [])));
export const revisionsOf = (marker: { revisions: Record<string, string> }) => ({
  main: marker.revisions.main_information!,
  products: marker.revisions.products!,
});

export const activeMarkers = async (db: Database) =>
  (
    await db.execute<{ id: string }>(sql`
    select t.id from test_publication t join manufacturer_profile p on p.id=t.profile_id and p.organization_id=t.organization_id
    where t.reverted_at is null and p.source='migration' and p.migrated order by t.profile_id`)
  ).rows;

export interface ImportEnrichmentPlan {
  mode: 'plan';
  /** Профили с действующей тестовой публикацией. */
  testPublished: number;
  /** Изменены людьми после тестовой публикации: не трогаются. */
  kept: Counts<KeepReason>;
  toEnrich: number;
  /** Нечего добавить: регион и группы уже есть или не определяются. */
  unchanged: number;
  /** Регион профиля: из книги, из адреса Adata, неоднозначно, неизвестно, кода нет в справочнике, площадка уже есть. */
  region: Counts<RegionOutcome>;
  /** Профили, которые получат регион, по кодам справочника. */
  byRegion: Record<string, number>;
  /** Позиции продукции: получат существующий или временный тип, без группы в источнике и т. д. */
  productLines: Counts<LineOutcome>;
  /** Позиции, которые получат группу, по группам. */
  byGroup: Counts<GroupCode>;
  /** Временные типы «Прочее (группа X)»: уже в справочнике и будут добавлены. */
  provisionalTypes: { present: number; toAdd: number };
}

export async function planImportEnrichment(pool: pg.Pool): Promise<ImportEnrichmentPlan> {
  const db = database(pool);
  const t = totals();
  const plan: ImportEnrichmentPlan = {
    mode: 'plan',
    testPublished: 0,
    kept: zero(KEEP_REASONS),
    toEnrich: 0,
    unchanged: 0,
    region: t.region,
    byRegion: {},
    productLines: t.lines,
    byGroup: t.byGroup,
    provisionalTypes: { present: 0, toAdd: 0 },
  };
  let needsProvisional = false;
  await db.transaction(
    async (tx) => {
      const refs = await references(tx);
      plan.provisionalTypes.present = refs.provisional.size;
      const markers = await activeMarkers(tx);
      plan.testPublished = markers.length;
      for (const { id } of markers) {
        const state = await markerState(tx, id, false);
        if (!state) continue;
        if (state.keep) {
          add(plan.kept, state.keep);
          continue;
        }
        const e = await enrichmentFor(tx, state.scope, revisionsOf(state.marker), refs, false);
        count(t, e);
        if (e.changes.some((c) => !c.existing)) needsProvisional = true;
        if (hasChanges(e)) plan.toEnrich++;
        else plan.unchanged++;
      }
    },
    { accessMode: 'read only' },
  );
  plan.byRegion = sortedRegions(t.byRegion);
  plan.provisionalTypes.toAdd = needsProvisional ? COMMODITY_GROUP_CODES.length - plan.provisionalTypes.present : 0;
  return plan;
}

export interface ImportEnrichmentApply {
  mode: 'apply';
  runId: string;
  testPublished: number;
  kept: Counts<KeepReason>;
  enriched: number;
  unchanged: number;
  region: Counts<RegionOutcome>;
  byRegion: Record<string, number>;
  productLines: Counts<LineOutcome>;
  byGroup: Counts<GroupCode>;
  /** Сколько временных типов добавлено в справочник в этом запуске. */
  provisionalTypesAdded: number;
  /** Исправленные профили, видимые оператору и наблюдателю после повторной публикации (OPR-01). */
  catalogVisible: number;
  /** Повторная публикация или revert отказали: профиль не изменён. */
  /** Причины — SkipReason повторной публикации, KeepReason или not_published revert, draft_changed, type_unavailable. */
  refused: Record<string, number>;
  failed: Record<string, number>;
}

export async function applyImportEnrichment(pool: pg.Pool): Promise<ImportEnrichmentApply> {
  const db = database(pool);
  const audit = new AuditService(db);
  const runId = randomUUID();
  const t = totals();
  const result: ImportEnrichmentApply = {
    mode: 'apply',
    runId,
    testPublished: 0,
    kept: zero(KEEP_REASONS),
    enriched: 0,
    unchanged: 0,
    region: t.region,
    byRegion: {},
    productLines: t.lines,
    byGroup: t.byGroup,
    provisionalTypesAdded: 0,
    catalogVisible: 0,
    refused: {},
    failed: {},
  };
  const markers = await activeMarkers(db);
  result.testPublished = markers.length;
  // The provisional types are loaded once, before any profile, and only if some line needs one (idempotent loader).
  let refs = await db.transaction((tx) => references(tx));
  if (refs.provisional.size < COMMODITY_GROUP_CODES.length) {
    let needed = false;
    for (const { id } of markers) {
      const state = await db.transaction((tx) => markerState(tx, id, false), { accessMode: 'read only' });
      if (!state || state.keep) continue;
      const e = await db.transaction((tx) => enrichmentFor(tx, state.scope, revisionsOf(state.marker), refs, false), {
        accessMode: 'read only',
      });
      if (e.changes.some((c) => !c.existing)) {
        needed = true;
        break;
      }
    }
    if (needed) {
      result.provisionalTypesAdded = (await loadReferenceFile(db, PROVISIONAL_COMMODITY_TYPES, 'provisional')).inserted;
      refs = await db.transaction((tx) => references(tx));
    }
  }
  for (const { id } of markers) {
    try {
      const done = await db
        .transaction(async (tx) => {
          await tx.execute(sql`set local lock_timeout = '5s'`);
          const state = await markerState(tx, id, true);
          if (!state) return { outcome: 'gone' as const };
          if (state.keep) return { outcome: 'kept' as const, keep: state.keep };
          const e = await enrichmentFor(tx, state.scope, revisionsOf(state.marker), refs, true);
          if (!hasChanges(e)) return { outcome: 'unchanged' as const, e };
          const reverted = await revertOne(tx, id, runId, audit);
          if (reverted.outcome !== 'reverted') throw new Refused(reverted.outcome);
          await writeEnrichment(tx, state.scope, e);
          const published = await publishOne(tx, state.scope, runId, audit);
          if (published.outcome !== 'published') throw new Refused(published.outcome);
          return { outcome: 'enriched' as const, e, visible: published.visible === true };
        })
        .catch((error: unknown) => {
          if (error instanceof Refused) return { outcome: 'refused' as const, reason: error.reason };
          throw error;
        });
      if (done.outcome === 'kept') add(result.kept, done.keep);
      else if (done.outcome === 'refused') add(result.refused, done.reason);
      else if (done.outcome === 'unchanged') {
        result.unchanged++;
        count(t, done.e);
      } else if (done.outcome === 'enriched') {
        result.enriched++;
        count(t, done.e);
        if (done.visible) result.catalogVisible++;
      }
    } catch (error) {
      // Only SQLSTATE: a database message could quote profile data.
      add(result.failed, sqlState(error));
    }
  }
  result.byRegion = sortedRegions(t.byRegion);
  const { mode: _mode, runId: _run, ...numbers } = result;
  await audit.record({
    action: IMPORT_ENRICHMENT_ACTION,
    objectType: TEST_PUBLICATION_OBJECT,
    objectId: runId,
    outcome: Object.keys(result.failed).length ? 'failed' : 'ok',
    diff: { note: IMPORT_ENRICHMENT_NOTE, decision: TEST_PUBLICATION_DECISION, ...numbers },
  });
  return result;
}
