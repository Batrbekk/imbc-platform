import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { createSeedPlan, pilotCount, readSeedPlan, validateSeedPlan } from './seed-plan.mjs';

const build = 'a'.repeat(40), config = 'b'.repeat(64), cohort = '0123456789ab';
const generated = () => createSeedPlan(cohort, build, config);
const invalid = /Invalid canonical synthetic NFR-07 seed plan\./;
const prepare = fileURLToPath(new URL('./prepare.mjs', import.meta.url));

test('reads the real prepare command output and binds the entire profile/account plan to its byte hash', t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'nfr07-seed-test-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const target = join(root, 'prepared');
  execFileSync(process.execPath, [prepare, target, build, config]);
  const path = join(target, 'seed-plan.json');
  const { plan, sha256 } = readSeedPlan(path);
  assert.equal(sha256, createHash('sha256').update(readFileSync(path)).digest('hex'));
  assert.equal(plan.buildSha, build);
  assert.equal(plan.configSha256, config);
  assert.equal(plan.profiles.length, 2000);
  assert.equal(new Set(plan.profiles.map(row => row.syntheticBin)).size, 2000);
  assert.equal(plan.accounts.filter(a => a.role === 'operator').length, 196);
  assert.deepEqual(plan.accounts.slice(-4).map(a => a.ownsSyntheticBin), plan.profiles.slice(0, 4).map(p => p.syntheticBin));

  const link = join(target, 'link.json');
  symlinkSync(path, link);
  assert.throws(() => readSeedPlan(link), invalid);
  chmodSync(path, 0o644);
  assert.throws(() => readSeedPlan(path), invalid);
  chmodSync(path, 0o600);
  writeFileSync(path, JSON.stringify(plan));
  assert.throws(() => readSeedPlan(path), invalid); // Exact prepare encoding only; no aliases or duplicate JSON keys.
});

test('rejects non-synthetic or reordered rows including changes outside the selected pilot prefix', () => {
  for (const change of [
    p => { p.profiles[50].syntheticBin = p.profiles[51].syntheticBin; },
    p => { p.profiles[1999].legalName = 'Outside the configured cohort'; },
    p => { p.accounts[0].email = 'operator@example.invalid'; },
    p => { p.accounts[199].ownsSyntheticBin = p.profiles[0].syntheticBin; },
    p => { p.accounts[2].extra = 'not part of the plan'; },
    p => { p.profiles.reverse(); },
    p => { p.profiles.length = 10; },
  ]) {
    const plan = generated();
    change(plan);
    assert.throws(() => validateSeedPlan(plan), invalid);
  }
});

test('cannot widen the disposable pilot into a normal or 2,000-profile run', () => {
  assert.equal(pilotCount(), 10);
  assert.equal(pilotCount('20'), 20);
  for (const value of ['0', '9', '21', '2000', '010', '10.0', '10 '])
    assert.throws(() => pilotCount(value), /10 to 20 profiles/);
});
