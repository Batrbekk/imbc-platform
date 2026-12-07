import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import { createExportSubscriptionSchema, catalogFilterFields, exportSubscriptionSchema, portalExportHistoryQuerySchema, portalExportJobSchema,
  portalOnDemandExportSchema, portalSubscriptionEditSchema, portalSubscriptionViewSchema } from '../src/index.js';

const uuid = '00000000-0000-4000-8000-000000000001';
const scope = { expectedAccountId: uuid, expectedOrganizationId: uuid };
const settings = { ...scope, name: 'Selection', format: 'csv', period: 'weekly', operationId: uuid,
  filters: { group: ['A'], tnved: '0012' }, expectedVersion: 1 };
describe('OP-06 ownership, concurrency and immutable export receipts', () => {
  it('requires a version on edit and does not accept a replacement for the saved match rule', () => {
    expect(portalSubscriptionEditSchema.parse(settings).filters.tnved).toBe('0012');
    expect(portalSubscriptionEditSchema.safeParse({ ...settings, expectedVersion: undefined }).success).toBe(false);
    expect(portalSubscriptionEditSchema.safeParse({ ...settings, groupAndType: 'same-product' }).success).toBe(false);
    // P1-07: the saved selection is the catalogue search; only IMBC staff filters stay out of a subscription.
    expect(portalSubscriptionEditSchema.parse({ ...settings, filters: { productTier3:true, tier:['tier_3'], adata:'yes', agarYear:2026, agarStatus:'ceased' } }).filters)
      .toEqual({ productTier3:true, tier:['tier_3'], adata:'yes', agarYear:2026, agarStatus:'ceased', sort:'name' });
    expect(portalSubscriptionEditSchema.safeParse({ ...settings, filters: { agarStatus:'ceased' } }).success).toBe(false);
    expect(portalSubscriptionEditSchema.safeParse({ ...settings, filters: { adata:'maybe' } }).success).toBe(false);
    for (const staff of [{ register:'unpublished' }, { profileStatus:['draft'] }])
      expect(portalSubscriptionEditSchema.safeParse({ ...settings, filters: staff }).success).toBe(false);
  });
  it.each([true,false])('current and strict legacy clients round-trip the same e-Ondiris selection (%s)',flag=>{
    const {register:_r,profileStatus:_p,dir:_d,page:_page,pageSize:_size,eondiris:_new,...previousSavedFields}=catalogFilterFields;
    const previousSaved=z.strictObject(previousSavedFields);
    const alias=flag?'yes':'no', fromNew={eondiris:alias}, fromOld={unifiedRegister:flag};
    const make=(filters:object)=>{const {expectedVersion:_v,...base}=settings;return createExportSubscriptionSchema.parse({...base,filters});};
    expect(previousSaved.safeParse(fromNew).success).toBe(false);
    const old=make(fromOld).filters,newer=make(fromNew).filters;
    expect([old,newer].map(f=>previousSaved.parse(f))).toEqual([old,old]);
    expect(newer).toEqual({sort:'name',unifiedRegister:flag});
    expect(portalSubscriptionEditSchema.parse({...settings,filters:previousSaved.parse(newer)}).filters).toEqual(newer);
    const once={...scope,operationId:uuid,name:'Once',format:'csv'};
    expect(portalOnDemandExportSchema.parse({...once,filters:fromNew}).filters).toEqual(newer);
    const filters={...fromOld,eondiris:flag?'no':'yes'}, {expectedVersion:_v,...base}=settings;
    expect(createExportSubscriptionSchema.safeParse({...base,filters}).success).toBe(false);
    expect(portalSubscriptionEditSchema.safeParse({...settings,filters}).success).toBe(false);
    expect(portalOnDemandExportSchema.safeParse({...once,filters}).success).toBe(false);
  });
  it('preserves strict legacy rows and adds the immutable rule only to the new view', () => {
    const row = { id:uuid, name:'Selection', format:'xlsx',period:'weekly',state:'active',filters:{sort:'name'},pauseReason:null,createdAt:'2026-11-27T12:00:00.000Z',nextRunAt:null };
    expect(exportSubscriptionSchema.safeParse(row).success).toBe(true);
    expect(exportSubscriptionSchema.safeParse({...row,version:1,groupAndType:'independent'}).success).toBe(false);
    expect(portalSubscriptionViewSchema.parse({...row,version:1,groupAndType:'independent'}).groupAndType).toBe('independent');
  });
  it('preserves additional allowed one-off selection and rejects a file id on a failed job', () => {
    expect(portalOnDemandExportSchema.parse({...scope,operationId:uuid,name:'Selection',format:'csv',filters:{productTier3:true}}).filters.productTier3).toBe(true);
    expect(portalOnDemandExportSchema.parse({...scope,operationId:uuid,name:'Selection',format:'csv',filters:{adata:'no'}}).filters.adata).toBe('no');
    const job = {id:uuid,name:'Selection',source:'once',format:'csv',state:'failed',createdAt:'2026-11-27T12:00:00.000Z',filters:{sort:'name'},rowCount:null,fileId:null,expiresAt:null};
    expect(portalExportJobSchema.safeParse(job).success).toBe(true);
    expect(portalExportJobSchema.safeParse({...job,fileId:uuid}).success).toBe(false);
    expect(portalExportHistoryQuerySchema.safeParse({...scope,from:'2026-11-29',to:'2026-11-28'}).success).toBe(false);
  });
});
