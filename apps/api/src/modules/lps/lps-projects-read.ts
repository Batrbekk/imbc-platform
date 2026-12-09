import { lpsProjectSchema, type LpsPotential, type LpsProject, type LpsProjectOverviewQuery } from '@imbc/contracts';
import { sql } from 'drizzle-orm';
import type { Database } from '../../database/database.module.js';
import { lpsOperatorReferences, lpsOperatorWhere, publicOperatorReference } from './lps-operator-query.js';
import { readLpsOperatorEntries } from './lps-operator-read.js';

export async function readLpsProjects(tx: Database, ids: string[], locale: string, allowCatalog: boolean) {
  if (!ids.length) return new Map<string, LpsProject>();
  const legacy = await readLpsOperatorEntries(tx, ids, locale);
  const { rows: projects } = await tx.execute<{ id: string; potential: LpsPotential | null; manufacturerProfileId: string | null }>(sql`
    select e.id, e.localization_potential potential,
      case when ${allowCatalog} and v.profile_id is not null and catalog_projection_current(v.profile_id)
        then v.profile_id else null end "manufacturerProfileId"
    from lps_entry e left join catalog_visible v on v.profile_id = e.manufacturer_profile_id
    where e.id = any(${sql.param([...legacy.keys()])}::uuid[])
  `);
  const { rows: types } = await tx.execute<{ entryId: string; id: string }>(sql`
    select lps_entry_id "entryId", commodity_type_id id from lps_entry_commodity
    where lps_entry_id = any(${sql.param([...legacy.keys()])}::uuid[])
  `);
  const references = await lpsOperatorReferences(tx, [...new Set(types.map(type => type.id))], locale);
  const byEntry = new Map<string, string[]>();
  for (const type of types) {
    const ids = byEntry.get(type.entryId) ?? [];
    ids.push(type.id);
    byEntry.set(type.entryId, ids);
  }
  return new Map(projects.map(project => [project.id, lpsProjectSchema.parse({
    ...legacy.get(project.id),
    ...project,
    commodityTypes: (byEntry.get(project.id) ?? [])
      .map(id => references.get(id)!)
      .sort((a, b) => a.referenceOrder - b.referenceOrder).map(publicOperatorReference),
  })]));
}

export async function readLpsProjectOverview(tx: Database, query: LpsProjectOverviewQuery, selection: boolean) {
  // Chart keeps all stages and all potential segments available while it narrows on search, types and region.
  const filters = selection ? query : { ...query, statusIds: [], potentials: [] };
  const { rows: potentialByStatus } = await tx.execute<{ statusId: string; potential: LpsPotential | null; count: number }>(sql`
    select e.status_id "statusId", e.localization_potential potential, count(*)::int count
    from lps_entry e join lps_company c on c.id = e.lps_company_id
    where ${lpsOperatorWhere(filters)}
    group by e.status_id, e.localization_potential
    order by e.status_id, e.localization_potential nulls last
  `);
  const { rows: types } = await tx.execute<{ id: string | null; count: number }>(sql`
    with matched as (
      select e.id from lps_entry e join lps_company c on c.id=e.lps_company_id
      where ${lpsOperatorWhere(selection ? query : { ...filters, commodityTypeIds: [] })}
    )
    select ec.commodity_type_id id, count(*)::int count from matched m
    left join lps_entry_commodity ec on ec.lps_entry_id=m.id group by ec.commodity_type_id
  `);
  const refs = await lpsOperatorReferences(tx, types.flatMap(type=> type.id ? [type.id] : []), query.locale);
  types.sort((a,b)=>(a.id ? refs.get(a.id)!.referenceOrder : Infinity) - (b.id ? refs.get(b.id)!.referenceOrder : Infinity));
  return { potentialByStatus, commodityTypes: types.map(type => ({
    reference: type.id ? publicOperatorReference(refs.get(type.id)!) : null, count: type.count,
  })) };
}

