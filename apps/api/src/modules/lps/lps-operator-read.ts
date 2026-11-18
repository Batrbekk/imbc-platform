import type { LpsOperatorEntry } from '@imbc/contracts';
import { sql } from 'drizzle-orm';
import type { Database } from '../../database/database.module.js';
import { lpsOperatorReferences,publicOperatorReference } from './lps-operator-query.js';

export async function readLpsOperatorEntries(tx: Database, ids: string[], locale: string) {
  const result = new Map<string,LpsOperatorEntry>();
  for (let start=0;start<ids.length;start+=1000) {
    const page=ids.slice(start,start+1000);
    const rows=await tx.execute<{ id:string; company:{id:string;name:string};scopeDescription:string; statusId:string; plannedLaunch:string|null;lastUpdatedOn:string|null }>(sql`
      select e.id,json_build_object('id',c.id,'name',c.name) company,e.scope_description "scopeDescription",e.status_id "statusId",e.planned_launch "plannedLaunch",e.last_updated_on::text "lastUpdatedOn"
      from lps_entry e join lps_company c on c.id=e.lps_company_id where e.id=any(${sql.param(page)}::uuid[]) and e.deleted_at is null and c.deleted_at is null`);
    const groups=await tx.execute<{ entryId:string;id:string }>(sql`select distinct ec.lps_entry_id "entryId",dt.parent_entry_id id from lps_entry_commodity ec
      join dictionary_entry dt on dt.id=ec.commodity_type_id where ec.lps_entry_id=any(${sql.param(page)}::uuid[]) and dt.parent_entry_id is not null`);
    const regions=await tx.execute<{ entryId:string;id:string }>(sql`select distinct lps_entry_id "entryId",region_id id from lps_location where lps_entry_id=any(${sql.param(page)}::uuid[]) and region_id is not null`);
    const refs=await lpsOperatorReferences(tx,[...new Set([...rows.rows.map(row=>row.statusId),...groups.rows.map(row=>row.id),...regions.rows.map(row=>row.id)])],locale);
    const grouped=(items:{entryId:string;id:string}[])=>{const byEntry=new Map<string,string[]>();for(const item of items){const values=byEntry.get(item.entryId)??[];values.push(item.id);byEntry.set(item.entryId,values);}return byEntry;};
    const groupIds=grouped(groups.rows),regionIds=grouped(regions.rows);
    const selected=(items:Map<string,string[]>,entry:string)=>(items.get(entry)??[]).map(id=>refs.get(id)!).sort((a,b)=>a.referenceOrder-b.referenceOrder).map(publicOperatorReference);
    for (const row of rows.rows) result.set(row.id,{id:row.id,company:row.company,scopeDescription:row.scopeDescription,status:publicOperatorReference(refs.get(row.statusId)!),plannedLaunch:row.plannedLaunch,lastUpdatedOn:row.lastUpdatedOn,
      commodityGroups:selected(groupIds,row.id),regions:selected(regionIds,row.id)});
  }
  return result;
}
