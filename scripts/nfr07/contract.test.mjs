import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { access, chmod, mkdtemp, open, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { catalogRoster, loopbackOrigin, MARKER_KIND, markerMatches, meMatches, profilePrefix, UPLOAD_BYTES, validRoster, validateFixture } from './contract.mjs';
import { checkSamples } from './check-login-evidence.mjs';
import { completedReport } from './evidence.mjs';
import { writeFixturePdf } from './fixture-pdf.mjs';

const context = { cohort: 'deadbeef0001', target: 'http://127.0.0.1:8080', buildSha: 'a'.repeat(40), configSha256: 'b'.repeat(64) };
const { cohort } = context;
const uuid = i => '00000000-0000-4000-8000-' + String(i).padStart(12, '0');
const testUsers = () => Array.from({ length: 200 }, (_, i) => {
  const role = i < 196 ? 'operator' : 'manufacturer';
  return {
    accountId: uuid(i + 1), organizationId: uuid(i < 196 ? 9999 : i + 1), role,
    email: `${role}-${String(i + 1).padStart(3, '0')}@nfr07-${cohort}.local`,
    session: 'A'.repeat(40) + String(i + 1).padStart(3, '0'),
  };
});
const fixture = () => ({ schemaVersion: 2, purpose: MARKER_KIND, ...context,
  cookieName: 'imbc-session', sessions: testUsers() });

test('target is an exact bounded loopback origin, without DNS, userinfo, URL paths or spoofing syntax', () => {
  for (const good of ['http://127.0.0.1:8080', 'https://[::1]:65535']) assert.equal(loopbackOrigin(good), good);
  for (const bad of ['https://example.test:8443', 'http://localhost:8080', 'http://127.0.0.1.evil.test:8080',
    'http://127.0.0.1:8080/api', 'http://127.0.0.1:8080#fragment', 'http://127.0.0.1:8080@host.test',
    'http://127.0.0.1:21', 'http://[::1]:65536', 'http://127.0.0.1:8080\n']) assert.throws(() => loopbackOrigin(bad));
});

test('preflight requires exact cohort markers and unique, role-correct live session grants', () => {
  assert.equal(validateFixture(fixture()).sessions.length, 200);
  const { target, ...markerContext } = context;
  const marker = { kind: MARKER_KIND, ...markerContext, profiles: 2000, users: 200 };
  assert.equal(markerMatches(marker, context), true);
  assert.equal(markerMatches({ ...marker, profiles: 1999 }, context), false);
  assert.equal(markerMatches({ ...marker, buildSha: 'f'.repeat(40) }, context), false);
  assert.equal(markerMatches({ ...marker, configSha256: 'c'.repeat(64) }, context), false);
  const user = fixture().sessions[0];
  const gates = { mfa: true, responsibility: true };
  assert.equal(meMatches({ user: { ...user, id: user.accountId }, gates }, user), true);
  assert.equal(meMatches({ user: { ...user, id: user.accountId }, gates: { ...gates, initialNdaRequired: true } }, user), false);
  for (const mutate of [
    f => { f.sessions[10].session = f.sessions[0].session; },
    f => { f.sessions[10].accountId = f.sessions[0].accountId; },
    f => { f.sessions[0].email = 'operator@example.test'; },
    f => { f.sessions[196].role = 'operator'; },
    f => { f.sessions[199].organizationId = f.sessions[198].organizationId; },
    f => { f.cookieName = '__Host-imbc-session'; },
    f => { delete f.buildSha; },
    f => { f.configSha256 = 'not-a-digest'; },
  ]) { const f = fixture(); mutate(f); assert.throws(() => validateFixture(f)); }
});

test('catalog paging must prove 2,000 distinct published cohort cards, not only a reported total', () => {
  const pages = Array.from({ length: 20 }, (_, page) => ({ contractVersion: 2, view: 'public',
    total: 2000, page: page + 1, pageSize: 100, items: Array.from({ length: 100 }, (_, i) => ({
      view: 'public', profileId: uuid(page * 100 + i + 1),
      nameRu: profilePrefix(cohort) + ' ' + String(page * 100 + i + 1).padStart(4, '0'),
    })),
  }));
  const roster = pages.flatMap(p => catalogRoster(p, p.page, cohort));
  assert.equal(validRoster(roster, cohort), true);
  roster[1999] = roster[0];
  assert.equal(validRoster(roster, cohort), false);
  assert.throws(() => catalogRoster({ ...pages[0], view: 'internal' }, 1, cohort));
});

const rawCompanion = (scenario, identity = context) => ({
  kind: 'imbc-nfr07-http-leg', mode: 'browser-companion', ...identity, configuredVus: 199, measuredUsers: 199,
  profiles: 2000, invalidResponseRate: 0,
  steadyWindow: { fromUnixMs: scenario + 32_000, untilUnixMs: scenario + 286_000 },
  observations: { scenarioStartedAtUnixMs: scenario, finishedUsers: 199, fullVusRate: 1, largestGapMs: 5000 },
  search: { samples: 196, p95Ms: 250 }, company: { samples: 196, p95Ms: 790 },
  upload: { bytes: UPLOAD_BYTES, samples: 0, maxMs: null },
  login: 'not-measured-by-k6-http', browserRendering: 'not-measured-by-k6-http',
  thresholdsPassed: { imbc_invalid_response: true, imbc_active_users_measured: true, imbc_search_samples: true, imbc_company_samples: true },
});
const companion = (scenario, identity = context) => completedReport(rawCompanion(scenario, identity),
  { ...identity, mode: 'browser-companion' }, { fromUnixMs: scenario - 9000, untilUnixMs: scenario + 320_000 });
const sampleRows = (window, count = 40, phaseSize = 20) => Array.from({ length: count }, (_, i) => ({
  cohort: window.cohort, phase: i < phaseSize ? 'remembered-device' : 'first-device',
  startedAtUnixMs: window.steadyWindow.fromUnixMs + i * 3000, elapsedMs: i === 0 ? 700 : 1900, outcome: 'ok',
}));

test('browser evidence gates success by phase and rejects missing or nonconcurrent companions and double counts', () => {
  const window = companion(100_000);
  const samples = count => sampleRows(window, count);
  const valid = checkSamples([window], samples(40)).result;
  assert.equal(valid['remembered-device'].p95Ms, 1900);
  assert.equal(valid['first-device'].qualifiesSampleThreshold, true);
  assert.equal(checkSamples([window], samples(39)).result['first-device'].qualifiesSampleThreshold, false);
  const failed = samples(40); failed[0].outcome = 'failed';
  assert.equal(checkSamples([window], failed).result['remembered-device'].qualifiesSampleThreshold, false);
  assert.throws(() => checkSamples([{ ...window, measuredUsers: 198 }], samples(40)));
  assert.throws(() => checkSamples([window], [...samples(40), samples(1)[0]]));
  assert.throws(() => checkSamples([window], [{ ...samples(1)[0], startedAtUnixMs: 1 }]));
});

test('first observations, a scheduled end, a short process or incomplete final participation cannot substantiate completion', () => {
  const window = companion(100_000);
  const reject = changes => assert.throws(() => checkSamples([{ ...window, ...changes }], sampleRows(window)));
  const noCompletion = { ...window }; delete noCompletion.completion;
  assert.throws(() => checkSamples([noCompletion], sampleRows(window)));
  reject({ completion: { ...window.completion, exitCode: 7 } });
  reject({ completion: { ...window.completion, runWindow: { ...window.completion.runWindow, untilUnixMs: 399_999 } } });
  reject({ steadyWindow: { ...window.steadyWindow, untilUnixMs: 400_000 } });
  reject({ steadyWindow: { ...window.steadyWindow, untilUnixMs: 220_000 } });
  reject({ observations: { ...window.observations, finishedUsers: 198 } });
  reject({ observations: { ...window.observations, fullVusRate: 0.99 } });
  reject({ observations: { ...window.observations, largestGapMs: 20_001 } });
});

test('companion runs may not overlap even if their measured windows and browser samples do not overlap', () => {
  const a = companion(100_000), b = companion(410_000);
  assert.ok(a.steadyWindow.untilUnixMs < b.steadyWindow.fromUnixMs);
  assert.ok(a.completion.runWindow.untilUnixMs > b.completion.runWindow.fromUnixMs);
  assert.throws(() => checkSamples([b, a], sampleRows(a)), /Companion runs overlap/);
  assert.throws(() => checkSamples([a, a], sampleRows(a)), /Companion runs overlap/);
});

test('sequential samples may pool only the same cohort, target, build and configuration', () => {
  const a = companion(100_000), b = companion(450_000);
  const rows = run => sampleRows(run, 20, 10);
  assert.equal(checkSamples([a], rows(a)).result['first-device'].qualifiesSampleThreshold, false);
  assert.equal(checkSamples([b], rows(b)).result['remembered-device'].qualifiesSampleThreshold, false);
  const pooled = checkSamples([b, a], [...rows(a), ...rows(b)]);
  assert.equal(pooled.companionRuns, 2);
  assert.ok(Object.values(pooled.result).every(phase => phase.qualifiesSampleThreshold));
  for (const changes of [{ cohort: 'deadbeef0002' }, { target: 'http://127.0.0.1:8090' }, { buildSha: 'd'.repeat(40) },
    { configSha256: 'e'.repeat(64) }]) {
    const different = companion(450_000, { ...context, ...changes });
    assert.throws(() => checkSamples([a, different], [...rows(a), ...rows(different)]), /same cohort, target, build and configuration/);
  }
});

test('generated fixture has exactly the checked upload size, with valid root/xref boundary', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'imbc-nfr07-test-'));
  const path = join(dir, 'fixture.pdf');
  try {
    await writeFixturePdf(path);
    const file = await open(path, 'r');
    try {
      assert.equal((await file.stat()).size, UPLOAD_BYTES);
      const header = Buffer.alloc(40), tail = Buffer.alloc(80);
      await file.read(header, 0, header.length, 0);
      await file.read(tail, 0, tail.length, UPLOAD_BYTES - tail.length);
      assert.match(header.toString(), /^%PDF-1\.7\n1 0 obj/);
      const offset = Number(/startxref\n([0-9]+)\n%%EOF\n$/.exec(tail.toString())[1]);
      const xref = Buffer.alloc(4);
      await file.read(xref, 0, xref.length, offset);
      assert.equal(xref.toString(), 'xref');
    } finally { await file.close(); }
    await assert.rejects(() => writeFixturePdf(path), { code: 'EEXIST' });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('runner is opt-in, refuses unsafe fixture permissions, scrubs ambient settings and cleans its copy', async () => {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'imbc-nfr07-runner-test-'));
  const input = join(dir, 'fixture.json'), fake = join(dir, 'fake-k6');
  const runner = fileURLToPath(new URL('./run.mjs', import.meta.url));
  const args = ['--fixture', input, '--k6', fake];
  const start = (optIn) => spawnSync(process.execPath, [runner, ...(optIn ? ['--confirm-disposable', '--manual-fixture'] : []), ...args], {
    encoding: 'utf8',
    env: { ...process.env, TEST_AMBIENT_NFR07: 'must-not-reach-child', K6_HTTP_DEBUG: 'must-not-reach-child',
      HTTPS_PROXY: 'http://synthetic.invalid:8888' },
  });
  try {
    await writeFile(input, JSON.stringify(fixture()), { mode: 0o644 });
    await chmod(input, 0o644);
    await writeFile(fake, `#!/bin/sh
set -eu
test "$1" = run
test "$3" = --config
test -f "$4"
test "\${TEST_AMBIENT_NFR07+x}\${K6_HTTP_DEBUG+x}\${HTTPS_PROXY+x}" = ''
test "$K6_NO_USAGE_REPORT" = true
test "$NO_PROXY" = '*'
test -f "$IMBC_NFR07_PDF"
test -f "$IMBC_NFR07_FIXTURE"
printf '%s\\n' "$IMBC_NFR07_FIXTURE" > "$0.observed-fixture"
exit 17
`, { mode: 0o700 });
    assert.equal(start(false).status, 1);
    assert.equal(start(true).status, 1);
    await chmod(input, 0o600);
    const { status, stdout } = start(true);
    assert.equal(status, 17);
    assert.equal(stdout, '');
    const copied = (await readFile(fake + '.observed-fixture', 'utf8')).trim();
    assert.notEqual(copied, input);
    await assert.rejects(() => access(copied), { code: 'ENOENT' });
    await access(input);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('runner only publishes validated file evidence after the load binary exits successfully', async () => {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'imbc-nfr07-completion-test-'));
  const input = join(dir, 'fixture.json'), fake = join(dir, 'fake-k6'), clock = join(dir, 'clock.mjs');
  const runner = fileURLToPath(new URL('./run.mjs', import.meta.url));
  const run = () => spawnSync(process.execPath, ['--import', clock, runner, '--confirm-disposable', '--manual-fixture', '--mode', 'browser-companion',
    '--fixture', input, '--k6', fake], { encoding: 'utf8', timeout: 10_000 });
  const fakeOutput = async (report, code) => {
    await writeFile(fake + '.stub-summary', JSON.stringify(report), { mode: 0o600 });
    await writeFile(fake, `#!/bin/sh
set -eu
test "$IMBC_NFR07_MODE" = browser-companion
test ! -e "$IMBC_NFR07_PDF"
cat "$0.stub-summary" > "$IMBC_NFR07_RESULT"
cat "$0.stub-summary"
exit ${code}
`, { mode: 0o700 });
    return run();
  };
  try {
    await writeFile(input, JSON.stringify(fixture()), { mode: 0o600 });
    // The fake binary makes no requests. Synthetic parent clock lets the exit and report gate run offline.
    await writeFile(clock, 'const points = [91000, 420000]; Date.now = () => points.shift();', { mode: 0o600 });
    const complete = rawCompanion(100_000);
    const ready = await fakeOutput(complete, 0);
    assert.equal(ready.status, 0, ready.stderr);
    assert.deepEqual(JSON.parse(ready.stdout), companion(100_000));
    const failed = await fakeOutput(complete, 99);
    assert.equal(failed.status, 99);
    assert.equal(failed.stdout, '');
    const truncated = await fakeOutput({ ...complete, observations: { ...complete.observations, finishedUsers: 198 } }, 0);
    assert.equal(truncated.status, 1);
    assert.equal(truncated.stdout, '');
    const otherTarget = await fakeOutput({ ...complete, target: 'http://127.0.0.1:8090' }, 0);
    assert.equal(otherTarget.status, 1);
    assert.equal(otherTarget.stdout, '');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
