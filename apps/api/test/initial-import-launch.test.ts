import { describe, expect, it } from 'vitest';
import { rowPlanSchema } from '../src/modules/initial-import/import-plan.js';

const reference = 'd82d41bb-c4ce-4bc6-8a74-91fa0a1d0001';
function lpsRow(plannedLaunch?: unknown) {
  return {
    outcome: 'imported',
    reason: 'Synthetic reviewed row',
    columnDecisions: Array.from({ length: 19 }, (_, i) => ({
      column: String.fromCharCode(65 + i),
      disposition: 'mapped',
      reason: 'Synthetic decision',
    })),
    evidenceCells: ['I2'],
    lps: [
      {
        companyKey: 'test-company',
        companyName: 'Synthetic LPS company',
        scopeKey: 'test-scope',
        scopeDescription: 'Synthetic scope',
        sourceTypeId: reference,
        statusId: reference,
        ...(plannedLaunch === undefined ? {} : { plannedLaunch }),
      },
    ],
  };
}

describe('planned launch in approved LPS import rows', () => {
  it.each([
    [null, null],
    [undefined, null],
    [' 2031 ', '2031'],
    ['q2 2027', 'Q2 2027'],
    ['q4 2027/q1 2028', 'Q4 2027 / Q1 2028'],
    [' tbd ', 'TBD'],
  ])('preserves launch precision when parsing %s', (value, canonical) => {
    const plan = rowPlanSchema.parse(lpsRow(value));
    expect(plan.lps[0]?.plannedLaunch).toBe(canonical);
  });

  it.each(['after approval', 'Q5 2027', '0000', 'Q1 0000', 'Q1 2028 / Q4 2027'])(
    'rejects %s when recording the row decision, before the SQL write',
    (value) => {
      const result = rowPlanSchema.safeParse(lpsRow(value));
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues).toEqual([
          expect.objectContaining({ path: ['lps', 0, 'plannedLaunch'], message: 'planned_launch_format' }),
        ]);
      }
    },
  );

  it('requires a deliberate null for a blank value', () => {
    expect(rowPlanSchema.safeParse(lpsRow('   ')).success).toBe(false);
  });
});
