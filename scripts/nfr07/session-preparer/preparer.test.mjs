import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, chmod, readFile, stat, symlink, link, writeFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { context, BUILD, HOUR, DAY, MINUTE, blank, checkMarkers, checkActor, cookie, prepare, hash } from './core.mjs';
import { checkMailPage, freshCode, flowObserver, forwardRequest, checkBrandedForm } from './browser.mjs';
import { directory, readPrivate, atomic, reserve, absent } from './files.mjs';
import { commitPrepared, preparedAdmission, refusePreparedManual } from './admission.mjs';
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
          locale: 'ru',
        },
        gates: { mfa: true, responsibility: true },
        otpDelivery: 'email',
        homePath: i < 196 ? '/dashboard' : '/profile',
      },
      sections:
        i < 196
          ? null
          : {
              profileId: a.profileId,
              profileStatus: 'verified',
              readOnly: false,
              hasPendingChanges: false,
              sections: [
                {
                  kind: 'documents',
                  editVersion: 0,
                  hasWorkingChanges: false,
                  available: true,
                  readOnly: false,
                  profileStatus: 'verified',
                  revisionId: uuid(i + 5000),
                  revisionState: 'verified',
                },
                ...['main_information', 'contacts', 'personnel', 'products', 'production', 'certificates'].map(
                  (kind) => ({ kind }),
                ),
              ],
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
    async enroll(i, debit) {
      assert.deepEqual(s.pending, { phase: 'enroll', index: i });
      assert.equal(s.otpDebits.length, i);
      await debit(async () => {
        assert.equal(s.otpDebits.length, i + 1);
      });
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
  const run = (phase, options = {}) =>
    prepare({
      phase,
      c,
      s,
      driver,
      producerLock: 'b'.repeat(64),
      commit: async () => {},
      now: () => t.now,
      save: async () => {
        captured.saves++;
      },
      publish: async (x) => {
        assert.equal(captured.closed, true);
        assert.deepEqual(s.pending, { phase: 'publish' });
        assert.equal(s.devices.length, 0);
        captured.outputs.push(x);
        return { dev: '1', ino: '2', sha256: hash(JSON.stringify(x) + '\n') };
      },
      ...options,
    });
  const prefill = () => {
    s.state = 'enrolled';
    s.devices = accounts.map((a, i) => ({ accountId: a.accountId, cookie: make(c.deviceName, i) }));
    s.otpDebits = accounts.map(() => ({ before: start - 2 * HOUR, settled: start - 2 * HOUR }));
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
  assert.equal(v.s.otpDebits.length, 0);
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
function sampleFlow(origin) {
  const state = digest('unit-flow-state'),
    path = '/kc/realms/imbc/protocol/openid-connect/auth',
    parent = { method: () => 'GET', url: () => origin + '/api/auth/login?locale=ru' };
  const auth = new URL(path, origin);
  auth.search = new URLSearchParams({
    client_id: 'imbc-bff',
    scope: 'openid email profile',
    response_type: 'code',
    state,
    code_challenge_method: 'S256',
    code_challenge: digest('challenge'),
    redirect_uri: origin + '/api/auth/callback',
  });
  const cb = new URL('/api/auth/callback', origin);
  cb.search = new URLSearchParams({ state, code: 'unit.test-code', iss: origin + '/kc/realms/imbc' });
  const req = (u, method = 'GET', p = parent) => ({
    url: () => u.toString(),
    method: () => method,
    isNavigationRequest: () => true,
    redirectedFrom: () => p,
  });
  return {
    auth,
    cb,
    req,
    observe(f) {
      f.observe(req(auth), true);
      f.observe(req(cb), true);
    },
  };
}
test('single immutable OIDC authorization ties actual realm/client/S256/state to its one top-frame callback', () => {
  const { intent } = lab(),
    o = intent.target;
  for (const change of [
    (x) => x.auth.searchParams.set('client_id', 'imbc-admin-api'),
    (x) => x.auth.searchParams.delete('state'),
    (x) => x.cb.searchParams.set('state', digest('foreign')),
    (x) => x.cb.searchParams.append('code', 'second'),
    (x) => x.auth.searchParams.append('client_id', 'imbc-bff'),
    (x) => x.cb.searchParams.set('code', ''),
    (x) => x.cb.searchParams.set('error', 'bad'),
    (x) => x.cb.searchParams.set('iss', 'https://wrong.invalid'),
    (x) => x.auth.searchParams.set('code_challenge_method', 'plain'),
    (x) => x.auth.searchParams.set('redirect_uri', intent.mailpit + '/api/auth/callback'),
  ]) {
    const x = sampleFlow(o),
      flow = flowObserver(o);
    change(x);
    x.observe(flow);
    assert.equal(flow.matched(), false);
  }
  for (const mode of [
    'valid',
    'twoauth',
    'twocb',
    'cbfirst',
    'foreignframe',
    'wrong-parent',
    'post',
    'competing-client-after',
    'competing-realm-after',
    'foreign-request-after',
  ]) {
    const x = sampleFlow(o),
      f = flowObserver(o);
    if (mode === 'cbfirst') f.observe(x.req(x.cb), true);
    if (mode === 'twoauth') f.observe(x.req(x.auth), true);
    f.observe(
      x.req(x.auth, mode === 'post' ? 'POST' : 'GET', mode === 'wrong-parent' ? null : undefined),
      mode !== 'foreignframe',
    );
    f.observe(x.req(x.cb), true);
    if (mode === 'twocb') f.observe(x.req(x.cb), true);
    if (mode === 'competing-client-after') {
      x.auth.searchParams.set('client_id', 'other');
      f.observe(x.req(x.auth), true);
    }
    if (mode === 'competing-realm-after')
      f.observe(x.req(new URL(x.auth.href.replace('/realms/imbc/', '/realms/foreign/'))), true);
    if (mode === 'foreign-request-after') f.observe(x.req(new URL(intent.mailpit + '/asset')), false);
    assert.equal(f.matched(), mode === 'valid', mode);
    assert(!JSON.stringify(f).includes(digest('unit-flow-state')));
  }
});
test('e8 theme cosmetic /login and original Keycloak URL both require real observed authorization and the same native POST action before credentials', () => {
  const origin = lab().intent.target,
    f = { authorized: () => true },
    act = origin + '/kc/realms/imbc/login-actions/authenticate?tab_id=fixture';
  for (const display of [origin + '/login', origin + '/kc/realms/imbc/protocol/openid-connect/auth?state=test']) {
    checkBrandedForm(origin, display, act, 'post', f, true, false);
    for (const [a, method, flow, brand] of [
      [act, 'get', f, true],
      [act, 'post', { authorized: () => false }, true],
      [act, 'post', f, false],
      [null, 'post', f, true],
      [act.replace('imbc/', 'foreign/'), 'post', f, true],
      [act.replace(origin, 'http://127.0.0.1:18881'), 'post', f, true],
    ]) {
      assert.throws(() => checkBrandedForm(origin, display, a, method, flow, brand, false));
    }
  }
  assert.throws(() => checkBrandedForm(origin, origin + '/profile', act, 'post', f, true, false));
});
test('actual intercepted OTP POST: actor and locale before durable debit, no double dispatch or early verification', async () => {
  const v = lab(),
    a = v.accounts[0],
    events = { sends: 0, verifies: 0 },
    log = [],
    me = v.facts(0).me;
  me.gates.mfa = false;
  const f = flowObserver(v.intent.target);
  sampleFlow(v.intent.target).observe(f);
  const send = (path, e = events, adapt = {}) =>
    forwardRequest({
      c: v.c,
      a,
      enrollment: true,
      flow: f,
      events: e,
      now: () => v.start,
      request: { url: () => v.intent.target + path, method: () => 'POST' },
      pendingMe: async () => {
        log.push('me');
        return me;
      },
      baseline: async () => {
        log.push('mail-baseline');
        return new Set();
      },
      debit: async (fn) => {
        log.push('durable');
        await fn();
      },
      proceed: async () => log.push('continued'),
      ...adapt,
    });
  await send('/api/auth/otp/send');
  assert.deepEqual(log, ['me', 'mail-baseline', 'durable', 'continued']);
  assert.equal(events.locale, 'ru');
  await assert.rejects(send('/api/auth/otp/send'));
  await assert.rejects(send('/api/auth/otp/verify'));
  events.codeEntered = true;
  await send('/api/auth/otp/verify');
  await assert.rejects(send('/api/auth/otp/verify'));
  for (const change of [
    (m) => (m.user.id = uuid(333)),
    (m) => (m.user.locale = 'xx'),
    (m) => (m.user.email = 'other@unit.local'),
    (m) => (m.gates.mfa = true),
    (m) => (m.otpDelivery = 'development_code'),
  ]) {
    const bad = structuredClone(me);
    change(bad);
    await assert.rejects(
      send(
        '/api/auth/otp/send',
        { sends: 0 },
        { pendingMe: async () => bad, debit: () => assert.fail('debited wrong actor') },
      ),
    );
  }
  await assert.rejects(send('/api/auth/otp/send', { sends: 0 }, { enrollment: false }));
  await assert.rejects(
    send(
      '/api/auth/otp/send',
      { sends: 0 },
      {
        debit: async () => {
          throw new Error('fsync failed');
        },
        proceed: () => assert.fail('sent after failed debit'),
      },
    ),
  );
});
test('only the exact e8 NOT-02 subject in pending account locale can supply a code', async () => {
  const v = lab(),
    email = v.accounts[0].email,
    allowed = new Set(v.accounts.map((x) => x.email)),
    m = (ID, Subject, who = email) => ({ ID, Subject, To: [{ Address: who }] });
  const templates = {
    en: 'IMBC Platform sign-in code: {code}',
    kk: 'IMBC платформасына кіру коды: {code}',
    ru: 'Код входа в платформу IMBC: {code}',
  };
  for (const [locale, template] of Object.entries(templates)) {
    const subject = template.replace('{code}', '000001');
    assert.equal(
      freshCode(
        checkMailPage({ messages: [m('old', 'x'), m('new', subject)] }, allowed),
        new Set(['old']),
        email,
        locale,
      ),
      '000001',
    );
    for (const wrong of [
      subject + ' ',
      subject + '\n',
      'Invoice 000001',
      subject + ' 000001',
      subject.replace(': ', ':  '),
      ...Object.entries(templates)
        .filter(([l]) => l !== locale)
        .map(([, q]) => q.replace('{code}', '000001')),
    ])
      assert.throws(() => freshCode([m('new', wrong)], new Set(), email, locale));
    assert.throws(() => freshCode([m('new', subject, v.accounts[1].email)], new Set(), email, locale));
    assert.throws(() => freshCode([m('a', subject), m('b', subject)], new Set(), email, locale));
  }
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
test('rolling budget uses actual dispatch and conservatively ages only from confirmed enrollment completion', async () => {
  const v = lab(),
    normal = v.driver.enroll;
  let firstEnrollment = true,
    dispatchedAt;
  v.driver.enroll = async (i, debit) => {
    if (!firstEnrollment) return normal(i, debit);
    firstEnrollment = false;
    v.t.now += 6 * MINUTE; // browser spent time on identity before hitting the real POST
    const result = await normal(i, (fn) =>
      debit(async () => {
        v.t.now += 2 * MINUTE;
        dispatchedAt = v.t.now;
        await fn();
      }),
    );
    v.t.now += MINUTE;
    return result;
  };
  const stopped = await v.run('enroll');
  assert.equal(stopped.enrolled, 100);
  assert.equal(v.s.otpDebits[0].before, v.start + 6 * MINUTE);
  assert.equal(dispatchedAt, v.start + 8 * MINUTE);
  assert.equal(v.s.otpDebits[0].settled, v.start + 9 * MINUTE);
  v.t.now = v.start + HOUR + 7 * MINUTE;
  assert.equal((await v.run('enroll')).status, 'wait-for-otp-window');
  assert.equal(v.captured.enroll, 100);
  v.t.now = stopped.resumeAfterUnixMs;
  assert.equal((await v.run('enroll')).status, 'enrolled');
});
test('lost debit fsync / continuation and repeated invocation retain pending cursor; never grant a second dispatch', async () => {
  for (const failure of ['fsync', 'continue', 'replay', 'absent-debit']) {
    const v = lab();
    let count = 0;
    v.driver.enroll = async (i, debit) => {
      if (failure === 'absent-debit') return { me: v.facts(i).me };
      await debit(async () => {
        count++;
        if (failure === 'continue') throw Error('uncertain continuation');
      });
      await debit(async () => count++);
    };
    await assert.rejects(
      v.run('enroll', {
        save: async (s) => {
          if (failure === 'fsync' && s.otpDebits.length) throw Error('disk failure');
        },
      }),
    );
    assert.equal(count, ['continue', 'replay'].includes(failure) ? 1 : 0);
    assert.equal(v.s.pending?.index, 0);
    await assert.rejects(v.run('enroll'), /unresolved/);
  }
});
test('all four owners need exactly one available writable documents revision on matching verified overview and on final recheck', async () => {
  for (const [stage, change] of [
    ['collect', (x) => (x.profileId = uuid(9999))],
    ['collect', (x) => (x.readOnly = true)],
    ['collect', (x) => (x.hasPendingChanges = true)],
    ['recheck', (x) => (x.sections = [])],
    ['recheck', (x) => x.sections.push(x.sections[0])],
    ['recheck', (x) => (x.sections[0].available = false)],
    ['recheck', (x) => (x.sections[0].readOnly = true)],
    ['recheck', (x) => (x.sections[0].revisionState = 'pending')],
    ['recheck', (x) => (x.sections[0].revisionId = null)],
    ['recheck', (x) => (x.sections[0].revisionId = uuid(88888))],
    ['recheck', (x) => (x.sections[0].editVersion = 1)],
    ['recheck', (x) => (x.sections[0].hasWorkingChanges = true)],
  ]) {
    const v = lab();
    v.prefill();
    const real = v.driver[stage];
    v.driver[stage] = async (i, ...a) => {
      const r = await real(i, ...a);
      if (i === 199) change(r.sections);
      return r;
    };
    await assert.rejects(v.run('collect'), /editable-documents/);
    assert.equal(v.captured.outputs.length, 0);
  }
});
test('gated k6 handoff requires exact private inode+bytes, finished state and absent prior lock; rejects late publication and marker fsync', async () => {
  for (const failure of [
    'none',
    'late-data',
    'late-ready',
    'late-commit',
    'changed-inode',
    'changed-bytes',
    'stale-start',
    'wrong-producer',
  ]) {
    const v = lab();
    v.prefill();
    const dir = await mkdtemp(join(await realpath(tmpdir()), 'nfr07-admission-unit-'));
    const path = join(dir, 'fixture.json');
    try {
      await atomic(dir, 'session-intent.json', v.intent, true);
      const creator = await reserve(dir);
      const produce = () =>
        v.run('collect', {
          producerLock: creator.id,
          commit: async () => {
            await commitPrepared(dir, creator);
            if (failure === 'late-commit') v.t.now += 121000;
          },
          save: async (j) => {
            await atomic(dir, 'session-state.json', j, false);
            if (j.state === 'ready' && failure === 'late-ready') v.t.now += 121_000;
          },
          publish: async (data) => {
            const rec = await atomic(dir, 'fixture.json', data, true);
            if (failure === 'late-data') v.t.now += 121_000;
            return rec;
          },
        });
      if (failure.startsWith('late')) await assert.rejects(produce(), /freshness/);
      else assert.equal((await produce()).status, 'sealed');
      await assert.rejects(preparedAdmission(path, { now: () => v.t.now }), /reservation/);
      await assert.rejects(refusePreparedManual(dir), /manual-fixture/);
      await creator();
      if (failure === 'changed-inode') {
        const copy = JSON.parse(await readPrivate(dir, 'fixture.json'));
        await atomic(dir, 'fixture.json', copy, false);
      }
      if (failure === 'changed-bytes') {
        const copy = JSON.parse(await readPrivate(dir, 'fixture.json'));
        copy.sessions[0].session = digest('replacement');
        await writeFile(path, JSON.stringify(copy) + '\n');
      }
      if (failure === 'wrong-producer') {
        const j = JSON.parse(await readPrivate(dir, 'session-state.json'));
        j.ready.producerLock = 'b'.repeat(64);
        await atomic(dir, 'session-state.json', j, false);
      }
      if (!['none', 'stale-start'].includes(failure)) {
        await assert.rejects(preparedAdmission(path, { now: () => v.t.now }));
        continue;
      }
      const admitted = await preparedAdmission(path, { now: () => v.t.now });
      try {
        assert.equal(validateFixture(admitted.fixture).sessions.length, 200);
        if (failure === 'stale-start') {
          v.t.now += 121_000;
          await assert.rejects(admitted.admit(), /no-longer-fresh/);
        } else await admitted.admit();
      } finally {
        await admitted.release();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
});
test('actual guarded runner dispatches only a fresh acknowledged fixture; held reservation, manual downgrade, expired and changed witness never start the stub', async () => {
  const { spawnSync } = await import('node:child_process'),
    { fileURLToPath } = await import('node:url');
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'nfr07-runner-admission-'));
  try {
    const v = lab();
    v.prefill();
    const runner = fileURLToPath(new URL('../run.mjs', import.meta.url)),
      fixture = join(dir, 'fixture.json'),
      stub = join(dir, 'fake-k6'),
      clock = join(dir, 'clock.mjs');
    await writeFile(stub, '#!/bin/sh\ntouch "$0.seen"\nexit 17\n', { mode: 0o700 });
    const setClock = (t) => writeFile(clock, 'Date.now=()=>' + String(t) + ';');
    const go = (...extra) =>
      spawnSync(
        process.execPath,
        [
          '--import',
          clock,
          runner,
          '--confirm-disposable',
          '--mode',
          'browser-companion',
          '--fixture',
          fixture,
          '--k6',
          stub,
          ...extra,
        ],
        { encoding: 'utf8', timeout: 8000, env: { PATH: '/usr/bin:/bin', HOME: dir } },
      );
    const refused = (...extra) => {
      const r = go(...extra);
      assert.equal(r.status, 1);
      assert(!r.stdout);
    };
    await setClock(v.start);
    await atomic(dir, 'session-intent.json', v.intent, true);
    const creator = await reserve(dir);
    try {
      await v.run('collect', {
        producerLock: creator.id,
        save: (s) => atomic(dir, 'session-state.json', s, false),
        publish: (x) => atomic(dir, 'fixture.json', x, true),
        commit: () => commitPrepared(dir, creator),
      });
      refused();
      refused('--manual-fixture');
      assert(await absent(dir, 'fake-k6.seen'));
    } finally {
      await creator();
    }
    refused('--manual-fixture');
    assert(await absent(dir, 'fake-k6.seen'));
    const dispatched = go();
    assert.equal(dispatched.status, 17);
    assert(!dispatched.stdout);
    assert(!(await absent(dir, 'fake-k6.seen')));
    await rm(stub + '.seen');
    await setClock(v.start + 2 * MINUTE);
    refused();
    assert(await absent(dir, 'fake-k6.seen'));
    await setClock(v.start);
    const witness = JSON.parse(await readPrivate(dir, 'session-commit.json'));
    witness.stateSha256 = '9'.repeat(64);
    await atomic(dir, 'session-commit.json', witness, false);
    refused();
    assert(await absent(dir, 'fake-k6.seen'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
