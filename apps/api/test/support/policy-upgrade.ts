import { expect } from 'vitest';

export type StoredPolicy = {
  id: string;
  role: string;
  data_class: string;
  action: string;
  condition: string;
  effect: string;
};

/** AUD-03 replaces one key; every other historical row, including its UUID, must survive verbatim. */
export function expectCurrentPolicyUpgrade(before: StoredPolicy[], after: StoredPolicy[]) {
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
  const unchanged = before.filter(row => row.id !== retired[0]!.id);
  expect(retained).toEqual(unchanged);
  return { retained, unchanged, retired: retired[0]!, introduced: introduced[0]! };
}
