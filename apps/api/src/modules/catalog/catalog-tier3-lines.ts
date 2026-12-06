import { COMMODITY_GROUPS, type CatalogProductSummary, type CommodityGroup } from '@imbc/contracts';
import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import type { Database } from '../../database/database.module.js';

/**
 * A-01 (OBS-01, roles matrix, scenario 2; owner decision 06.12.2026): a reader without `tier.read_products` (the Observer)
 * gets the published profile without its Tier 3 product lines — no line, TN VED, KPVED, capacity, counter or action of
 * such a line, in the catalogue row, the profile, its mobile card, the PDF and the overview counts. The company itself,
 * its level and every other published fact stay. A Tier 3 line is the same current membership the Operator reads as
 * `tier3Products` (`catalog_tier3_product` confirmed by `agar_cdp_expected_tier3`, the overview's `hasCurrentTier3`).
 */
export const tier3LineSql = (profile: SQLWrapper, identity: SQLWrapper): SQL => sql`exists (
  select 1 from catalog_tier3_product hidden
  join lateral agar_cdp_expected_tier3(hidden.profile_id) expected on expected.product_line_identity_id=hidden.product_line_identity_id
  where hidden.profile_id=${profile} and hidden.product_line_identity_id::text=(${identity})::text)`;

/** A database of the previous release (NFR-06) may not have the membership yet: then nothing is Tier 3. */
export async function tier3LinesAvailable(tx: Database): Promise<boolean> {
  return (await tx.execute<{ available: boolean }>(sql`select to_regclass('public.catalog_tier3_product') is not null
    and to_regprocedure('public.agar_cdp_expected_tier3(uuid)') is not null as available`)).rows[0]?.available === true;
}

/** Current Tier 3 line identities of the given profiles. */
export async function tier3LinesOf(tx: Database, profileIds: readonly string[]): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  if (!profileIds.length || !(await tier3LinesAvailable(tx))) return out;
  const { rows } = await tx.execute<{ profileId: string; lineId: string }>(sql`
    select hidden.profile_id as "profileId",hidden.product_line_identity_id::text as "lineId" from catalog_tier3_product hidden
    join lateral agar_cdp_expected_tier3(hidden.profile_id) expected on expected.product_line_identity_id=hidden.product_line_identity_id
    where hidden.profile_id=any(${sql.param([...profileIds])}::uuid[])`);
  for (const row of rows) {
    const set = out.get(row.profileId) ?? new Set<string>();
    set.add(row.lineId);
    out.set(row.profileId, set);
  }
  return out;
}

/**
 * JSON lines of a projection card that the reader may see (SQL): the filters of such a reader (TN VED, KPVED, group, type)
 * look only at these lines, so a filter cannot reveal what the answer omits.
 */
export const visibleCardLines = (profile: SQLWrapper, card: SQLWrapper): SQL => sql`(select coalesce(jsonb_agg(line),'[]'::jsonb)
  from jsonb_array_elements(case when jsonb_typeof(${card} #> '{verifiedSections,products,lines}')='array' then ${card} #> '{verifiedSections,products,lines}' else '[]'::jsonb end) line
  where not ${tier3LineSql(profile, sql`line->>'identityId'`)})`;
/** Commodity types (`{id, code, group}`) referenced by the visible lines of a card. */
export const visibleCardTypes = (profile: SQLWrapper, card: SQLWrapper): SQL => sql`(select coalesce(jsonb_agg(kind),'[]'::jsonb)
  from jsonb_array_elements(case when jsonb_typeof(${card} #> '{verifiedSections,products,selectedReferences,commodityTypes}')='array'
    then ${card} #> '{verifiedSections,products,selectedReferences,commodityTypes}' else '[]'::jsonb end) kind
  where exists(select 1 from jsonb_array_elements(${visibleCardLines(profile, card)}) line where line->>'commodityTypeId'=kind->>'id'))`;
/** Commodity groups A–E of the visible lines (the same rule as the projection's `commodity_groups`). */
export const visibleCardGroups = (profile: SQLWrapper, card: SQLWrapper): SQL => sql`array(select distinct kind->'group'->>'code'
  from jsonb_array_elements(${visibleCardTypes(profile, card)}) kind
  where kind->'group'->>'code'=any(${sql.param([...COMMODITY_GROUPS])}::text[]) order by 1)`;

type Line = { identityId: string; commodityTypeId: string | null; tnVedCode: string | null; tnVedEntryId: string | null;
  kpved: { code: string; entryId: string | null }[]; capacityUnitId: string | null; nameRu: string | null; nameEn: string | null };
type Ref = { id: string };
type Kind = Ref & { code: string; names: { kk: string | null; ru: string | null; en: string | null }; group: { code: string } | null };
type Products<L extends Line> = { lines: L[]; selectedReferences: { commodityTypes: Kind[]; tnVed: Ref[]; kpved: Ref[]; units: Ref[] } };

/** The products section without the hidden lines and without dictionary references only those lines used. */
export function withoutLines<L extends Line, P extends Products<L>>(products: P, hidden: ReadonlySet<string>): P {
  if (!hidden.size) return products;
  const lines = products.lines.filter((line) => !hidden.has(line.identityId));
  const types = new Set(lines.flatMap((line) => line.commodityTypeId ?? []));
  const tnVed = new Set(lines.flatMap((line) => line.tnVedEntryId ?? []));
  const kpved = new Set(lines.flatMap((line) => line.kpved.flatMap((code) => code.entryId ?? [])));
  const units = new Set(lines.flatMap((line) => line.capacityUnitId ?? []));
  const refs = products.selectedReferences;
  return { ...products, lines, selectedReferences: { ...refs,
    commodityTypes: refs.commodityTypes.filter((ref) => types.has(ref.id)), tnVed: refs.tnVed.filter((ref) => tnVed.has(ref.id)),
    kpved: refs.kpved.filter((ref) => kpved.has(ref.id)), units: refs.units.filter((ref) => units.has(ref.id)) } };
}

const unique = <T,>(items: (T | null | undefined)[]) => [...new Set(items.filter((item): item is T => item !== null && item !== undefined && item !== ''))];
const isGroup = (value: string | undefined): value is CommodityGroup => COMMODITY_GROUPS.some((group) => group === value);

/** Row facts derived from product lines (the projection writer's rule, `catalog-projection.ts`), for the visible lines. */
export function lineFacts<L extends Line>(products: Products<L>) {
  return {
    commodityGroups: unique(products.selectedReferences.commodityTypes.map((kind) => kind.group?.code)).filter(isGroup).sort(),
    tnvedCodes: unique(products.lines.map((line) => line.tnVedCode)),
    mainTnved: products.lines.find((line) => line.tnVedCode?.trim())?.tnVedCode ?? null,
  };
}

/** `productSummary` of a catalogue row (OPR-06) from the visible lines: the counter never counts a hidden line. */
export function lineSummary<L extends Line>(products: Products<L>): CatalogProductSummary {
  const first = products.lines[0];
  const kind = first && products.selectedReferences.commodityTypes.find((ref) => ref.id === first.commodityTypeId);
  return { count: products.lines.length, first: first ? { nameRu: first.nameRu, nameEn: first.nameEn,
    commodityType: kind ? { code: kind.code, names: kind.names } : null } : null };
}
