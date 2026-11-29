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
