import assert from 'node:assert/strict';
import test from 'node:test';
import { settleProducerCases } from './outcomes.mjs';
import { caseNames } from './common.mjs';
test('a failed profile and missing cooperation membership do not hide an executable survey', async () => {
  const observed = [],
    performed = [];
  const out = await settleProducerCases(caseNames, {
    record: (...e) => observed.push(e),
    precondition: async (n, rows) => {
      if (n === caseNames[1] && rows[caseNames[0]].status === 'failed') return 'profile_not_published';
      if (n === caseNames[2]) return 'missing_explicit_synthetic_membership';
    },
    run: async (n) => {
      performed.push(n);
      if (n === caseNames[0]) throw Error('sensitive input must never escape');
      return { expertFoundSameUnassignedTask: true };
    },
    close: () => {},
  });
  assert.deepEqual(performed, [caseNames[0], caseNames[3]]);
  assert.deepEqual(
    Object.values(out).map((r) => r.status),
    ['failed', 'untested', 'untested', 'passed'],
  );
  assert.equal(out[caseNames[0]].reason, 'browser_check_failed');
  assert.equal(observed[3][2].expertFoundSameUnassignedTask, true);
  assert(!JSON.stringify(observed).includes('sensitive'));
});
test('a failed cleanup revises earlier success and all selected cases are observed', async () => {
  const records = [];
  const out = await settleProducerCases([caseNames[3]], {
    record: (...e) => records.push(e),
    precondition: () => null,
    run: () => ({ manufacturerCanReadOwnRequestAfterReload: true }),
    close: () => {
      throw Error('private cleanup trace');
    },
  });
  assert.deepEqual(
    records.map(([, status]) => status),
    ['passed', 'failed'],
  );
  assert.deepEqual(out[caseNames[3]], { status: 'failed', reason: 'owned_fixture_cleanup_failed' });
});
