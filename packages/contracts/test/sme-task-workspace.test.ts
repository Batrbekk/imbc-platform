import { describe, it, expect } from 'vitest';
import {
  smeTaskListQuerySchema,
  smeTaskItemSchema,
  smeTaskActionSchema,
  smeAssignTaskSchema,
  smeOverviewSchema,
} from '../src/sme-tasks.js';
const u = '00000000-0000-4000-8000-000000000001';
describe('REV-01/02, IMBC-09/16/21: SME queue contracts', () => {
  it('keeps task identity, canonical source kind and unknown presentation fields explicit', () => {
    const row = {
      id: u,
      kind: 'site_inspection',
      profileId: u,
      company: 'Fixture',
      bin: null,
      createdAt: '2026-11-01T00:00:00Z',
      owner: null,
      status: 'free',
      revision: '0',
      threadId: null,
      productId: null,
      closedAt: null,
    };
    expect(smeTaskItemSchema.parse(row)).toEqual(row);
    expect(smeTaskItemSchema.safeParse({ ...row, contact: 'extra' }).success).toBe(false);
    expect(smeTaskItemSchema.safeParse({ ...row, revision: 0 }).success).toBe(false);
  });
  it('rejects unsupported filters or blind changes and preserves exact revisions', () => {
    expect(smeTaskListQuerySchema.parse({ tab: 'mine', limit: '10', offset: '20' })).toMatchObject({
      tab: 'mine',
      limit: 10,
      offset: 20,
    });
    expect(smeTaskListQuerySchema.safeParse({ tab: 'other_organization' }).success).toBe(false);
    expect(smeTaskActionSchema.safeParse({}).success).toBe(false);
    expect(
      smeAssignTaskSchema.parse({ expectedRevision: '993992839223982398', expertId: u, comment: 'Audit note' })
        .expectedRevision,
    ).toBe('993992839223982398');
    expect(smeTaskActionSchema.safeParse({ expectedRevision: '1', expertId: u }).success).toBe(false);
  });
  it('REV-01: the assignment comment is optional, still capped at 2000 characters', () => {
    for (const comment of [undefined, null, '', '   '])
      expect(smeAssignTaskSchema.safeParse({ expectedRevision: '1', expertId: u, comment }).success).toBe(true);
    expect(smeAssignTaskSchema.parse({ expectedRevision: '1', expertId: u, comment: '  Note ' }).comment).toBe('Note');
    expect(smeAssignTaskSchema.safeParse({ expectedRevision: '1', expertId: u, comment: 'x'.repeat(2001) }).success).toBe(false);
  });
  it('distinguishes a known empty working queue from absent annual program data', () => {
    const overview = {
      free: 0,
      mine: 0,
      pendingDiligence: 0,
      unanswered: 0,
      upcoming: [],
      recent: [],
      agar: {
        year: 2026,
        total: 0,
        rosterLoaded: false,
        counts: { under_assessment: 0, recommendations_issued: 0, in_implementation: 0, ceased: 0 },
      },
    };
    expect(smeOverviewSchema.parse(overview)).toEqual(overview);
    expect(smeOverviewSchema.safeParse({ ...overview, free: null }).success).toBe(false);
  });
});
