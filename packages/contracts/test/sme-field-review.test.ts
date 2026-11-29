import { describe, expect, it } from 'vitest';
import {
  smeSurveyFieldInputSchema,
  smeSurveyFieldViewSchema,
  smePlannedSurveyInputSchema,
  smeInspectionHistoryPageSchema,
} from '../src/index.js';

const id = '70000000-0000-4000-8000-000000000001';
const visit = {
  expectedRevision: '2',
  site: { revisionId: id, siteId: id },
  visitStartedOn: '2026-11-28',
  visitEndedOn: null,
  expiresOn: null,
  result: 'no',
  comment: null,
  reportFileId: null,
};
describe('D / SME site inspection', () => {
  it('accepts the actual negative visit with no file; a positive or a scoped site without its revision is incomplete', () => {
    expect(smeSurveyFieldInputSchema.safeParse(visit).success).toBe(true);
    expect(smeSurveyFieldInputSchema.safeParse({ ...visit, result: 'yes' }).success).toBe(false);
    expect(smeSurveyFieldInputSchema.safeParse({ ...visit, result: 'yes', reportFileId: id }).success).toBe(true);
    expect(smeSurveyFieldInputSchema.safeParse({ ...visit, site: { siteId: id } }).success).toBe(false);
    expect(smeSurveyFieldInputSchema.safeParse({ ...visit, expiresOn: '2026-11-27' }).success).toBe(false);
  });
  it('does not invent the requested site for old requests, and separates the issued site from current site options', () => {
    const payload = {
      requestId: id,
      profileId: id,
      requestedSite: null,
      resultSite: null,
      sites: [{ revisionId: id, siteId: id, address: 'Workshop A', city: null }],
      result: null,
    };
    expect(smeSurveyFieldViewSchema.parse(payload).requestedSite).toBeNull();
    expect(smeSurveyFieldViewSchema.safeParse({ ...payload, sites: [{ address: 'Unscoped' }] }).success).toBe(false);
  });
  it('requires an actual site selection for a planned inspection but accepts no task, actor or manufacturer request', () => {
    const { expectedRevision, ...planned } = visit;
    expect(smePlannedSurveyInputSchema.safeParse(planned).success).toBe(true);
    for (const invalid of [
      { ...planned, expectedRevision },
      { ...planned, requestId: id },
      { ...planned, site: { siteId: id } },
      { ...planned, result: 'yes' },
      { ...planned, expiresOn: '2026-11-01' },
    ])
      expect(smePlannedSurveyInputSchema.safeParse(invalid).success).toBe(false);
  });
  it('keeps the site and origin unknown for old inspection history, and requires a captured site on a planned visit', () => {
    const row = { id, visitStartedOn: '2026-11-28', result: 'no', site: null, origin: 'unknown' },
      page = { profileId: id, items: [row], total: 1, offset: 0, limit: 25 };
    expect(smeInspectionHistoryPageSchema.safeParse(page).success).toBe(true);
    expect(smeInspectionHistoryPageSchema.safeParse({ ...page, items: [{ ...row, origin: 'planned' }] }).success).toBe(
      false,
    );
    expect(
      smeInspectionHistoryPageSchema.safeParse({
        ...page,
        items: [
          { ...row, origin: 'planned', site: { siteId: id, revisionId: id, address: 'Synthetic site', city: null } },
        ],
      }).success,
    ).toBe(true);
  });
});
