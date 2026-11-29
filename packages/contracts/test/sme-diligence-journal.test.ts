import { describe, expect, it } from 'vitest';
import {
  computeBinCheckDigit,
  smeDiligenceRunInputSchema,
  smeDiligenceJournalSchema,
  smeDiligenceRunDetailSchema,
} from '../src/index.js';
const id = '00000000-0000-4000-a000-000000000001',
  row = {
    id,
    profileId: null,
    bin: '00000000000' + computeBinCheckDigit('00000000000'),
    companyName: 'Synthetic fixture',
    initiator: 'imbc',
    expertName: null,
    state: 'queued',
    risk: null,
    reportId: null,
    checkedAt: null,
    startedAt: '2026-11-29T05:00:00Z',
    failure: null,
  };
describe('IMBC-09/10/21 dedicated SME DD journal', () => {
  it('distinguishes catalog and manual BIN intent, requires a basis and expressly scoped task reply', () => {
    expect(
      smeDiligenceRunInputSchema.parse({
        selection: { mode: 'bin', bin: row.bin, companyName: 'Outside' },
        basis: 'Review',
      }).selection.mode,
    ).toBe('bin');
    expect(
      smeDiligenceRunInputSchema.parse({
        selection: { mode: 'profile', profileId: id },
        basis: 'Research',
        request: { id, reply: 'Completed' },
      }).selection.mode,
    ).toBe('profile');
    for (const v of [
      { selection: { mode: 'bin', bin: row.bin }, basis: ' ' },
      { selection: { mode: 'bin', bin: '000000000001' }, basis: 'Research' },
      { selection: { mode: 'profile', profileId: id, bin: row.bin }, basis: 'Research' },
      { selection: { mode: 'bin', bin: row.bin }, basis: 'Research', request: { id, reply: 'Reply' } },
    ])
      expect(smeDiligenceRunInputSchema.safeParse(v).success).toBe(false);
  });
  it('rejects private provider material and requires an actual report for completed history', () => {
    const v = {
      items: [row],
      total: 1,
      limit: 25,
      offset: 0,
      summary: { reports: 0, lowRisk: 0, otherRisk: 0, pendingRequests: 0 },
    };
    expect(smeDiligenceJournalSchema.parse(v).items[0]?.profileId).toBeNull();
    expect(smeDiligenceJournalSchema.safeParse({ ...v, items: [{ ...row, state: 'succeeded' }] }).success).toBe(false);
    expect(
      smeDiligenceRunDetailSchema.safeParse({
        ...row,
        basis: 'Research',
        threadId: null,
        report: null,
        pollToken: 'not-a-public-field',
      }).success,
    ).toBe(false);
  });
});
