// Fixture provisioning only on the freshly attested, disposable loopback rehearsal. Never used by public cases.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { challengeKind } from '../otp-challenge.mjs';
import { readSQL } from '../manufacturer-request/scope.mjs';
import { uuid, read, en, actor, button } from './common.mjs';
const one = (a) => {
  assert.equal(a.length, 1);
  return a[0];
};
async function eventually(job) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const val = await job();
    if (val) return val;
    await delay(200);
  }
  throw Error('fixture wait expired');
}
export async function withDisposableMajor({ project, ctx, api, administrator, f }, work) {
  assert(
    process.env.PORTAL_QA_SCOPE === 'isolated-local' && /^portalmfrqa_[a-f0-9]{12}$/.test(project) && uuid(f.runId),
  );
  await ctx.verifyTarget();
  const accounts = '/api/v1/admin/accounts',
    email = 'qa-major-' + f.runId + '@cabinet-qa.local',
    password = 'Fixture!' + randomBytes(24).toString('base64url');
  const listed = await api(administrator, accounts);
  const org = one(listed.organizations.filter((x) => x.type === 'operator' && x.name === 'NCOC' && x.isMajorOperator));
  assert(uuid(org.id) && listed.organizations.every((x) => x.accounts.every((a) => a.email !== email)));
  assert.equal(
    readSQL(
      project,
      "select count(*) from canonical_major_operator where code='NCOC' and organization_id='" + org.id + "';",
    ),
    '1',
  );
  assert.equal((await ctx.getMail(email)).length, 0);
  const createContext = async () => {
    const c = await ctx.browser.newContext({
      locale: 'en',
      viewport: { width: 1440, height: 900 },
      serviceWorkers: 'block',
    });
    await c.addCookies([{ name: 'NEXT_LOCALE', value: 'en', url: ctx.base }]);
    return c;
  };
  let created, activation, login;
  try {
    const invite = await api(administrator, accounts, {
      method: 'POST',
      status: 201,
      data: { email, fullName: 'SYNTHETIC QA Major ' + f.runId, role: 'operator', organizationId: org.id },
    });
    created = invite.account;
    assert(uuid(created.id) && created.email === email && created.role === 'operator' && created.state === 'invited');
    const message = await eventually(async () => {
      const m = await ctx.getMail(email);
      assert(m.length <= 1);
      return m[0];
    });
    const mail = await ctx.getMailMessage(message.ID);
    assert.equal(one(mail.To).Address, email);
    assert.equal(mail.From.Address, 'no-reply@imbc.local');
    const url = one(
      (mail.Text.match(/http:\/\/[^\s<>"']+/g) ?? [])
        .map((x) => new URL(x))
        .filter(
          (u) =>
            u.origin === ctx.base &&
            u.pathname === '/kc/realms/imbc/login-actions/action-token' &&
            u.searchParams.has('key') &&
            !u.username &&
            !u.password,
        ),
    );
    const bits = one(url.searchParams.getAll('key')).split('.');
    assert.equal(bits.length, 3);
    const action = JSON.parse(Buffer.from(bits[1], 'base64url').toString('utf8'));
    const issuer = ctx.base + '/kc/realms/imbc';
    assert(
      uuid(action.sub) &&
        action.iss === issuer &&
        action.aud === issuer &&
        action.azp === 'imbc-bff' &&
        action.typ === 'execute-actions' &&
        action.eml === email &&
        action.reduri === ctx.base + '/api/auth/login' &&
        Array.isArray(action.rqac) &&
        action.rqac.length === 2 &&
        ['VERIFY_EMAIL', 'UPDATE_PASSWORD'].every((x) => action.rqac.includes(x)) &&
        Number.isInteger(action.exp) &&
        action.exp > Date.now() / 1000,
    );
    assert.equal(
      readSQL(
        project,
        "select count(*) from user_accounts where id='" +
          created.id +
          "' and role='operator' and organization_id='" +
          org.id +
          "' and email='" +
          email +
          "' and state='invited' and idp_subject='" +
          action.sub +
          "';",
      ),
      '1',
    );
    activation = await createContext();
    const a = await activation.newPage();
    await a.goto(url.href);
    const form = a.locator('#kc-passwd-update-form'),
      next = a.locator('a.auth-submit[href*="login-actions/"]');
    await form.or(next).first().waitFor();
    if (!(await form.isVisible())) await next.first().click();
    await form.locator('[name=password-new]').fill(password);
    await form.locator('[name=password-confirm]').fill(password);
    const [updated] = await Promise.all([
      a.waitForResponse(
        (r) =>
          new URL(r.url()).origin === ctx.base &&
          new URL(r.url()).pathname === '/kc/realms/imbc/login-actions/required-action' &&
          r.request().method() === 'POST',
      ),
      form.locator('button[type=submit]').click(),
    ]);
    assert([200, 302, 303].includes(updated.status()));
    await activation.close();
    activation = null;
    const prior = new Set((await ctx.getMail(email)).map((x) => x.ID));
    login = await createContext();
    const p = await login.newPage();
    await p.goto(ctx.base + '/login?logged_out=1');
    const consent = p.waitForRequest((r) => {
      const u = new URL(r.url());
      return (
        u.origin === ctx.base &&
        u.pathname.endsWith('/protocol/openid-connect/auth') &&
        u.searchParams.get('code_challenge_method') === 'S256'
      );
    });
    await p.locator('a[href^="/api/auth/login?"]').click();
    await consent;
    const keys = p.locator('#kc-form-login');
    await keys.locator('[name=username]').fill(email);
    await keys.locator('[name=password]').fill(password);
    const [dispatch] = await Promise.all([
      p.waitForResponse(
        (r) =>
          new URL(r.url()).origin === ctx.base &&
          new URL(r.url()).pathname === '/api/auth/otp/send' &&
          r.request().method() === 'POST',
      ),
      keys.locator('[type=submit]').click(),
    ]);
    assert.equal(dispatch.status(), 202);
    const pending = await read(ctx, p, '/api/auth/me');
    assert.equal(pending.user.id, created.id);
    assert.equal(pending.user.organizationId, org.id);
    assert.equal(challengeKind({ role: 'operator', email, session: pending, dispatch: await dispatch.json() }), 'mail');
    const otp = await eventually(async () => {
      const m = (await ctx.getMail(email)).filter((x) => !prior.has(x.ID));
      assert(m.length <= 1);
      return m[0];
    });
    const full = await ctx.getMailMessage(otp.ID);
    assert.equal(one(full.To).Address, email);
    const code = one([...new Set(full.Subject.match(/\b\d{6}\b/g) ?? [])]);
    await p.locator('input[name=code]').fill(code);
    await p.locator('form:has(input[name=code]) button[type=submit]').click();
    await p.waitForURL((u) => u.origin === ctx.base && ['/auth/responsibility', '/dashboard'].includes(u.pathname));
    if (new URL(p.url()).pathname === '/auth/responsibility') await button(p, en.responsibility.accept).click();
    await p.waitForURL(ctx.base + '/dashboard');
    const major = { page: p, context: login, locale: 'en', role: 'operator' };
    const m = await actor(ctx, major, 'operator');
    assert.equal(m.id, created.id);
    assert.equal(m.organizationId, org.id);
    await work(major, org.id, created.id);
    await ctx.signOut(major);
    login = null;
  } finally {
    if (activation) await activation.close();
    if (login) await login.close();
    if (created) {
      // Re-read the exact, generated login and immutable account+organization before blocking it. Other memberships stay intact.
      await ctx.verifyTarget();
      const all = await api(administrator, accounts);
      const me = one(
        one(all.organizations.filter((x) => x.id === org.id)).accounts.filter(
          (x) => x.id === created.id && x.email === email && x.role === 'operator',
        ),
      );
      if (me.state !== 'blocked')
        await api(administrator, accounts + '/' + me.id + '/block', { method: 'POST', data: {}, status: 200 });
    }
  }
}
