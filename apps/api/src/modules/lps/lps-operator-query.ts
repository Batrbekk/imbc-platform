import type { LpsOperatorFilters, LpsOperatorQuery, LpsOperatorReference, LpsProjectOverviewQuery, LpsProjectQuery } from '@imbc/contracts';
import { sql, type SQL } from 'drizzle-orm';
import type { Database } from '../../database/database.module.js';

const join = (values: SQL[], separator: SQL, empty: SQL) => values.length ? sql.join(values, separator) : empty;
const actualIds = (values: string[]) => values.filter(value => value !== 'unknown');
const label = (entry: SQL, locale: string) => sql`coalesce(
  (select name from dictionary_entry_translation where dictionary_entry_id=${entry} and language=${locale}::locale),
  (select name from dictionary_entry_translation where dictionary_entry_id=${entry} and language='kk'),
  (select name from dictionary_entry_translation where dictionary_entry_id=${entry} and language='ru'),
  (select name from dictionary_entry_translation where dictionary_entry_id=${entry} and language='en'))`;
const key = (entry: SQL, locale: string) => sql`row(${entry}.sort_order,coalesce(${label(sql`${entry}.id`, locale)},${entry}.code),${entry}.code,${entry}.id)`;

/** Legacy entries expose the seven LPS-09 fields. The projects projection also filters by potential and commodity type (28.11 design). */
export function lpsOperatorWhere(filters: LpsOperatorFilters & Partial<LpsProjectOverviewQuery>) {
  const values = [sql`e.deleted_at is null`, sql`c.deleted_at is null`];
  if (filters.q) {
    const pattern = `%${filters.q.replace(/[\\%_]/g, '\\$&')}%`;
    values.push(sql`(c.name ilike ${pattern} or e.scope_description ilike ${pattern})`);
  }
  if (filters.statusIds.length) values.push(sql`e.status_id=any(${sql.param(filters.statusIds)}::uuid[])`);
  if (filters.lastUpdatedFrom) values.push(sql`e.last_updated_on >= ${filters.lastUpdatedFrom}::date`);
  if (filters.lastUpdatedTo) values.push(sql`e.last_updated_on <= ${filters.lastUpdatedTo}::date`);
  if (filters.commodityGroupIds.length) {
    const alternatives = [sql`exists(select 1 from lps_entry_commodity ec join dictionary_entry dt on dt.id=ec.commodity_type_id
      where ec.lps_entry_id=e.id and dt.parent_entry_id=any(${sql.param(actualIds(filters.commodityGroupIds))}::uuid[]))`];
    if (filters.commodityGroupIds.includes('unknown')) alternatives.push(sql`not exists(select 1 from lps_entry_commodity ec
      join dictionary_entry dt on dt.id=ec.commodity_type_id where ec.lps_entry_id=e.id and dt.parent_entry_id is not null)`);
    values.push(sql`(${join(alternatives, sql` or `, sql`false`)})`);
  }
  if (filters.potentials?.length) values.push(sql`e.localization_potential=any(${sql.param(filters.potentials)}::text[])`);
  if (filters.commodityTypeIds?.length) {
    const alternatives = [sql`exists(select 1 from lps_entry_commodity ec where ec.lps_entry_id=e.id and ec.commodity_type_id=any(${sql.param(actualIds(filters.commodityTypeIds))}::uuid[]))`];
    if (filters.commodityTypeIds.includes('unknown')) alternatives.push(sql`not exists(select 1 from lps_entry_commodity ec where ec.lps_entry_id=e.id)`);
    values.push(sql`(${join(alternatives, sql` or `, sql`false`)})`);
  }
  if (filters.regionIds.length) {
    const alternatives = [sql`exists(select 1 from lps_location l where l.lps_entry_id=e.id and l.region_id=any(${sql.param(actualIds(filters.regionIds))}::uuid[]))`];
    if (filters.regionIds.includes('unknown')) alternatives.push(sql`not exists(select 1 from lps_location l where l.lps_entry_id=e.id and l.region_id is not null)`);
    values.push(sql`(${join(alternatives, sql` or `, sql`false`)})`);
  }
  return join(values, sql` and `, sql`true`);
}
export function lpsOperatorOrder(query: LpsOperatorQuery | LpsProjectQuery): SQL {
  const dir = query.direction === 'asc' ? sql`asc` : sql`desc`;
  if (query.sort === 'plannedLaunch') {
    const lo = sql`case when e.planned_launch ~ '^[0-9]{4}$' then e.planned_launch::int*4
      when e.planned_launch like 'Q%' then substring(e.planned_launch from 4 for 4)::int*4+substring(e.planned_launch from 2 for 1)::int-1 end`;
    const hi = sql`case when e.planned_launch ~ '^[0-9]{4}$' then e.planned_launch::int*4+3
      when e.planned_launch like '% / %' then substring(e.planned_launch from 14 for 4)::int*4+substring(e.planned_launch from 12 for 1)::int-1
      when e.planned_launch like 'Q%' then ${lo} end`;
    return sql`case when e.planned_launch is null then 2 when e.planned_launch='TBD' then 1 else 0 end asc,${lo} ${dir},${hi} ${dir},e.id asc`;
  }
  if (query.sort === 'company') return sql`c.name ${dir},e.id asc`;
  if (query.sort === 'scopeDescription') return sql`e.scope_description ${dir},e.id asc`;
  if (query.sort === 'lastUpdatedOn') return sql`e.last_updated_on ${dir} nulls last,e.id asc`;
  if (query.sort === 'potential') return sql`case e.localization_potential when 'low' then 1 when 'medium' then 2 when 'high' then 3 else null end ${dir} nulls last,e.id asc`;
  if (query.sort === 'status') return sql`(select ${key(sql`d`, query.locale)} from dictionary_entry d where d.id=e.status_id) ${dir},e.id asc`;
  const relation = query.sort === 'commodityGroups'
    ? sql`dictionary_entry d where d.id in(select dt.parent_entry_id from lps_entry_commodity ec join dictionary_entry dt on dt.id=ec.commodity_type_id where ec.lps_entry_id=e.id)`
    : query.sort === 'commodityTypes'
      ? sql`dictionary_entry d where d.id in(select ec.commodity_type_id from lps_entry_commodity ec where ec.lps_entry_id=e.id)`
      : sql`dictionary_entry d where d.id in(select l.region_id from lps_location l where l.lps_entry_id=e.id and l.region_id is not null)`;
  const ordered = sql`array(select ${key(sql`d`, query.locale)} from ${relation}
    order by d.sort_order,coalesce(${label(sql`d.id`, query.locale)},d.code),d.code,d.id)`;
  return sql`cardinality(${ordered})=0 asc,${ordered} ${dir},e.id asc`;
}
export async function lpsOperatorPage(tx: Database, query: LpsOperatorQuery | LpsProjectQuery) {
  const where = lpsOperatorWhere(query);
  const total = await tx.execute<{ count: number }>(sql`select count(*)::int count from lps_entry e join lps_company c on c.id=e.lps_company_id where ${where}`);
  const rows = await tx.execute<{ id: string }>(sql`select e.id from lps_entry e join lps_company c on c.id=e.lps_company_id
    where ${where} order by ${lpsOperatorOrder(query)} limit ${query.limit} offset ${query.offset}`);
  return { total: total.rows[0]!.count, ids: rows.rows.map(row => row.id) };
}
export async function lpsOperatorReferences(tx: Database, ids: string[], locale: string) {
  const result = new Map<string, LpsOperatorReference & {referenceOrder:number}>();
  for (let start = 0; start < ids.length; start += 1000) {
    const batch=ids.slice(start,start+1000);
    // Rank within each referenced dictionary using the same database collation/key as
    // lpsOperatorOrder. A full dictionary partition keeps ranks comparable across batches.
    const rows = await tx.execute<LpsOperatorReference & {referenceOrder:number}>(sql`
      with ordered as(
        select d.id,d.code,(row_number() over(partition by d.dictionary_id order by
          d.sort_order,coalesce(${label(sql`d.id`,locale)},d.code),d.code,d.id))::int "referenceOrder",
          json_build_object('en',(select name from dictionary_entry_translation where dictionary_entry_id=d.id and language='en'),
            'ru',(select name from dictionary_entry_translation where dictionary_entry_id=d.id and language='ru'),
            'kk',(select name from dictionary_entry_translation where dictionary_entry_id=d.id and language='kk')) names
        from dictionary_entry d where d.dictionary_id in(
          select distinct dictionary_id from dictionary_entry where id=any(${sql.param(batch)}::uuid[])))
      select * from ordered where id=any(${sql.param(batch)}::uuid[])`);
    for (const row of rows.rows) result.set(row.id,row);
  }
  return result;
}
/** One count per entry/bucket, deduplication independent of hidden city/type/location ordering. */
export async function lpsOperatorCounts(tx: Database, filters: LpsOperatorFilters & Partial<LpsProjectOverviewQuery>) {
  const regionFilter=filters.regionIds.length?sql`and l.region_id=any(${sql.param(actualIds(filters.regionIds))}::uuid[])`:sql``;
  const groupFilter=filters.commodityGroupIds.length?sql`and dt.parent_entry_id=any(${sql.param(actualIds(filters.commodityGroupIds))}::uuid[])`:sql``;
  return (await tx.execute<{ kind: 'total' | 'company' | 'status' | 'group' | 'region'; id: string | null; count: number }>(sql`
    with matched as(select e.id,e.lps_company_id,e.status_id from lps_entry e join lps_company c on c.id=e.lps_company_id where ${lpsOperatorWhere(filters)}),
    regions as(select distinct m.id,l.region_id from matched m join lps_location l on l.lps_entry_id=m.id where l.region_id is not null ${regionFilter}),
    groups as(select distinct m.id,dt.parent_entry_id from matched m join lps_entry_commodity ec on ec.lps_entry_id=m.id
      join dictionary_entry dt on dt.id=ec.commodity_type_id where dt.parent_entry_id is not null ${groupFilter})
    select 'total' kind,null::uuid id,count(*)::int count from matched
    union all select 'company',null::uuid,count(distinct lps_company_id)::int from matched
    union all select 'status',status_id,count(*)::int from matched group by status_id
    union all select 'region',region_id,count(distinct id)::int from regions group by region_id
    union all select 'region',null::uuid,count(*)::int from matched m where not exists(select 1 from regions r where r.id=m.id) having count(*)>0
    union all select 'group',parent_entry_id,count(distinct id)::int from groups group by parent_entry_id
    union all select 'group',null::uuid,count(*)::int from matched m where not exists(select 1 from groups g where g.id=m.id) having count(*)>0
  `)).rows;
}

/** Internal order is never included in the seven-field public metadata. */
export const publicOperatorReference = ({referenceOrder:_,...reference}:LpsOperatorReference & {referenceOrder:number}):LpsOperatorReference => reference;
