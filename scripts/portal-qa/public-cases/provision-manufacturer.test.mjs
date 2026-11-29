import test from 'node:test';
import assert from 'node:assert/strict';
// Node tests run in a separate process; all I/O below is an in-memory double. The real
// coordinator's attestation still rejects this .invalid origin before any network request.
const base = 'https://manufacturer.test.invalid';
const saved = process.env.PORTAL_PUBLIC_ORIGIN;
process.env.PORTAL_PUBLIC_ORIGIN = base;
const { publicManufacturerProvision, manufacturerIdentity, ownedRegistration, activationSubject } =
  await import('./provision-manufacturer.mjs');
if (saved === undefined) delete process.env.PORTAL_PUBLIC_ORIGIN;
else process.env.PORTAL_PUBLIC_ORIGIN = saved;
const run = 'a3333333-3333-4333-8333-333333333333',
  id = 'b3333333-3333-4333-8333-333333333333',
  org = 'c3333333-3333-4333-8333-333333333333',
  subject = 'd3333333-3333-4333-8333-333333333333';
const f = manufacturerIdentity(run),
  stamp = 2_000_000_000;
const account = { id, role: 'manufacturer', email: f.email, state: 'invited', lastSignInAt: null },
  company = { id: org, type: 'manufacturer', name: f.company, accounts: [account] };
test('rejects foreign/duplicate/mail-or-name-only matches before cleanup (GEN-08, ADM-02)', () => {
  assert.equal(ownedRegistration([], f), null);
  assert.deepEqual(ownedRegistration([company], f), { id, organizationId: org, state: 'invited', lastSignInAt: null });
  for (const items of [
    [company, company],
    [{ ...company, type: 'operator' }],
    [{ ...company, name: 'Some other organization' }],
    [{ ...company, accounts: [account, account] }],
    [{ ...company, accounts: [{ ...account, email: 'other@synthetic.local' }] }],
  ])
    assert.throws(() => ownedRegistration(items, f));
});
const claims = {
  iss: base + '/kc/realms/imbc',
  aud: base + '/kc/realms/imbc',
  azp: 'imbc-bff',
  typ: 'execute-actions',
  eml: f.email,
  reduri: base + '/api/auth/login',
  rqac: ['VERIFY_EMAIL', 'UPDATE_PASSWORD'],
  sub: subject,
  iat: stamp - 1,
  exp: stamp + 30,
};
const header = { alg: 'HS512', typ: 'JWT', kid: 'synthetic' };
const make = (h = header, c = claims) => {
  const e = (x) => Buffer.from(JSON.stringify(x)).toString('base64url');
  return base + '/kc/realms/imbc/login-actions/action-token?key=' + e(h) + '.' + e(c) + '.c3ludGhldGlj';
};
test('binds audience, subject, recipient, exact action list and redirect before visiting a link (AUTH-03)', () => {
  assert.equal(activationSubject(make(), f, base, stamp), subject);
  for (const c of [
    { sub: 'x' },
    { eml: 'real@example.test' },
    { reduri: 'https://elsewhere.invalid/' },
    { azp: 'other' },
    { typ: 'reset-credentials' },
    { exp: stamp - 5 },
    { iat: stamp + 90 },
    { rqac: ['UPDATE_PASSWORD'] },
    { aud: 'other' },
  ])
    assert.throws(() => activationSubject(make(header, { ...claims, ...c }), f, base, stamp));
  for (const url of [
    make({ alg: 'none', typ: 'JWT', kid: 's' }),
    make() + '&key=double',
    make().replace('https://', 'https://unexpected@'),
    make() + '#x',
    make().replace('action-token', 'reset-credentials'),
  ])
    assert.throws(() => activationSubject(url, f, base, stamp));
});
test('both deployment verification and provider/mail isolation precede login/registration; never accepts another context (NFR-11)', async () => {
  const calls = [],
    ctx = {
      base,
      runId: run,
      writeCases: new Set(['manufacturer-profile-review']),
      verifyTarget: async () => {
        calls.push('target');
      },
      verifyManufacturerIsolation: async () => false,
      signIn: () => {
        calls.push('signIn');
        throw Error('unexpected');
      },
      signOut: () => {},
      newOwnedContext: () => {},
      readMailbox: () => {},
      invitedSubject: () => {},
    };
  const p = publicManufacturerProvision(ctx);
  await assert.rejects(p.open({ ...ctx }));
  await assert.rejects(p.open(ctx));
  assert(!calls.includes('signIn'));
  await assert.rejects(p.close(ctx, { ...f, profileId: id }));
  assert(!calls.includes('signIn'));
});

// Exercise authority boundaries, state transitions, partial cleanup and receipt formats without touching a network.
// The fake registration emits the same NDA version wire contract as the real register-form; no acceptNda is sent over HTTP.
function rehearsal(wrongSubject) {
  const log = [],
    adminId = 'e3333333-3333-4333-8333-333333333333',
    profileId = 'f3333333-3333-4333-8333-333333333333';
  let created,
    accountState,
    stage = 0;
  const activeAccount = () => ({
    ...account,
    state: accountState,
    lastSignInAt: accountState === 'invited' ? null : new Date().toISOString(),
  });
  const organizations = () => (created ? [{ ...company, accounts: [activeAccount()] }] : []);
  function pageSession(role) {
    const admin = role === 'administrator',
      user = {
        id: admin ? adminId : id,
        organizationId: admin ? adminId : org,
        email: admin ? 'qa-admin@fixture.local' : f.email,
        role,
      };
    const context = { close: async () => {} };
    const page = {
      context: () => context,
      url: () => base + '/fixture',
      evaluate: async (_fn, path) => {
        if (path === '/api/auth/me') return { status: 200, body: { user, gates: { mfa: true, responsibility: true } } };
        if (path === '/api/v1/admin/accounts') return { status: 200, body: { organizations: organizations() } };
        if (path.startsWith('/api/v1/dictionaries/commodity_type/entries'))
          return { status: 200, body: { items: [{ id: profileId, code: 'qa_synthetic_alpha_v1', retiredAt: null }] } };
        if (path === '/api/v1/profiles/own')
          return {
            status: 200,
            body: { profileId, bin: created.bin, organizationName: created.companyName, status: 'draft' },
          };
        throw Error('Unexpected test read');
      },
      request: {
        post: async (url) => {
          assert(admin);
          assert.equal(url, base + '/api/v1/admin/accounts/' + id + '/block');
          log.push('block');
          accountState = 'blocked';
          return { status: () => 200, json: async () => ({ account: activeAccount() }) };
        },
        get: async (url) => {
          assert(!admin && accountState === 'blocked');
          assert([base + '/api/auth/me', base + '/api/v1/profiles/own'].includes(url));
          return { status: () => 401 };
        },
      },
    };
    return { page, context };
  }
  function isolatedBrowser() {
    const reg = ++stage === 1,
      values = {},
      checks = new Set();
    let pending,
      loc = base + '/fixture';
    const emit = (pathname, method, body, response, status) => {
      const r = {
        url: () => base + pathname,
        status: () => status,
        json: async () => response,
        request: () => ({ method: () => method, postDataJSON: () => body }),
      };
      assert(pending && pending.p(r), 'wrong real request/response matcher');
      pending.y(r);
      pending = undefined;
    };
    const page = {
      url: () => loc,
      waitForResponse: (p) =>
        new Promise((y) => {
          pending = { p, y };
        }),
      goto: async (url) => {
        assert.equal(new URL(url).origin, base);
        loc = url;
        if (reg)
          emit('/api/v1/registrations/terms', 'GET', null, { nda: { version: 7, body: 'Synthetic terms' } }, 200);
        else log.push('activated-link');
      },
      locator(s) {
        const l = {
          or: () => l,
          first: () => l,
          waitFor: async () => {},
          isVisible: async () => true,
          locator: (selector) => page.locator(selector),
          fill: async (v) => {
            const name = /name="?([^"\]]+)/.exec(s)?.[1];
            if (reg) values[name] = v;
          },
          check: async () => {
            checks.add(s);
          },
          click: async () => {
            if (reg) {
              assert.equal(checks.size, 3);
              created = values;
              accountState = 'invited';
              const body = {
                ...values,
                ndaVersion: 7,
                acceptPlatformTerms: true,
                acceptPersonalData: true,
                locale: 'en',
              };
              emit('/api/v1/registrations', 'POST', body, {}, 202);
              log.push('register');
            } else {
              assert.equal(accountState, 'invited');
              emit('/kc/realms/imbc/login-actions/required-action', 'POST', {}, null, 303);
              log.push('password-set');
            }
          },
        };
        return l;
      },
    };
    return { newPage: async () => page, close: async () => {} };
  }
  return {
    log,
    ctx: {
      base,
      runId: run,
      writeCases: new Set(['manufacturer-profile-review']),
      verifyTarget: async () => true,
      verifyManufacturerIsolation: async () => true,
      signIn: async (role, _l, own) => {
        if (own) {
          assert.equal(role, 'manufacturer');
          assert.equal(own.email, f.email);
          assert.equal(own.id, id);
          assert(own.password.length >= 35);
          accountState = 'active';
        }
        return pageSession(role);
      },
      signOut: async () => {},
      newOwnedContext: async () => isolatedBrowser(),
      invitedSubject: async (fields) => {
        assert.deepEqual(fields, { email: f.email, id, organizationId: org });
        log.push('subject');
        return wrongSubject ? adminId : subject;
      },
      readMailbox: async (email) => {
        assert.equal(email, f.email);
        const now = Math.floor(Date.now() / 1000);
        return created
          ? [{ id: 'synthetic-message', action: make(header, { ...claims, iat: now - 2, exp: now + 300 }) }]
          : [];
      },
    },
  };
}
test('fresh registration, independently attested subject and app-owned profile are required; blocks only that account (AUTH-03, ADM-02)', async () => {
  const { ctx, log } = rehearsal(false),
    p = publicManufacturerProvision(ctx),
    fixture = await p.open(ctx);
  assert.equal(fixture.email, f.email);
  assert(!('password' in fixture));
  assert(!('majorAccountId' in fixture));
  await assert.rejects(p.close(ctx, { ...fixture }));
  assert(!log.includes('block'));
  await p.close(ctx, fixture);
  await assert.rejects(p.close(ctx, fixture));
  assert.deepEqual(log, ['register', 'subject', 'activated-link', 'password-set', 'block']);
});
test('a mismatched invitation subject never opens any action link; the one new pending account is blocked (AUTH-03)', async () => {
  const { ctx, log } = rehearsal(true);
  await assert.rejects(publicManufacturerProvision(ctx).open(ctx), /subject_not_owned/);
  assert.deepEqual(log, ['register', 'subject', 'block']);
});
