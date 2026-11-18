import { describe,expect,it } from 'vitest';
import { LPS_OPERATOR_SORT_COLUMNS,lpsOperatorEntrySchema,lpsOperatorQuerySchema,lpsOperatorDashboardQuerySchema,lpsOperatorDashboardSchema } from '../src/lps-operator.js';
const id='00000000-0000-4000-8000-000000000001';
const ref={id,code:'A',names:{en:'Alpha',ru:'Альфа',kk:'Альфа'}};
const entry={id,company:{id,name:'Fixture'},scopeDescription:'Pump',status:ref,commodityGroups:[ref],regions:[],plannedLaunch:'Q4 2027 / Q1 2028',lastUpdatedOn:null};
describe('LPS-09 approved compact transport',()=>{
  it('has exactly seven fields plus stable entry and allowed entity IDs',()=>{
    expect(lpsOperatorEntrySchema.parse(entry)).toEqual(entry);
    for(const field of ['rowNumber','contacts','countries','commodityTypes','sourceType','comment','investmentUsd','newJobs','createdAt','updatedAt','author','cities'])
      expect(lpsOperatorEntrySchema.safeParse({...entry,[field]:'hidden'}).success).toBe(false);
    expect(lpsOperatorEntrySchema.safeParse({...entry,company:{...entry.company,countries:[]}}).success).toBe(false);
    expect(lpsOperatorEntrySchema.safeParse({...entry,status:{...ref,retiredAt:null}}).success).toBe(false);
  });
  it('deduplicates filter alternatives, keeps AND dimensions and accepts Unknown',()=>{
    const query=lpsOperatorQuerySchema.parse({regionIds:[id,'unknown',id],statusIds:id});
    expect(query.regionIds).toEqual([id,'unknown']);expect(query.statusIds).toEqual([id]);
    expect(lpsOperatorQuerySchema.safeParse({lastUpdatedFrom:'2026-11-17',lastUpdatedTo:'2026-11-16'}).success).toBe(false);
    expect(lpsOperatorEntrySchema.safeParse({...entry,regions:[ref,ref]}).success).toBe(false);
  });
  it('current status is required while only regions/groups may have an Unknown bucket',()=>{
    const value={totalEntries:1,totalCompanies:1,statuses:[{reference:ref,count:1}],regions:[{reference:null,count:1}],commodityGroups:[{reference:null,count:1}]};
    expect(lpsOperatorDashboardSchema.parse(value)).toEqual(value);expect(lpsOperatorDashboardSchema.safeParse({...value,statuses:[{reference:null,count:1}]}).success).toBe(false);
  });
  it.each(LPS_OPERATOR_SORT_COLUMNS)('supports approved sort %s',sort=>expect(lpsOperatorQuerySchema.parse({sort}).sort).toBe(sort));
  it.each(['sourceTypeIds','countryIds','commodityTypeIds','cities','comment','investmentUsd','emails','updatedAt','rowNumber'])('rejects copied hidden filter %s',key=>{
    expect(lpsOperatorQuerySchema.safeParse({[key]:id}).success).toBe(false);
    expect(lpsOperatorDashboardQuerySchema.safeParse({[key]:id}).success).toBe(false);
    expect(lpsOperatorQuerySchema.safeParse({sort:key}).success).toBe(false);
  });
});
