// AUTH-03 / MAN-01 / GEN-08 / NFR-11. No database, mailbox credentials, external provider or user-supplied address.
// The coordinator alone pins the exact public deployment and checks its real API/worker/mail policy.
import { randomBytes, randomInt } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { actor, button, caseNames, choose, en, got, marker, read, uuid } from '../producer-cases/common.mjs';
import { publicOrigin } from './session.mjs';

const ROOT = '/api/v1/admin/accounts',
  commodity = 'qa_synthetic_alpha_v1';
const must = (v, code) => {
  if (!v) throw new Error(code);
};
export function manufacturerIdentity(runId) {
  must(uuid(runId), 'invalid_manufacturer_run');
  for (;;) {
    const s = '9999999' + String(randomInt(10000)).padStart(4, '0');
    const mod = (o) => [...s].reduce((t, c, i) => t + Number(c) * (((i + o) % 11) + 1), 0) % 11;
    const n = mod(0) === 10 ? mod(2) : mod(0);
    if (n < 10)
      return Object.freeze({
        runId,
        email: 'qa-manufacturer-' + runId + '@cabinet-qa.local',
        company: 'Portal QA SYNTHETIC Manufacturer ' + runId,
        bin: s + n,
      });
  }
}
export function ownedRegistration(organizations, f) {
  must(Array.isArray(organizations), 'invalid_directory');
  const fromEmail = organizations.filter((o) => o.accounts?.some((a) => a.email?.toLowerCase() === f.email));
  const named = organizations.filter((o) => o.name === f.company);
  if (!fromEmail.length && !named.length) return null;
  must(
    named.length === 1 && fromEmail.length === 1 && named[0] === fromEmail[0],
    'ambiguous_manufacturer_registration',
  );
  const o = named[0],
    a = o.accounts[0];
  must(
    o.type === 'manufacturer' &&
      uuid(o.id) &&
      o.accounts.length === 1 &&
      a.email === f.email &&
      a.role === 'manufacturer' &&
      uuid(a.id),
    'unowned_manufacturer_registration',
  );
  return { id: a.id, organizationId: o.id, state: a.state, lastSignInAt: a.lastSignInAt };
}
// Resolves intended recipient and use only. Keycloak authenticates the signature and single use on navigation;
// invitedSubject independently ties the opaque IdP subject to the newly invited account BEFORE navigation.
export function activationSubject(link, f, base, now = Date.now() / 1000) {
  must(
    base === publicOrigin && uuid(f.runId) && f.email === 'qa-manufacturer-' + f.runId + '@cabinet-qa.local',
    'invalid_activation_target',
  );
  try {
    const u = new URL(link),
      key = u.searchParams.getAll('key');
    must(
      u.origin === base &&
        !u.username &&
        !u.password &&
        !u.hash &&
        u.pathname === '/kc/realms/imbc/login-actions/action-token' &&
        key.length === 1 &&
        [...u.searchParams.keys()].length === 1 &&
        key[0].length <= 8192,
      'invalid_activation_link',
    );
    const p = key[0].split('.');
    must(p.length === 3 && p.every((x) => /^[a-z0-9_-]+$/i.test(x)), 'invalid_activation_token');
    const [h, c] = p.slice(0, 2).map((x) => JSON.parse(Buffer.from(x, 'base64url').toString('utf8'))),
      issuer = base + '/kc/realms/imbc';
    must(
      h.alg === 'HS512' &&
        h.typ === 'JWT' &&
        typeof h.kid === 'string' &&
        h.kid.length > 0 &&
        c.iss === issuer &&
        c.aud === issuer &&
        c.azp === 'imbc-bff' &&
        c.typ === 'execute-actions' &&
        c.eml === f.email &&
        uuid(c.sub) &&
        c.reduri === base + '/api/auth/login' &&
        Number.isSafeInteger(c.exp) &&
        Number.isSafeInteger(c.iat) &&
        c.iat <= now + 60 &&
        c.exp > now &&
        c.exp > c.iat &&
        c.exp - c.iat <= 259200 &&
        Array.isArray(c.rqac) &&
        c.rqac.length === 2 &&
        c.rqac.includes('UPDATE_PASSWORD') &&
        c.rqac.includes('VERIFY_EMAIL'),
      'invalid_activation_claims',
    );
    return c.sub;
  } catch {
    throw new Error('invalid_manufacturer_activation');
  }
}
const same = (p, base) => {
  must(new URL(p.url()).origin === base, 'wrong_browser_origin');
};
const event = (p, base, path, method, extra = () => true) =>
  p.waitForResponse(
    (r) => {
      const u = new URL(r.url());
      return u.origin === base && u.pathname === path && r.request().method() === method && extra(r.request());
    },
    { timeout: 45000 },
  );
async function poll(fn, err) {
  for (let i = 0; i < 34; i++) {
    const v = await fn();
    if (v) return v;
    if (i < 33) await delay(900);
  }
  throw Error(err);
}
async function stopSession(ctx, s) {
  if (!s) return;
  try {
    await ctx.signOut(s);
  } catch {
    await s.context.close().catch(() => {});
    throw Error('synthetic_logout_unverified');
  }
}
export function publicManufacturerProvision(ctx) {
  const f = manufacturerIdentity(ctx.runId);
  let phase = 'fresh',
    admin = null,
    owner = null,
    outsider = null,
    registration = null,
    activation = null,
    account = null,
    fixture = null,
    posted = false;
  const sameCtx = (c) =>
    must(
      c === ctx && c.runId === f.runId && ctx.base === publicOrigin && caseNames.some((x) => ctx.writeCases?.has(x)),
      'invalid_manufacturer_provision_scope',
    );
  async function target(c, isolate = false) {
    sameCtx(c);
    for (const name of [
      'verifyTarget',
      'verifyManufacturerIsolation',
      'invitedSubject',
      'readMailbox',
      'newOwnedContext',
      'signIn',
      'signOut',
    ])
      must(typeof ctx[name] === 'function', 'missing_protected_operator');
    must((await ctx.verifyTarget()) !== false, 'public_revision_refused');
    if (isolate) must((await ctx.verifyManufacturerIsolation()) === true, 'external_provider_or_delivery_not_isolated');
  }
  const lookup = async () => ownedRegistration((await read(ctx, admin.page, ROOT)).organizations, f);
  async function getAdmin() {
    if (admin) return admin;
    admin = await ctx.signIn('administrator', 'en');
    await actor(ctx, admin, 'administrator');
    return admin;
  }
  async function discardContexts() {
    let ok = true;
    for (const c of [activation, registration])
      try {
        await c?.close();
      } catch {
        ok = false;
      }
    activation = registration = null;
    if (!ok) throw Error('ephemeral_context_close_failed');
  }
  async function stop() {
    const problems = [];
    const wrap = async (label, fn) => {
      try {
        await fn();
      } catch {
        problems.push(label);
      }
    };
    await wrap('browser_close', discardContexts);
    if (posted)
      await wrap('block_owned_account', async () => {
        await target(ctx);
        await getAdmin();
        const entry = await lookup();
        must(
          entry && (!account || (entry.id === account.id && entry.organizationId === account.organizationId)),
          'unverified_post_registration',
        );
        must(['active', 'invited', 'blocked'].includes(entry.state), 'unexpected_manufacturer_state');
        if (!account) account = entry;
        if (entry.state !== 'blocked') {
          await target(ctx);
          same(admin.page, ctx.base);
          const resp = await admin.page.request.post(ctx.base + ROOT + '/' + entry.id + '/block', {
            headers: { origin: ctx.base },
            maxRedirects: 0,
            timeout: 25000,
          });
          must(resp.status() === 200, 'owned_block_failed');
          const body = (await resp.json()).account;
          must(
            body.id === entry.id && body.email === f.email && body.role === 'manufacturer' && body.state === 'blocked',
            'invalid_owned_block_receipt',
          );
        }
        const after = await lookup();
        must(
          after?.state === 'blocked' && after.id === entry.id && after.organizationId === entry.organizationId,
          'missing_blocked_registration',
        );
        if (owner) {
          for (const p of ['/api/auth/me', '/api/v1/profiles/own']) {
            const r = await owner.page.request.get(ctx.base + p, { maxRedirects: 0, timeout: 12000 });
            must(r.status() === 401, 'owned_session_not_revoked');
          }
        }
      });
    await wrap('owner_context', async () => {
      await owner?.context.close();
    });
    owner = null;
    await wrap('outsider_logout', () => stopSession(ctx, outsider));
    outsider = null;
    await wrap('admin_logout', () => stopSession(ctx, admin));
    admin = null;
    phase = 'closed';
    if (problems.length) throw Error('owned_manufacturer_cleanup_unverified_' + problems.join('_'));
  }
  async function open(c) {
    sameCtx(c);
    must(phase === 'fresh', 'manufacturer_provision_already_used');
    phase = 'opening';
    try {
      await target(c, true);
      await getAdmin();
      must(!(await lookup()), 'preexisting_manufacturer_identity');
      const init = await ctx.readMailbox(f.email);
      must(Array.isArray(init) && init.length === 0, 'preexisting_manufacturer_mail');
      // No creation/retirement of dictionary entries by this scenario; a missing accepted fixture blocks the run before registration.
      const dict = await read(
        ctx,
        admin.page,
        '/api/v1/dictionaries/commodity_type/entries?status=active&q=' + commodity,
      );
      must(
        dict.items.filter((x) => x.code === commodity && x.retiredAt === null && uuid(x.id)).length === 1,
        'missing_synthetic_commodity',
      );
      registration = await ctx.newOwnedContext();
      const rp = await registration.newPage();
      const [terms] = await Promise.all([
        event(rp, ctx.base, '/api/v1/registrations/terms', 'GET'),
        rp.goto(ctx.base + '/register'),
      ]);
      must(terms.status() === 200, 'registration_terms_unavailable');
      const nda = (await terms.json())?.nda;
      must(
        Number.isSafeInteger(nda?.version) &&
          nda.version > 0 &&
          typeof nda.body === 'string' &&
          nda.body.trim().length > 0,
        'invalid_registration_terms',
      );
      same(rp, ctx.base);
      const form = rp.locator('#auth-register-form');
      const fields = { companyName: f.company, bin: f.bin, email: f.email, heardAboutUs: 'SYNTHETIC QA ' + f.runId };
      for (const [name, value] of Object.entries(fields)) await form.locator('input[name="' + name + '"]').fill(value);
      for (const name of ['acceptPlatformTerms', 'acceptPersonalData', 'acceptNda'])
        await form.locator('input[name="' + name + '"]').check();
      await target(c, true);
      posted = true;
      const [sent] = await Promise.all([
        event(rp, ctx.base, '/api/v1/registrations', 'POST', (req) => {
          const b = req.postDataJSON();
          return (
            Object.entries(fields).every(([k, v]) => b[k] === v) &&
            b.acceptPlatformTerms === true &&
            b.acceptPersonalData === true &&
            b.ndaVersion === nda.version
          );
        }),
        form.locator('button[type=submit]').click(),
      ]);
      if (sent.status() !== 202) {
        if ([400, 403, 409, 429].includes(sent.status())) posted = false;
        throw Error('new_registration_refused');
      }
      await registration.close();
      registration = null;
      account = await poll(async () => {
        const u = await lookup();
        if (u) must(u.state === 'invited' && u.lastSignInAt === null, 'synthetic_account_not_fresh');
        return u;
      }, 'missing_new_invitation');
      const link = await poll(async () => {
        const msgs = await ctx.readMailbox(f.email);
        must(Array.isArray(msgs), 'invalid_synthetic_mail');
        const active = msgs.filter((x) => typeof x.action === 'string' && x.action.length > 0);
        must(active.length <= 1, 'ambiguous_activation_mail');
        if (active.length) must(typeof active[0].id === 'string' && active[0].id.length > 0, 'unidentified_activation');
        return active[0]?.action;
      }, 'no_synthetic_activation');
      const subject = activationSubject(link, f, ctx.base);
      await target(c, true);
      must(
        (await ctx.invitedSubject({ email: f.email, id: account.id, organizationId: account.organizationId })) ===
          subject,
        'subject_not_owned',
      );
      activation = await ctx.newOwnedContext();
      const ap = await activation.newPage();
      await ap.goto(link);
      same(ap, ctx.base);
      const reset = ap.locator('#kc-passwd-update-form'),
        next = ap.locator('a.auth-submit[href*="login-actions/"]');
      await reset.or(next).first().waitFor();
      if (!(await reset.isVisible())) {
        const href = await next.first().getAttribute('href'),
          url = new URL(href, ctx.base);
        must(
          url.origin === ctx.base && url.pathname.startsWith('/kc/realms/imbc/login-actions/'),
          'foreign_activation_continue',
        );
        await next.first().click();
      }
      const password = 'Qa!2-' + randomBytes(32).toString('base64url');
      await reset.locator('input[name=password-new]').fill(password);
      await reset.locator('input[name=password-confirm]').fill(password);
      await target(c, true);
      same(ap, ctx.base);
      const [set] = await Promise.all([
        event(ap, ctx.base, '/kc/realms/imbc/login-actions/required-action', 'POST'),
        reset.locator('button[type=submit]').click(),
      ]);
      must([200, 302, 303].includes(set.status()), 'manufacturer_activation_refused');
      await activation.close();
      activation = null;
      await target(c, true);
      owner = await ctx.signIn('manufacturer', 'en', {
        email: f.email,
        id: account.id,
        role: 'manufacturer',
        password,
      });
      const who = await actor(ctx, owner, 'manufacturer');
      must(
        who.id === account.id && who.organizationId === account.organizationId && who.email === f.email,
        'unowned_manufacturer_session',
      );
      const profile = await read(ctx, owner.page, '/api/v1/profiles/own');
      must(
        uuid(profile.profileId) &&
          profile.bin === f.bin &&
          profile.organizationName === f.company &&
          profile.status === 'draft',
        'unowned_initial_profile',
      );
      if (ctx.writeCases.has('anonymous-manufacturer-inquiry')) {
        outsider = await ctx.signIn('manufacturer', 'en');
        const other = await actor(ctx, outsider, 'manufacturer');
        must(
          outsider.context !== owner.context &&
            other.id !== who.id &&
            other.organizationId !== who.organizationId &&
            typeof other.email === 'string' &&
            /@[^@]+\.local$/i.test(other.email),
          'unverified_outsider_fixture',
        );
      }
      fixture = Object.freeze({
        ...f,
        profileId: profile.profileId,
        owner,
        outsider,
        commodityCode: commodity,
        preparePublication: async (s) => {
          must(phase === 'ready' && ctx.writeCases.has('manufacturer-profile-review'), 'not_owned_publication');
          await target(ctx, true);
          await actor(ctx, s, 'expert');
          const own = await read(ctx, owner.page, '/api/v1/profiles/own');
          must(
            own.profileId === profile.profileId && own.bin === f.bin && own.status === 'verified',
            'profile_not_reviewed',
          );
          const p = s.page,
            route = '/api/v1/profiles/' + profile.profileId + '/due-diligence';
          const dd = await got(ctx, p, route, 'GET', () =>
            p.goto(ctx.base + '/imbc/profiles/' + profile.profileId + '/due-diligence'),
          );
          must(!dd.record?.result, 'existing_diligence_decision');
          await button(p, en.diligence.overrideTitle).click();
          await choose(p, p.locator('#diligence-choice'), en.diligence.results.green);
          await p.locator('#diligence-comment').fill(marker(f, 'UAT fixture only, no provider'));
          await target(ctx, true);
          await got(ctx, p, route + '/override', 'PUT', () => p.locator('button[form="diligence-editor"]').click());
        },
      });
      const initial = admin;
      admin = null;
      await stopSession(ctx, initial);
      phase = 'ready';
      return fixture;
    } catch (error) {
      await stop();
      throw Error(/^[a-z_]{3,100}$/.test(error?.message ?? '') ? error.message : 'manufacturer_provision_failed');
    }
  }
  async function close(c, item) {
    sameCtx(c);
    must(
      phase === 'ready' && fixture !== null && item === fixture && item.profileId === fixture.profileId,
      'foreign_manufacturer_cleanup',
    );
    phase = 'closing';
    await stop();
  }
  return { open, close };
}
