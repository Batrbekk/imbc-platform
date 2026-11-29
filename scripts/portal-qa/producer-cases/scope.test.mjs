import assert from 'node:assert/strict';
import test from 'node:test';
import { ownedFixture, caseNames } from './common.mjs';
const runId = '5d95141f-efe6-47d0-bc5e-1038df61b97d',
  profileId = 'b8454947-bb81-4484-9989-c3859cbce7a1';
const make = () => ({
  runId,
  profileId,
  bin: '999999900004',
  email: 'qa-manufacturer-' + runId + '@cabinet-qa.local',
  company: 'Portal QA SYNTHETIC Manufacturer ' + runId,
});
test('all four workflows reject other registrations, mixed run IDs and nonlocal mail before any target call', async () => {
  for (const name of caseNames)
    for (const patch of [
      { email: 'unrelated@fixture.local' },
      { email: 'test@example.com' },
      { runId: profileId },
      { company: 'Existing production organization' },
      { profileId: '*' },
      { bin: '999999900005' },
    ]) {
      let contacted = false;
      await assert.rejects(() =>
        ownedFixture(
          {
            runId,
            writeCases: new Set([name]),
            verifyTarget: () => {
              contacted = true;
            },
          },
          name,
          { ...make(), ...patch },
        ),
      );
      assert.equal(contacted, false);
    }
});
test('the action must be opted in; runtime target is verified before accepting a valid synthetic fixture', async () => {
  for (const name of caseNames) {
    let checks = 0;
    const ctx = {
      runId,
      base: 'http://localhost:12345',
      writeCases: new Set(),
      verifyTarget: () => {
        checks++;
      },
    };
    await assert.rejects(() => ownedFixture(ctx, name, make()));
    assert.equal(checks, 0);
    ctx.writeCases.add(name);
    assert.equal((await ownedFixture(ctx, name, make())).profileId, profileId);
    assert.equal(checks, 1);
  }
});

test('a workflow failure releases its owned fixture; no cleanup is called for a different run', async () => {
  const { runOwnedManufacturerCases } = await import('./index.mjs');
  let closes = 0,
    checks = 0;
  const ctx = {
    base: 'https://fixture.invalid',
    runId,
    writeCases: new Set(['manufacturer-profile-review']),
    verifyTarget: async () => {
      checks++;
    },
  };
  const lifecycle = {
    open: async () => make(),
    close: async (_ctx, f) => {
      assert.equal(f.email, make().email);
      closes++;
    },
  };
  // Deliberately missing its approved commodity classification; no session or browser request can start.
  const missing = await runOwnedManufacturerCases(ctx, lifecycle);
  assert.deepEqual(missing[caseNames[0]], { status: 'untested', reason: 'missing_approved_commodity' });
  assert.equal(closes, 1);
  const invalid = await runOwnedManufacturerCases(ctx, {
    ...lifecycle,
    open: async () => ({ ...make(), runId: profileId }),
  });
  assert.deepEqual(invalid[caseNames[0]], { status: 'untested', reason: 'invalid_owned_fixture' });
  assert.equal(closes, 1);
  assert(checks >= 2);
});
test('a non-loopback cleartext origin is refused before acquiring a participant', async () => {
  let checked = false;
  await assert.rejects(() =>
    ownedFixture(
      {
        base: 'http://public.fixture.invalid',
        runId,
        writeCases: new Set([caseNames[0]]),
        verifyTarget: () => {
          checked = true;
        },
      },
      caseNames[0],
      make(),
    ),
  );
  assert.equal(checked, false);
});

test('only the explicitly approved active synthetic member of a genuine major organization qualifies for N/3', async () => {
  const { eligibleMajorMember, inspectApprovedMajorOperator } = await import('./major-membership.mjs');
  const a = { id: runId, organizationId: profileId, email: 'operator@fixture.local' };
  const o = {
    id: profileId,
    type: 'operator',
    name: 'NCOC',
    isMajorOperator: true,
    accounts: [{ id: runId, email: a.email, role: 'operator', state: 'active' }],
  };
  assert.equal(eligibleMajorMember([o], a), true);
  for (const org of [
    { ...o, name: 'QA operator' },
    { ...o, isMajorOperator: false },
    { ...o, accounts: [] },
    { ...o, accounts: [{ ...o.accounts[0], state: 'blocked' }] },
  ])
    assert.equal(eligibleMajorMember([org], a), false);
  let contacted = false;
  assert.deepEqual(
    await inspectApprovedMajorOperator(
      {
        verifyTarget: () => {
          contacted = true;
        },
      },
      {},
    ),
    { eligible: false, reason: 'missing_explicit_synthetic_membership' },
  );
  assert.equal(contacted, false);
});
