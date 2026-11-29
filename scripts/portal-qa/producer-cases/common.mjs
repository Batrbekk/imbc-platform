import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
export const en = JSON.parse(readFileSync(new URL('../../../apps/web/messages/en.json', import.meta.url), 'utf8'));
export const caseNames = [
  'manufacturer-profile-review',
  'anonymous-manufacturer-inquiry',
  'confirmed-cooperation',
  'manufacturer-survey',
];
export const uuid = (v) => typeof v === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v);
export async function ownedFixture(ctx, name, f) {
  assert(caseNames.includes(name) && ctx.writeCases?.has(name), 'case not opted in');
  assert(
    f && uuid(ctx.runId) && f.runId === ctx.runId && uuid(f.profileId) && /^9999999\d{5}$/.test(f.bin),
    'foreign fixture',
  );
  const digits = [...f.bin.slice(0, 11)].map(Number),
    mod = (o) => digits.reduce((sum, n, i) => sum + n * (((i + o) % 11) + 1), 0) % 11;
  const check = mod(0) === 10 ? mod(2) : mod(0);
  assert(check < 10 && check === Number(f.bin[11]), 'invalid synthetic BIN');
  assert(
    f.email === 'qa-manufacturer-' + ctx.runId + '@cabinet-qa.local' &&
      f.company === 'Portal QA SYNTHETIC Manufacturer ' + ctx.runId,
    'foreign registration',
  );
  const origin = new URL(ctx.base);
  assert(
    origin.origin === ctx.base &&
      !origin.username &&
      !origin.password &&
      (origin.protocol === 'https:' ||
        (origin.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(origin.hostname))),
    'untrusted browser origin',
  );
  await ctx.verifyTarget();
  return f;
}
export const button = (p, label) => p.getByRole('button', { name: label, exact: true });
export const field = (p, path) => p.locator('[id$="profile-' + path.replaceAll('.', '-') + '"]:visible').first();
export async function got(ctx, page, path, method, click, status = 200) {
  const [response] = await Promise.all([
    page.waitForResponse(
      (r) =>
        new URL(r.url()).origin === ctx.base && new URL(r.url()).pathname === path && r.request().method() === method,
    ),
    click(),
  ]);
  assert.equal(
    response.status(),
    status,
    'Unexpected HTTP status for ' + method + ' ' + path.replace(/[a-f0-9-]{36}/g, ':owned'),
  );
  return response.json();
}
// Only read the current origin, within the same authenticated tab and target guard as the UI.
export async function read(ctx, page, path, expected = 200) {
  assert(/^\/api\/(?:auth\/me|v1\/)/.test(path) && !path.includes('://') && new URL(page.url()).origin === ctx.base);
  const response = await page.evaluate(async (path) => {
    const r = await fetch(path, { credentials: 'same-origin', cache: 'no-store', redirect: 'error' });
    return { status: r.status, body: await r.json() };
  }, path);
  assert(
    (Array.isArray(expected) ? expected : [expected]).includes(response.status),
    'Scoped read returned unexpected status',
  );
  return response.body;
}
export async function actor(ctx, session, role) {
  assert(session?.page && session.context === session.page.context());
  let p = session.page;
  if (p.url() === 'about:blank') await p.goto(ctx.base + '/');
  const m = await read(ctx, p, '/api/auth/me');
  assert.equal(m.user.role, role);
  assert(m.gates.mfa && m.gates.responsibility);
  return m.user;
}
export async function participants(ctx, f, roles, work) {
  const made = [],
    sessions = { owner: f.owner };
  try {
    for (const role of roles)
      if (role !== 'owner') {
        sessions[role] = f.sessions?.[role] ?? (await ctx.signIn(role === 'majorOperator' ? 'operator' : role, 'en'));
        if (!f.sessions?.[role]) made.push(sessions[role]);
      }
    assert(
      Object.values(sessions).every((x) => x?.page) &&
        new Set(Object.values(sessions).map((x) => x.context)).size === Object.keys(sessions).length,
      'independent contexts required',
    );
    const mine = await actor(ctx, f.owner, 'manufacturer');
    assert.equal(mine.email, f.email);
    const own = await read(ctx, f.owner.page, '/api/v1/profiles/own');
    assert.equal(own.profileId, f.profileId);
    assert.equal(own.bin, f.bin);
    assert.equal(own.organizationName, f.company);
    for (const role of roles)
      if (role !== 'owner') await actor(ctx, sessions[role], role === 'majorOperator' ? 'operator' : role);
    return await work(sessions);
  } finally {
    let failed = false;
    for (const s of made.reverse()) {
      try {
        await s.page.keyboard.press('Escape');
        await ctx.signOut(s);
      } catch {
        failed = true;
        await s.context.close().catch(() => {});
      }
    }
    if (failed) throw Error('participant_signout_incomplete');
  }
}
export async function choose(p, trigger, label) {
  await trigger.press('Enter');
  const opt = p.getByRole('option', { name: label, exact: typeof label === 'string' });
  try {
    await opt.waitFor({ state: 'visible' });
    assert(await opt.isEnabled(), 'choice must be enabled');
    // The fixed height Base UI popup may scroll or animate under the mouse. Navigate its actual active option.
    const n = await p.getByRole('option').count();
    let active = false;
    for (let i = 0; i <= n + 1; i++) {
      active = await opt.evaluate(
        (el) =>
          el.hasAttribute('data-highlighted') ||
          el === document.activeElement ||
          (el.id && el.closest('[role=listbox]')?.getAttribute('aria-activedescendant') === el.id),
      );
      if (active) break;
      await p.keyboard.press(i === 0 ? 'Home' : 'ArrowDown');
    }
    assert(active, 'target option did not receive keyboard focus');
    await p.keyboard.press('Enter');
    await opt.waitFor({ state: 'hidden' });
    const selected = await trigger.innerText();
    assert(
      typeof label === 'string' ? selected.trim() === label : label.test(selected),
      'chosen label does not match the visible selection',
    );
  } catch (error) {
    // Bounded, nonidentifying diagnostics only; never copy the DOM, labels, URLs, or browser error messages.
    const count = await opt.count();
    error.safeChoice = {
      found: count,
      expanded: (await trigger.getAttribute('aria-expanded')) === 'true',
      visible: count === 1 && (await opt.isVisible()),
      disabled: count === 1 && !(await opt.isEnabled()),
      visibleOptions: await p.getByRole('option').count(),
    };
    throw error;
  }
}
export async function pageCard(ctx, p, f) {
  const c = await got(ctx, p, '/api/v1/catalog/companies/' + f.profileId, 'GET', () =>
    p.goto(ctx.base + '/companies/' + f.profileId),
  );
  assert.equal(c.profileId, f.profileId);
  assert.equal(c.view, 'public');
  assert.equal(c.bin, f.bin);
  await p.locator('main').getByText(f.bin, { exact: false }).first().waitFor();
  return c;
}
export const marker = (f, s) => 'SYNTHETIC ' + s + ' ' + f.runId;
