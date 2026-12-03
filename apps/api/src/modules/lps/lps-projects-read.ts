import { LPS_STAFF_ROLES, lpsProjectDetailsSchema, lpsProjectSchema, type LpsPotential, type LpsProject, type LpsProjectDetails, type LpsProjectOverviewQuery, type LpsReferenceBase } from '@imbc/contracts';
import { readLpsEntries } from './lps-read.js';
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

export async function readLpsProjectOverview(tx: Database, query: LpsProjectOverviewQuery) {
  // Chart keeps all stages and all potential segments available while it narrows on search, types and region.
  const filters = { ...query, statusIds: [], potentials: [] };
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
      where ${lpsOperatorWhere({ ...filters, commodityTypeIds: [] })}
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

/**
 * Portfolio figures of the «Инвестиции, USD» and «Новые рабочие места» tiles: sums over exactly the projects the list
 * shows for the same query (all filters, as the «Всего» tile). Financial fields of a project are part of the full LPS
 * record, so only its readers get them: IMBC staff (LPS_STAFF_ROLES) and, by the owner decision 30.11.2026 (delta v1.4,
 * instead of LPS-09 and roles-matrix 28.11 «Портфель»), the operator. The observer reads its own open projection without
 * them; by the owner decision 03.12.2026 it gets only these two totals, computed in `LpsObserverProjectsService.overview`
 * over its projection. Projects without a value are not counted; `null` means no project of the selection has it.
 */
export const LPS_FULL_RECORD_READERS: readonly string[] = [...LPS_STAFF_ROLES, 'operator'];
export async function readLpsPortfolio(tx: Database, query: LpsProjectOverviewQuery, reader: string) {
  if (!LPS_FULL_RECORD_READERS.includes(reader)) return undefined;
  const { rows: [row] } = await tx.execute<{ investmentUsd: string | null; newJobs: string | null }>(sql`
    select sum(e.investment_usd)::text "investmentUsd", sum(e.new_jobs)::text "newJobs"
    from lps_entry e join lps_company c on c.id = e.lps_company_id
    where ${lpsOperatorWhere(query)}
  `);
  return { investmentUsd: row?.investmentUsd ?? null, newJobs: row?.newJobs === null || row?.newJobs === undefined ? null : Number(row.newJobs) };
}

const operatorRef = (r: LpsReferenceBase) => ({ id: r.id, code: r.code, names: r.names });
/**
 * The operator's project card (owner decision 30.11.2026, delta v1.4, instead of LPS-09): every field of the record,
 * read by the same graph reader as the IMBC staff, without the authoring metadata and the internal profile link.
 */
export async function readLpsProjectDetails(tx: Database, id: string, locale: string): Promise<LpsProjectDetails | undefined> {
  const row = (await readLpsEntries(tx, [id], locale)).get(id);
  if (!row) return undefined;
  return lpsProjectDetailsSchema.parse({
    sourceType: operatorRef(row.sourceType),
    countries: row.company.countries.map(operatorRef),
    locations: row.locations.map(l => ({ city: l.city, region: l.region ? operatorRef(l.region) : null })),
    investmentUsd: row.investmentUsd,
    newJobs: row.newJobs,
    contacts: row.contacts.map(({ fullName, roleTitle, emails, phones }) => ({ fullName, roleTitle, emails, phones })),
    comment: row.comment,
  });
}
