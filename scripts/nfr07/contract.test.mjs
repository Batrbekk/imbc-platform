import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { access, chmod, mkdtemp, open, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { catalogRoster, loopbackOrigin, MARKER_KIND, markerMatches, meMatches, profilePrefix, UPLOAD_BYTES, validRoster, validateFixture } from './contract.mjs';
import { checkSamples } from './check-login-evidence.mjs';
import { writeFixturePdf } from './fixture-pdf.mjs';

const cohort = 'deadbeef0001';
const uuid = i => '00000000-0000-4000-8000-' + String(i).padStart(12, '0');
const testUsers = () => Array.from({ length: 200 }, (_, i) => {
  const role = i < 196 ? 'operator' : 'manufacturer';
  return {
    accountId: uuid(i + 1), organizationId: uuid(i < 196 ? 9999 : i + 1), role,
    email: `${role}-${String(i + 1).padStart(3, '0')}@nfr07-${cohort}.local`,
    session: 'A'.repeat(40) + String(i + 1).padStart(3, '0'),
  };
});
const fixture = () => ({ schemaVersion: 1, purpose: MARKER_KIND, target: 'http://127.0.0.1:8080', cohort,
  cookieName: 'imbc-session', sessions: testUsers() });

test('target is an exact bounded loopback origin, without DNS, userinfo, URL paths or spoofing syntax', () => {
  for (const good of ['http://127.0.0.1:8080', 'https://[::1]:65535']) assert.equal(loopbackOrigin(good), good);
  for (const bad of ['https://example.test:8443', 'http://localhost:8080', 'http://127.0.0.1.evil.test:8080',
    'http://127.0.0.1:8080/api', 'http://127.0.0.1:8080#fragment', 'http://127.0.0.1:8080@host.test',
    'http://127.0.0.1:21', 'http://[::1]:65536', 'http://127.0.0.1:8080\n']) assert.throws(() => loopbackOrigin(bad));
});

test('preflight requires exact cohort markers and unique, role-correct live session grants', () => {
  assert.equal(validateFixture(fixture()).sessions.length, 200);
  assert.equal(markerMatches({ kind: MARKER_KIND, cohort, profiles: 2000, users: 200 }, cohort), true);
  assert.equal(markerMatches({ kind: MARKER_KIND, cohort, profiles: 1999, users: 200 }, cohort), false);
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

test('browser evidence gates success by phase and rejects missing or nonconcurrent companions and double counts', () => {
  const window = { kind: 'imbc-nfr07-http-leg', mode: 'browser-companion', cohort, configuredVus: 199, measuredUsers: 199,
    profiles: 2000, invalidResponseRate: 0, steadyWindow: { fromUnixMs: 1000, untilUnixMs: 200_000 },
    thresholdsPassed: { imbc_invalid_response: true, imbc_active_users_measured: true, imbc_search_samples: true, imbc_company_samples: true },
  };
  const samples = count => Array.from({ length: count }, (_, i) => ({ cohort, phase: i < 20 ? 'remembered-device' : 'first-device',
    startedAtUnixMs: 2000 + i * 3000, elapsedMs: i === 0 ? 700 : 1900, outcome: 'ok' }));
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
  const start = (optIn) => spawnSync(process.execPath, [runner, ...(optIn ? ['--confirm-disposable'] : []), ...args], {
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
printf '%s\\n' "$IMBC_NFR07_FIXTURE"
`, { mode: 0o700 });
    assert.equal(start(false).status, 1);
    assert.equal(start(true).status, 1);
    await chmod(input, 0o600);
    const { status, stdout } = start(true);
    assert.equal(status, 0);
    const copied = stdout.trim();
    assert.notEqual(copied, input);
    await assert.rejects(() => access(copied), { code: 'ENOENT' });
    await access(input);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
