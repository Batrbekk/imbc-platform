import { describe, it, expect } from 'vitest';
import {
  portalForecastDraftSchema,
  portalForecastRestoreSchema,
  portalForecastReadSchema,
  portalForecastTargetSchema,
} from '../src/portal-forecast-editions.js';
const uuid = '20000000-0000-4000-8000-000000000010';
describe('ADM-12–14 / FC-06: edition and commodity document scopes', () => {
  it('binds updates to the reviewed source/revision and rejects an URL, an empty title, an arbitrary old release or an assumed actor', () => {
    expect(portalForecastDraftSchema.safeParse({ title: ' Forecast 2032 ', notes: '', revision: 0 }).success).toBe(
      true,
    );
    expect(portalForecastDraftSchema.safeParse({ title: ' ', notes: '', revision: 0 }).success).toBe(false);
    expect(
      portalForecastTargetSchema.safeParse({ fileVersionId: uuid, revision: 1, url: 'https://example.invalid/a.pdf' })
        .success,
    ).toBe(false);
    expect(
      portalForecastRestoreSchema.safeParse({
        expectedCurrentReleaseId: uuid,
        operationKey: uuid,
        reason: 'Publish this signed edition again',
      }).success,
    ).toBe(true);
    expect(
      portalForecastRestoreSchema.safeParse({ expectedCurrentReleaseId: null, operationKey: uuid, reason: '' }).success,
    ).toBe(false);
  });
  it('never accepts a storage URL, raw PDF or metadata from another data class in the manufacturer projection', () => {
    const row = { releaseId: uuid, versionId: uuid, items: [{ commodityId: uuid, label: 'QA', available: true }] };
    expect(portalForecastReadSchema.safeParse(row).success).toBe(true);
    expect(
      portalForecastReadSchema.safeParse({ ...row, items: [{ ...row.items[0], fileVersionId: uuid }] }).success,
    ).toBe(false);
  });
});
