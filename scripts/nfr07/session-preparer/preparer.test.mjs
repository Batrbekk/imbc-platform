import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, chmod, readFile, stat, symlink, link, writeFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { context, BUILD, HOUR, DAY, MINUTE, blank, checkMarkers, checkActor, cookie, prepare, hash } from './core.mjs';
import { checkMailPage, freshCode, oidcRequest, guardRequest } from './browser.mjs';
import { directory, readPrivate, atomic, reserve, absent } from './files.mjs';
import { validateFixture } from '../contract.mjs';
const digest = (i) =>
  createHash('sha256')
    .update('unit-only-' + i)
    .digest('base64url');
const uuid = (i) => '12345678-1234-4234-9234-' + String(i).padStart(12, '0');
function lab() {
  const start = 1920000000000,
    cohort = 'aabbcc112233',
    conditions = Buffer.from('{}');
  const intent = {
    purpose: 'imbc-nfr07-bff-disposable-v1',
    cohort,
    buildSha: BUILD,
    configSha256: hash(conditions),
    planSha256: 'c'.repeat(64),
    rosterSha256: 'd'.repeat(64),
    target: 'http://127.0.0.1:18880',
    mailpit: 'http://127.0.0.1:18881',
    browserSha256: 'e'.repeat(64),
    noExternalMail: true,
    isolatedEgress: true,
    dedicatedTenant: true,
    approvedWindowUntilUnixMs: start + 3 * HOUR,
  };
  const profiles = Array.from({ length: 2000 }, (_, i) => ({
    legalName: 'NFR07' + cohort + ' ' + String(i + 1).padStart(4, '0'),
    syntheticBin: '2999' + String(i + 1).padStart(8, '0'),
  }));
  const accounts = Array.from({ length: 200 }, (_, i) => {
    const role = i < 196 ? 'operator' : 'manufacturer';
    return {
      accountId: uuid(i + 1),
      organizationId: uuid(i < 196 ? 500 : i + 1000),
      email: role + '-' + String(i + 1).padStart(3, '0') + '@nfr07-' + cohort + '.local',
      role,
      password: 'synthetic-test-only',
      ...(i < 196 ? {} : { profileId: uuid(i + 2000) }),
    };
  });
  const plan = {
    cohort,
    buildSha: BUILD,
    configSha256: intent.configSha256,
    profiles,
    accounts: accounts.map(({ email, role }, i) => ({
      email,
      role,
      ...(i < 196 ? {} : { ownsSyntheticBin: profiles[i - 196].syntheticBin }),
    })),
  };
  const c = context(intent, plan, accounts, conditions),
    s = blank(c),
    captured = { saves: 0, outputs: [], enroll: 0, collect: 0, read: 0, closed: false },
    t = { now: start };
  const markers = () => [
    {
      kind: 'imbc-nfr07-disposable',
      cohort,
      buildSha: BUILD,
      configSha256: intent.configSha256,
      profiles: 2000,
      users: 200,
    },
    {
      kind: 'imbc-nfr07-mailpit-disposable',
      cohort,
      buildSha: BUILD,
      configSha256: intent.configSha256,
      target: intent.mailpit,
      noRelay: true,
    },
  ];
  const make = (name, i) => ({
    name,
    value: digest(name + i),
    domain: '127.0.0.1',
    path: '/',
    httpOnly: true,
    secure: false,
    sameSite: 'Lax',
    expires: (t.now + (name === c.deviceName ? 30 * DAY : 12 * HOUR)) / 1000,
  });
  const facts = (i) => {
    const a = accounts[i];
    return {
      me: {
        user: {
          id: a.accountId,
          organizationId: a.organizationId,
          role: a.role,
          email: a.email,
          organizationType: a.role,
        },
        gates: { mfa: true, responsibility: true },
        otpDelivery: 'email',
        homePath: i < 196 ? '/dashboard' : '/profile',
      },
      own:
        i < 196
          ? null
          : {
              profileId: a.profileId,
              bin: profiles[i - 196].syntheticBin,
              organizationName: profiles[i - 196].legalName,
              status: 'verified',
              hasPendingChanges: false,
            },
    };
  };
  const driver = {
    markers: async () => markers(),
    async enroll(i) {
      assert.deepEqual(s.pending, { phase: 'enroll', index: i });
      assert.equal(s.otpIntents.length, i + 1);
      captured.enroll++;
      const d = make(c.deviceName, i);
      return {
        ...facts(i),
        device: d,
        oidcPkce: true,
        branded: true,
        callback: true,
        sent: true,
        verified: true,
        logout401: true,
        afterLogoutDevice: d.value,
      };
    },
    async collect(i, d) {
      assert.deepEqual(s.pending, { phase: 'collect' });
      assert.equal(d.value, digest(c.deviceName + i));
      captured.collect++;
      return {
        ...facts(i),
        oidcPkce: true,
        branded: true,
        callback: true,
        noOtp: true,
        onlyExpectedDevice: true,
        anonymousBefore: true,
        session: make(c.cookieName, i),
      };
    },
    async recheck(i, v) {
      assert.equal(v, digest(c.cookieName + i));
      captured.read++;
      return facts(i);
    },
    async close() {
      captured.closed = true;
    },
  };
  const run = (phase) =>
    prepare({
      phase,
      c,
      s,
      driver,
      now: () => t.now,
      save: async () => {
        captured.saves++;
      },
      publish: async (x) => {
        assert.equal(captured.closed, true);
        assert.deepEqual(s.pending, { phase: 'publish' });
        assert.equal(s.devices.length, 0);
        captured.outputs.push(x);
      },
    });
  const prefill = () => {
    s.state = 'enrolled';
    s.devices = accounts.map((a, i) => ({ accountId: a.accountId, cookie: make(c.deviceName, i) }));
    s.otpIntents = accounts.map(() => start - 2 * HOUR);
  };
  return { t, start, intent, c, plan, accounts, conditions, s, captured, driver, run, prefill, make, markers, facts };
}
test('two quota-bounded enrollments; fresh independent login and final verification for exactly 200 actors before publication', async () => {
  const v = lab();
  const a = await v.run('enroll');
  assert.equal(a.status, 'wait-for-otp-window');
  assert.equal(a.enrolled, 100);
  assert.equal(v.captured.enroll, 100);
  assert.equal((await v.run('enroll')).status, 'wait-for-otp-window');
  assert.equal(v.captured.enroll, 100);
  v.t.now = a.resumeAfterUnixMs;
  assert.equal((await v.run('enroll')).enrolled, 200);
  assert.equal(v.captured.outputs.length, 0);
  assert.equal((await v.run('collect')).status, 'sealed');
  assert.equal(v.captured.enroll, 200);
  assert.equal(v.captured.collect, 200);
  assert.equal(v.captured.read, 200);
  const [out] = v.captured.outputs;
  assert.equal(validateFixture(out), out);
  assert.equal(new Set(out.sessions.map((s) => s.session)).size, 200);
  assert(!JSON.stringify(out).includes('synthetic-test-only'));
  assert.equal(v.s.devices.length, 0);
  await assert.rejects(v.run('collect'));
});
test('a bad edge marker refuses before credentials, including marker switched after enrollment started', async () => {
  for (const later of [false, true]) {
    const v = lab();
    let calls = 0;
    v.driver.markers = async () => {
      const m = v.markers();
      if (!later || ++calls >= 3) m[1].noRelay = false;
      return m;
    };
    await assert.rejects(v.run('enroll'), /markers-required/);
    assert.equal(v.captured.enroll, later ? 1 : 0);
    assert.equal(v.captured.outputs.length, 0);
  }
});
test('wrong source, cross-tenant, nonloopback, unapproved mail, aliased accounts/owner and duplicate profiles fail offline', () => {
  const changes = [
    (v) => (v.intent.buildSha = '0'.repeat(40)),
    (v) => (v.intent.target = 'https://example.invalid'),
    (v) => (v.intent.mailpit = v.intent.target),
    (v) => (v.intent.noExternalMail = false),
    (v) => (v.accounts[1].accountId = v.accounts[0].accountId),
    (v) => (v.accounts[197].profileId = v.accounts[196].profileId),
    (v) => (v.accounts[197].organizationId = v.accounts[196].organizationId),
    (v) => (v.plan.accounts[198].ownsSyntheticBin = v.plan.profiles[1].syntheticBin),
    (v) => (v.plan.profiles[2].legalName = 'Foreign'),
    (v) => (v.accounts[1].email = 'wrong@example.invalid'),
  ];
  for (const change of changes) {
    const v = lab();
    change(v);
    assert.throws(() => context(v.intent, v.plan, v.accounts, v.conditions));
  }
});
test('no success on wrong identity, wrong owner/candidate, stale session, repeated secret, MFA bypass or ignored OTP', async () => {
  const mutations = [
    (r) => (r.me.user.role = 'expert'),
    (r) => (r.me.user.organizationId = uuid(99999)),
    (r) => (r.me.otpDelivery = 'development_code'),
    (r) => (r.me.gates.responsibility = false),
    (r) => (r.me.gates.initialNdaRequired = true),
    (r) => (r.own.hasPendingChanges = true),
    (r) => (r.own.profileId = uuid(33333)),
    (r) => (r.own.bin = '000000000000'),
    (r) => (r.session.value = digest('imbc-session195')),
    (r) => (r.session.expires = 1),
    (r) => (r.session.httpOnly = false),
    (r) => (r.session.domain = 'localhost'),
    (r) => (r.session.sameSite = 'None'),
    (r) => (r.noOtp = false),
    (r) => (r.callback = false),
    (r) => (r.onlyExpectedDevice = false),
    (r) => (r.anonymousBefore = false),
  ];
  for (const m of mutations) {
    const v = lab();
    v.prefill();
    const first = v.driver.collect;
    v.driver.collect = async (i, d) => {
      const r = await first(i, d);
      if (i === 196) m(r);
      return r;
    };
    await assert.rejects(v.run('collect'));
    assert.equal(v.captured.outputs.length, 0);
    assert.deepEqual(v.s.pending, { phase: 'collect' });
  }
});
test('failure or interruption after OTP intent cannot automatically resend', async () => {
  const v = lab();
  v.driver.enroll = async () => {
    throw new Error('synthetic interruption');
  };
  await assert.rejects(v.run('enroll'));
  assert.deepEqual(v.s.pending, { phase: 'enroll', index: 0 });
  assert.equal(v.s.otpIntents.length, 1);
  await assert.rejects(v.run('enroll'), /unresolved/);
  assert.equal(v.captured.outputs.length, 0);
});
test('final recheck mismatch, expired window, slow sweep, clock rollback, long capture and teardown failure block fixture', async () => {
  for (const kind of ['wrong-actor', 'slow-sweep', 'age', 'clock', 'window', 'unknown-close']) {
    const v = lab();
    v.prefill();
    const old = v.driver.recheck,
      coll = v.driver.collect;
    v.driver.recheck = async (i, t) => {
      const f = await old(i, t);
      if (i === 199) {
        if (kind === 'slow-sweep') v.t.now += 121_000;
        if (kind === 'wrong-actor') f.me.user.id = uuid(2);
        if (kind === 'clock') v.t.now--;
        if (kind === 'window') v.t.now = v.intent.approvedWindowUntilUnixMs;
      }
      return f;
    };
    v.driver.collect = async (i, d) => {
      if (i === 190 && kind === 'age') v.t.now += 16 * MINUTE;
      return coll(i, d);
    };
    if (kind === 'unknown-close')
      v.driver.close = async () => {
        throw new Error('synthetic close failure');
      };
    await assert.rejects(v.run('collect'));
    assert.equal(v.captured.outputs.length, 0);
  }
});
test('email-delivery guard checks MFA-pending exact actor before one dispatch, refuses capture and foreign requests', async () => {
  const v = lab(),
    a = v.accounts[0];
  const req = (path) => ({ url: () => v.intent.target + path, method: () => 'POST' }),
    me = () => {
      const m = v.facts(0).me;
      m.gates.mfa = false;
      return m;
    };
  const route = (enroll, request, read, s) => guardRequest(v.c, a, enroll, request, read, s, v.start);
  for (const change of [
    (m) => (m.user.id = uuid(333)),
    (m) => (m.user.email = 'unbound@unit.local'),
    (m) => (m.gates.mfa = true),
    (m) => (m.otpDelivery = 'development_code'),
  ]) {
    await assert.rejects(
      route(
        true,
        req('/api/auth/otp/send'),
        async () => {
          const m = me();
          change(m);
          return m;
        },
        { sends: 0, verifies: 0 },
      ),
    );
  }
  const e = { sends: 0, verifies: 0 };
  await route(true, req('/api/auth/otp/send'), me, e);
  await assert.rejects(route(true, req('/api/auth/otp/send'), me, e));
  await route(true, req('/api/auth/otp/verify'), me, e);
  await assert.rejects(route(true, req('/api/auth/otp/verify'), me, e));
  await assert.rejects(route(false, req('/api/auth/otp/send'), me, { sends: 0, verifies: 0 }));
  await assert.rejects(route(true, { url: () => v.intent.mailpit + '/x', method: () => 'GET' }, me, e));
});
test('one fresh exact-recipient OTP; reject ambiguous mail, cross-cohort copy, or substituted OIDC target', () => {
  const v = lab(),
    email = v.accounts[0].email,
    allowed = new Set(v.accounts.map((a) => a.email)),
    m = (ID) => ({ ID, Subject: 'Fixture code: 000001', To: [{ Address: email }] });
  assert.equal(freshCode(checkMailPage({ messages: [m('a'), m('b')] }, allowed), new Set(['a']), email), '000001');
  assert.equal(freshCode([m('a')], new Set(['a']), email), null);
  assert.throws(() => freshCode([m('a'), m('b')], new Set(), email));
  assert.throws(() => checkMailPage({ messages: [{ ...m('x'), Cc: [{ Address: 'foreign@unit.invalid' }] }] }, allowed));
  const u = new URL('/kc/realms/imbc/protocol/openid-connect/auth', v.intent.target);
  u.search = new URLSearchParams({
    response_type: 'code',
    code_challenge_method: 'S256',
    code_challenge: digest('challenge'),
    redirect_uri: v.intent.target + '/api/auth/callback',
  });
  assert(oidcRequest(u, v.intent.target));
  u.searchParams.set('redirect_uri', v.intent.mailpit + '/api/auth/callback');
  assert(!oidcRequest(u, v.intent.target));
});
test('private file creation is all-or-nothing, non-overwriting, 0600, rejects links and competing reservation', async () => {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'nfr07-private-unit-'));
  try {
    await directory(dir);
    const release = await reserve(dir);
    await assert.rejects(reserve(dir));
    assert(await absent(dir, 'fixture.json'));
    await assert.rejects(atomic(dir, 'fixture.json', 1n, true));
    assert(await absent(dir, 'fixture.json'));
    await atomic(dir, 'fixture.json', { synthetic: true }, true);
    assert.equal((await stat(join(dir, 'fixture.json'))).mode & 0o777, 0o600);
    await assert.rejects(atomic(dir, 'fixture.json', { wrong: true }, true));
    assert.deepEqual(JSON.parse(await readPrivate(dir, 'fixture.json')), { synthetic: true });
    await symlink(join(dir, 'fixture.json'), join(dir, 'alias'));
    await assert.rejects(readPrivate(dir, 'alias'));
    await link(join(dir, 'fixture.json'), join(dir, 'hard'));
    await assert.rejects(readPrivate(dir, 'fixture.json'));
    await writeFile(join(dir, 'broad'), '{}', { mode: 0o600 });
    await chmod(join(dir, 'broad'), 0o644);
    await assert.rejects(readPrivate(dir, 'broad'));
    await release();
    assert(await absent(dir, 'session-preparer.lock'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test('CLI check-only uses the real private inputs and hash bindings without a browser dependency or any network', async () => {
  const { spawnSync } = await import('node:child_process'),
    { fileURLToPath } = await import('node:url');
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'nfr07-cli-unit-'));
  const v = lab();
  try {
    const cli = fileURLToPath(new URL('./cli.mjs', import.meta.url));
    const put = (name, bytes) => writeFile(join(dir, name), bytes, { mode: 0o600 });
    const inputs = ['seed-plan.json', 'session-roster.json', 'conditions.json', 'marker.json', 'session-intent.json'];
    const p = JSON.stringify(v.plan),
      a = JSON.stringify(v.accounts);
    v.intent.planSha256 = hash(p);
    v.intent.rosterSha256 = hash(a);
    for (const [i, b] of [p, a, v.conditions, JSON.stringify(v.markers()[0]), JSON.stringify(v.intent)].entries())
      await put(inputs[i], b);
    const go = (args) =>
      spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: dir } });
    const ok = go(['--check-only', dir]);
    assert.equal(ok.status, 0);
    assert.match(ok.stdout, /Offline input check passed/);
    assert(await absent(dir, 'fixture.json'));
    assert(await absent(dir, 'session-preparer.lock'));
    const missing = go([]);
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /explicit disposable opt in/);
    await put('session-roster.json', a.replace('synthetic-test-only', 'DONT_PRINT_PRIVATE_SENTINEL'));
    const bad = go(['--check-only', dir]);
    assert.notEqual(bad.status, 0);
    assert(!bad.stderr.includes('DONT_PRINT_PRIVATE_SENTINEL'));
    assert(!bad.stderr.includes(dir));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
