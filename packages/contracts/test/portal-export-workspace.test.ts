import { describe, expect, it } from 'vitest';
import { exportSubscriptionSchema, portalExportHistoryQuerySchema, portalExportJobSchema,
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
    expect(portalSubscriptionEditSchema.safeParse({ ...settings, filters: { productTier3:true } }).success).toBe(false);
  });
  it('preserves strict legacy rows and adds the immutable rule only to the new view', () => {
    const row = { id:uuid, name:'Selection', format:'xlsx',period:'weekly',state:'active',filters:{sort:'name'},pauseReason:null,createdAt:'2026-11-27T12:00:00.000Z',nextRunAt:null };
    expect(exportSubscriptionSchema.safeParse(row).success).toBe(true);
    expect(exportSubscriptionSchema.safeParse({...row,version:1,groupAndType:'independent'}).success).toBe(false);
    expect(portalSubscriptionViewSchema.parse({...row,version:1,groupAndType:'independent'}).groupAndType).toBe('independent');
  });
  it('preserves additional allowed one-off selection and rejects a file id on a failed job', () => {
    expect(portalOnDemandExportSchema.parse({...scope,operationId:uuid,name:'Selection',format:'csv',filters:{productTier3:true}}).filters.productTier3).toBe(true);
    const job = {id:uuid,name:'Selection',source:'once',format:'csv',state:'failed',createdAt:'2026-11-27T12:00:00.000Z',filters:{sort:'name'},rowCount:null,fileId:null,expiresAt:null};
    expect(portalExportJobSchema.safeParse(job).success).toBe(true);
    expect(portalExportJobSchema.safeParse({...job,fileId:uuid}).success).toBe(false);
    expect(portalExportHistoryQuerySchema.safeParse({...scope,from:'2026-11-29',to:'2026-11-28'}).success).toBe(false);
  });
});
