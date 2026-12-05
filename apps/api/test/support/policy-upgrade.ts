import { expect } from 'vitest';
import { WAVE2_RETIRED_STAFF_RULES } from '@imbc/contracts';

export type StoredPolicy = {
  id: string;
  role: string;
  data_class: string;
  action: string;
  condition: string;
  effect: string;
};

/**
 * AUD-03 replaces one key; P1-01 (owner decision 05.12.2026) retires the director's `lps.edit` row; wave 2 P1-02/P1-05
 * (same decision) retires the staff rows in WAVE2_RETIRED_STAFF_RULES; every other historical row, including its UUID,
 * must survive verbatim.
 */
export function expectCurrentPolicyUpgrade(before: StoredPolicy[], after: StoredPolicy[]) {
  const directorEdit = (row: StoredPolicy) => row.role === 'director' && row.action === 'lps.edit';
  expect(before.filter(directorEdit).map(({ id: _, ...row }) => row)).toEqual([
    { role: 'director', data_class: 'g_lps', action: 'lps.edit', condition: 'none', effect: 'allow' },
  ]);
  expect(after.filter(directorEdit)).toEqual([]);
  const wave2Retired = (row: StoredPolicy) => WAVE2_RETIRED_STAFF_RULES.some((rule) =>
    rule.role === row.role && rule.action === row.action && rule.dataClass === row.data_class && rule.condition === row.condition);
  expect(after.filter(wave2Retired)).toEqual([]);
  const audit = (row: StoredPolicy) => row.role === 'administrator' && row.action === 'audit.read';
  const retired = before.filter(audit);
  const introduced = after.filter(audit);
  const uuid = expect.stringMatching(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i);
  expect(retired).toEqual([{
    id: uuid, role: 'administrator', data_class: 'e_administration',
    action: 'audit.read', condition: 'account_events', effect: 'allow',
  }]);
  expect(introduced).toEqual([{ ...retired[0], id: uuid, condition: 'none' }]);
  const oldIds = new Set(before.map(row => row.id));
  expect(oldIds.has(introduced[0]!.id)).toBe(false);
  const retained = after.filter(row => oldIds.has(row.id));
  const unchanged = before.filter(row => row.id !== retired[0]!.id && !directorEdit(row) && !wave2Retired(row));
  expect(retained).toEqual(unchanged);
  return { retained, unchanged, retired: retired[0]!, introduced: introduced[0]! };
}
