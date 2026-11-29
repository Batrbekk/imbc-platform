import { describe, it, expect } from 'vitest';
import { smeAgarDecisionInputSchema, smeAgarFieldSchema } from '../src/sme-agar-field.js';
const id = '77000000-0000-4000-8000-000000000001',
  at = '2026-11-29T08:00:00.123456Z';
describe('D/IMBC-21, IMBC-25 assessment contract', () => {
  const input = {
    expectedRevision: '1',
    expectedUpdatedAt: at,
    productLineId: id,
    documentId: id,
    status: 'under_assessment',
    plan: 'Review the test report',
    reportFileId: null,
  };
  it('requires an explicit plan, a current STR and a PDF when issuing recommendations', () => {
    expect(smeAgarDecisionInputSchema.parse(input).plan).toBe(input.plan);
    for (const invalid of [
      { plan: ' ' },
      { documentId: null },
      { status: 'recommendations_issued' },
      { status: 'unknown' },
      { extra: 1 },
    ])
      expect(smeAgarDecisionInputSchema.safeParse({ ...input, ...invalid }).success).toBe(false);
    expect(
      smeAgarDecisionInputSchema.safeParse({ ...input, status: 'recommendations_issued', reportFileId: id }).success,
    ).toBe(true);
  });
  it('distinguishes an unavailable STR and a historical missing plan from real decisions', () => {
    const row = {
      profileId: id,
      recordId: id,
      expectedUpdatedAt: at,
      product: {
        id,
        productLineId: id,
        nameRu: null,
        nameEn: null,
        tnVed: null,
        kpved: [],
        site: null,
        current: false,
      },
      str: null,
      decision: null,
    };
    expect(smeAgarFieldSchema.parse(row)).toEqual(row);
    expect(smeAgarFieldSchema.safeParse({ ...row, storageKey: 'unexpected' }).success).toBe(false);
  });
});
