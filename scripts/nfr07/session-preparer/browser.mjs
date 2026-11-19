import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import en from '../../../apps/api/src/mail/messages/en.json' with { type: 'json' };
import kk from '../../../apps/api/src/mail/messages/kk.json' with { type: 'json' };
import ru from '../../../apps/api/src/mail/messages/ru.json' with { type: 'json' };
import { markerPath } from '../contract.mjs';
import { need, Refusal, checkActor, checkMarkers, cookie } from './core.mjs';

const auth = '/api/auth',
  realm = '/kc/realms/imbc/';
const ms = (n) => new Promise((resolve) => setTimeout(resolve, n));
async function limitedJson(url) {
  const r = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(7000),
    headers: { accept: 'application/json' },
    cache: 'no-store',
  });
  need(r.status === 200 && r.headers.get('content-type')?.includes('application/json'), 'local-json-unavailable');
  let n = 0;
  const chunks = [];
  try {
    for await (const chunk of r.body) {
      n += chunk.length;
      need(n <= 512 * 1024, 'local-response-too-large');
      chunks.push(chunk);
    }
  } catch {
    await r.body?.cancel().catch(() => {});
    throw new Refusal('local-response-unreadable');
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
export function checkMailPage(body, allowed) {
  need(Array.isArray(body?.messages) && body.messages.length <= 40, 'mailpit-response-invalid');
  const ids = new Set();
  for (const m of body.messages) {
    const to = m.To;
    need(
      Array.isArray(to) &&
        to.length === 1 &&
        Array.isArray(m.Cc ?? []) &&
        !(m.Cc ?? []).length &&
        Array.isArray(m.Bcc ?? []) &&
        !(m.Bcc ?? []).length &&
        typeof to[0]?.Address === 'string' &&
        allowed.has(to[0].Address) &&
        typeof m.ID === 'string' &&
        m.ID.length > 0 &&
        m.ID.length <= 128 &&
        !ids.has(m.ID),
      'mailpit-not-exclusive-to-cohort',
    );
    ids.add(m.ID);
  }
  return body.messages;
}
const subjectTemplates = Object.freeze(
  Object.fromEntries(Object.entries({ en, kk, ru }).map(([locale, doc]) => [locale, doc.templates['NOT-02'].subject])),
);
export function freshCode(messages, previous, email, locale) {
  need(Object.hasOwn(subjectTemplates, locale), 'unknown-pending-user-locale');
  const news = messages.filter((m) => !previous.has(m.ID));
  if (!news.length) return null;
  need(
    news.length === 1 && news[0].To.length === 1 && news[0].To[0].Address === email,
    'ambiguous-or-foreign-new-mail',
  );
  const [pre, post, ...extra] = subjectTemplates[locale].split('{code}');
  const subject = news[0].Subject;
  need(post !== undefined && !extra.length && typeof subject === 'string', 'not-exact-localized-sign-in-mail');
  const code = subject.slice(pre.length, pre.length + 6);
  need(/^[0-9]{6}$/.test(code) && subject === pre + code + post, 'not-exact-localized-sign-in-mail');
  return code;
}
const authorize = realm + 'protocol/openid-connect/auth',
  callbackPath = auth + '/callback',
  clientId = 'imbc-bff';
const once = (u, k) => (u.searchParams.getAll(k).length === 1 ? u.searchParams.get(k) : null);
const token43 = (v) => typeof v === 'string' && /^[a-zA-Z0-9_-]{43}$/.test(v);
export function flowObserver(origin) {
  let state = null,
    phase = 'new';
  const invalidate = () => {
    state = null;
    phase = 'invalid';
  };
  function observe(request, top) {
    try {
      const u = new URL(request.url());
      if ((u.protocol === 'http:' || u.protocol === 'https:') && u.origin !== origin) return invalidate();
      if (u.pathname !== authorize && u.pathname !== callbackPath) {
        if (/\/protocol\/openid-connect\/auth\/?$/.test(u.pathname)) invalidate();
        return;
      }
      need(
        u.origin === origin &&
          request.method() === 'GET' &&
          top &&
          request.isNavigationRequest() &&
          !u.hash &&
          !u.username &&
          !u.password,
        'invalid-oidc-navigation',
      );
      if (u.pathname === authorize) {
        const parent = request.redirectedFrom(),
          prev = parent && new URL(parent.url());
        need(
          phase === 'new' &&
            parent?.method() === 'GET' &&
            prev?.origin === origin &&
            prev.pathname === auth + '/login' &&
            once(u, 'client_id') === clientId &&
            once(u, 'response_type') === 'code' &&
            once(u, 'scope') === 'openid email profile' &&
            once(u, 'code_challenge_method') === 'S256' &&
            token43(once(u, 'code_challenge')) &&
            token43(once(u, 'state')) &&
            once(u, 'redirect_uri') === origin + callbackPath,
          'invalid-oidc-authorization',
        );
        state = once(u, 'state');
        phase = 'authorized';
      } else {
        const code = once(u, 'code');
        need(
          phase === 'authorized' &&
            once(u, 'state') === state &&
            typeof code === 'string' &&
            /^[a-zA-Z0-9._~-]{1,2048}$/.test(code) &&
            !u.searchParams.has('error') &&
            (!u.searchParams.has('iss') || once(u, 'iss') === origin + realm.slice(0, -1)),
          'invalid-oidc-callback',
        );
        phase = 'matched';
        state = null;
      }
    } catch {
      invalidate();
    }
  }
  return { observe, invalidate, authorized: () => phase === 'authorized', matched: () => phase === 'matched' };
}
export function checkBrandedForm(origin, displayUrl, actionUrl, method, flow, branded, denied) {
  const displayed = new URL(displayUrl),
    action = new URL(actionUrl, displayUrl);
  // The production e8 Keycloak theme calls history.replaceState('/login') before it renders the native form.
  // Only the observed BFF redirect chain proves OIDC; the displayed pathname is never evidence by itself.
  const cosmetic = displayed.pathname === '/login' && !displayed.search && !displayed.hash;
  const original = displayed.pathname === authorize || displayed.pathname === realm + 'login-actions/authenticate';
  need(
    displayed.origin === origin &&
      (cosmetic || original) &&
      typeof actionUrl === 'string' &&
      actionUrl.length > 0 &&
      method?.toLowerCase() === 'post' &&
      action.origin === origin &&
      !action.username &&
      !action.password &&
      !action.hash &&
      action.pathname === realm + 'login-actions/authenticate' &&
      flow.authorized() &&
      branded &&
      !denied,
    'branded-pkce-not-observed',
  );
}
export async function forwardRequest({
  c,
  a,
  enrollment,
  request,
  pendingMe,
  events,
  flow,
  baseline,
  debit,
  proceed,
  now = Date.now,
}) {
  const origin = c.intent.target,
    u = new URL(request.url());
  need(u.origin === origin && now() < c.intent.approvedWindowUntilUnixMs, 'blocked-origin-or-window-ended');
  if (u.pathname === auth + '/otp/send' && request.method() === 'POST') {
    need(flow.matched() && enrollment && ++events.sends === 1, 'unexpected-otp-send');
    const m = await pendingMe();
    need(
      m.user?.id === a.accountId &&
        m.user?.organizationId === a.organizationId &&
        m.user?.email === a.email &&
        m.user?.role === a.role &&
        m.user?.organizationType === a.role &&
        Object.hasOwn(subjectTemplates, m.user.locale) &&
        m.otpDelivery === 'email' &&
        m.gates?.mfa === false &&
        m.gates?.responsibility === true &&
        [false, undefined].includes(m.gates?.initialNdaRequired),
      'wrong-pending-otp-actor',
    );
    events.locale = m.user.locale;
    events.baseline = await baseline();
    return await debit(() => {
      need(
        flow.matched() && events.sends === 1 && now() < c.intent.approvedWindowUntilUnixMs,
        'dispatch-context-changed',
      );
      return proceed();
    });
  }
  if (u.pathname === auth + '/otp/verify' && request.method() === 'POST')
    need(
      flow.matched() && enrollment && events.codeEntered === true && ++events.verifies === 1,
      'unexpected-otp-verify',
    );
  return await proceed();
}
async function api(ctx, origin, path, expected = 200) {
  const r = await ctx.request.get(origin + path, { maxRedirects: 0, timeout: 7000, failOnStatusCode: false });
  try {
    need(r.status() === expected, 'bff-api-status');
    if (expected !== 200) return;
    need(r.headers()['content-type']?.includes('application/json'), 'bff-json-required');
    return await r.json();
  } finally {
    await r.dispose();
  }
}
async function cachedDigest(file) {
  const h = createHash('sha256');
  for await (const b of createReadStream(file)) h.update(b);
  return h.digest('hex');
}
const safeEq = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
export async function browserDriver(c) {
  const origin = c.intent.target,
    mail = c.intent.mailpit;
  const markers = () =>
    Promise.all([limitedJson(origin + markerPath(c.intent.cohort)), limitedJson(mail + markerPath(c.intent.cohort))]);
  // Check both local edge identities before launching Chrome or presenting credentials.
  checkMarkers(c, ...(await markers()));
  const require = createRequire(import.meta.url);
  for (const pkg of ['playwright', 'playwright-core']) {
    const local = fileURLToPath(new URL('./node_modules/' + pkg + '/package.json', import.meta.url));
    need(
      require.resolve(pkg + '/package.json') === local && require(local).version === '1.62.1',
      'local-locked-playwright-required',
    );
  }
  need(require('playwright/package.json').version === '1.62.1', 'pinned-playwright-required');
  const { chromium } = require('playwright');
  const executable = chromium.executablePath();
  need((await cachedDigest(executable)) === c.intent.browserSha256, 'browser-binary-hash');
  // Non-bypassed traffic reaches a private deny-only endpoint; it never forwards or resolves a destination.
  const deny = http.createServer((req, res) => {
    res.writeHead(403);
    res.end();
  });
  deny.on('connect', (req, s) => s.destroy());
  deny.on('upgrade', (req, s) => s.destroy());
  await new Promise((resolve, reject) => {
    deny.once('error', reject);
    deny.listen({ port: 0, host: '127.0.0.1', exclusive: true }, resolve);
  });
  let browser, closing;
  const close = () =>
    (closing ??= (async () => {
      try {
        if (browser) await browser.close();
      } finally {
        await new Promise((resolve, reject) => deny.close((e) => (e ? reject(e) : resolve())));
      }
    })());
  try {
    browser = await chromium.launch({
      executablePath: executable,
      headless: true,
      chromiumSandbox: true,
      timeout: 25000,
      env: { HOME: process.env.HOME, PATH: '/usr/bin:/bin', TZ: 'UTC' },
      args: [
        '--disable-background-networking',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-quic',
        '--disable-extensions',
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
        '--proxy-server=http://127.0.0.1:' + deny.address().port,
        '--proxy-bypass-list=<-loopback>;' + origin,
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
      ],
    });
  } catch {
    await close();
    throw new Refusal('local-browser-unavailable');
  }
  const ctxOpts = { serviceWorkers: 'block', ignoreHTTPSErrors: false, acceptDownloads: false };
  const allowed = new Set(c.accounts.map((a) => a.email));
  const list = async () => checkMailPage(await limitedJson(mail + '/api/v1/messages?limit=40'), allowed);
  async function facts(ctx, i) {
    return {
      me: await api(ctx, origin, auth + '/me'),
      own: c.accounts[i].role === 'manufacturer' ? await api(ctx, origin, '/api/v1/profiles/own') : null,
      sections: c.accounts[i].role === 'manufacturer' ? await api(ctx, origin, '/api/v1/profiles/own/sections') : null,
    };
  }
  async function login(i, device, debit) {
    const a = c.accounts[i],
      home = a.role === 'manufacturer' ? '/profile' : '/dashboard',
      enrollment = !device;
    const ctx = await browser.newContext(ctxOpts);
    const events = { sends: 0, verifies: 0 },
      flow = flowObserver(origin);
    let denied = false,
      logout = false,
      branded = false;
    try {
      if (device) await ctx.addCookies([cookie(c, device, c.deviceName, Date.now())]);
      const initial = await ctx.cookies();
      need(
        enrollment
          ? initial.length === 0
          : initial.length === 1 && initial[0].name === c.deviceName && initial[0].value === device.value,
        'context-not-clean',
      );
      await api(ctx, origin, auth + '/me', 401);
      await ctx.routeWebSocket('**/*', (s) => {
        denied = true;
        s.close();
      });
      const page = await ctx.newPage();
      page.setDefaultTimeout(18_000);
      ctx.on('page', (other) => {
        if (other !== page) flow.invalidate();
      });
      // Context-level request events also see redirect hops (Playwright routes alone do not).
      ctx.on('request', (r) => {
        let top = false;
        try {
          top = r.isNavigationRequest() && r.frame() === page.mainFrame();
        } catch {}
        flow.observe(r, top);
      });
      await ctx.route('**/*', async (route) => {
        try {
          need(!denied, 'previous-route-refusal');
          await forwardRequest({
            c,
            a,
            enrollment,
            request: route.request(),
            pendingMe: () => api(ctx, origin, auth + '/me'),
            events,
            flow,
            baseline: async () => new Set((await list()).map((x) => x.ID)),
            debit,
            proceed: () => route.continue(),
          });
        } catch {
          denied = true;
          flow.invalidate();
          await route.abort().catch(() => {});
        }
      });
      page.on('response', (r) => {
        const u = new URL(r.url());
        if (
          u.origin === origin &&
          u.pathname.startsWith('/kc/resources/') &&
          u.pathname.includes('/login/imbc/') &&
          r.status() === 200
        )
          branded = true;
        if (
          u.origin === origin &&
          u.pathname === auth + '/logout' &&
          r.request().method() === 'POST' &&
          r.status() === 200
        )
          logout = true;
      });
      need(
        (await page.goto(origin + '/login?logged_out=1', { waitUntil: 'domcontentloaded' }))?.status() === 200,
        'branded-login-unavailable',
      );
      await page.locator('a[href^="/api/auth/login?"]').click();
      const form = page.locator('#kc-form-login');
      await form.locator('#username').waitFor();
      await page.locator('img[src*="imbc-logo"]').first().waitFor();
      checkBrandedForm(
        origin,
        page.url(),
        await form.getAttribute('action'),
        await form.getAttribute('method'),
        flow,
        branded,
        denied,
      );
      await form.locator('#username').fill(a.email);
      await form.locator('#password').fill(a.password);
      if (enrollment) {
        const [resp] = await Promise.all([
          page.waitForResponse((r) => r.url() === origin + auth + '/otp/send' && r.request().method() === 'POST'),
          form.locator('button[type="submit"]').click(),
        ]);
        need(resp.status() === 202 && (await resp.json()).sent === true && !denied, 'otp-not-sent-stop');
        const field = page.locator('#email-code');
        await field.waitFor();
        let code = null;
        for (let attempt = 0; attempt < 18 && !code; attempt++) {
          code = freshCode(await list(), events.baseline, a.email, events.locale);
          if (!code) await ms(600);
        }
        need(code, 'otp-mail-not-received');
        need(flow.matched() && !denied, 'login-flow-incomplete');
        await field.fill(code);
        events.codeEntered = true;
        code = null;
        const [verified] = await Promise.all([
          page.waitForResponse((r) => r.url() === origin + auth + '/otp/verify' && r.request().method() === 'POST'),
          page.locator('form:has(#email-code) button[type="submit"]').click(),
        ]);
        need(verified.status() === 200, 'otp-not-verified');
      } else await form.locator('button[type="submit"]').click();
      await page.waitForURL((u) => u.origin === origin && u.pathname === home);
      const f = await facts(ctx, i);
      checkActor(c, i, f.me, f.own, f.sections);
      const cookies = await ctx.cookies(origin);
      const take = (name) => {
        const matches = cookies.filter((x) => x.name === name);
        need(matches.length === 1, 'missing-or-duplicate-cookie');
        return cookie(c, matches[0], name, Date.now());
      };
      need(flow.matched() && branded && !denied, 'login-flow-incomplete');
      if (!enrollment) {
        need(
          events.sends === 0 && events.verifies === 0 && take(c.deviceName).value === device.value,
          'unexpected-mfa-on-remembered',
        );
        return {
          ...f,
          onlyExpectedDevice: true,
          anonymousBefore: true,
          oidcPkce: flow.matched(),
          branded,
          callback: flow.matched(),
          noOtp: true,
          session: take(c.cookieName),
        };
      }
      const minted = take(c.deviceName);
      await page.getByRole('button', { name: a.email, exact: false }).click();
      await page.waitForURL(
        (u) => u.origin === origin && u.pathname === '/login' && u.searchParams.get('logged_out') === '1',
      );
      await api(ctx, origin, auth + '/me', 401);
      const after = await ctx.cookies(origin);
      need(
        logout &&
          events.sends === 1 &&
          events.verifies === 1 &&
          !denied &&
          !after.some((k) => k.name === c.cookieName) &&
          safeEq(
            after.filter((k) => k.name === c.deviceName).map((k) => k.value),
            [minted.value],
          ),
        'logout-or-device-persistence-not-proven',
      );
      return {
        ...f,
        oidcPkce: flow.matched(),
        branded,
        callback: flow.matched(),
        sent: true,
        verified: true,
        logout401: true,
        device: minted,
        afterLogoutDevice: minted.value,
      };
    } finally {
      await ctx.close();
    }
  }
  return {
    markers,
    enroll: (i, debit) => login(i, null, debit),
    collect: (i, d) => login(i, d),
    close,
    async recheck(i, v) {
      const ctx = await browser.newContext(ctxOpts);
      try {
        await ctx.addCookies([
          {
            name: c.cookieName,
            value: v,
            url: origin + '/',
            httpOnly: true,
            secure: origin.startsWith('https:'),
            sameSite: 'Lax',
          },
        ]);
        return await facts(ctx, i);
      } finally {
        await ctx.close();
      }
    },
  };
}
