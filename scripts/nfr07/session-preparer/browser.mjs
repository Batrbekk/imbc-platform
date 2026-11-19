import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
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
export function freshCode(messages, previous, email) {
  const found = messages.filter((m) => !previous.has(m.ID) && m.To[0].Address === email);
  need(found.length <= 1, 'ambiguous-otp-mail');
  if (!found.length) return null;
  const codes = [...new Set(String(found[0].Subject).match(/\b\d{6}\b/g) || [])];
  need(codes.length === 1, 'mailpit-otp-unreadable');
  return codes[0];
}
export async function guardRequest(c, a, enrollment, request, pendingMe, events, now = Date.now()) {
  const origin = c.intent.target,
    u = new URL(request.url());
  need(u.origin === origin && now < c.intent.approvedWindowUntilUnixMs, 'blocked-origin-or-window-ended');
  if (u.pathname === auth + '/otp/send' && request.method() === 'POST') {
    need(enrollment && ++events.sends === 1, 'unexpected-otp-send');
    // Before mail is dispatched, verify the BFF has the specified synthetic account and real email OTP.
    const m = await pendingMe();
    need(
      m.user?.id === a.accountId &&
        m.user?.organizationId === a.organizationId &&
        m.user?.email === a.email &&
        m.user?.role === a.role &&
        m.user?.organizationType === a.role &&
        m.otpDelivery === 'email' &&
        m.gates?.mfa === false &&
        m.gates?.responsibility === true &&
        [false, undefined].includes(m.gates?.initialNdaRequired),
      'wrong-pending-otp-actor',
    );
  }
  if (u.pathname === auth + '/otp/verify' && request.method() === 'POST')
    need(enrollment && ++events.verifies === 1, 'unexpected-otp-verify');
}
export function oidcRequest(u, origin) {
  return (
    u.origin === origin &&
    u.pathname === realm + 'protocol/openid-connect/auth' &&
    u.searchParams.get('response_type') === 'code' &&
    u.searchParams.get('code_challenge_method') === 'S256' &&
    /^[A-Za-z0-9_-]{43}$/.test(u.searchParams.get('code_challenge') || '') &&
    u.searchParams.get('redirect_uri') === origin + auth + '/callback'
  );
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
    };
  }
  async function login(i, device) {
    const a = c.accounts[i],
      home = a.role === 'manufacturer' ? '/profile' : '/dashboard',
      enrollment = !device;
    const ctx = await browser.newContext(ctxOpts);
    const events = { sends: 0, verifies: 0 };
    let denied = false,
      logout = false,
      oidcPkce = false,
      branded = false,
      callback = false;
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
      await ctx.route('**/*', async (route) => {
        const request = route.request();
        try {
          await guardRequest(c, a, enrollment, request, () => api(ctx, origin, auth + '/me'), events);
          await route.continue();
        } catch {
          denied = true;
          await route.abort().catch(() => {});
        }
      });
      const page = await ctx.newPage();
      page.setDefaultTimeout(18_000);
      page.on('request', (r) => {
        const u = new URL(r.url());
        if (oidcRequest(u, origin)) oidcPkce = true;
        if (
          u.origin === origin &&
          u.pathname === auth + '/callback' &&
          u.searchParams.has('code') &&
          u.searchParams.has('state')
        )
          callback = true;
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
      const old = enrollment ? new Set((await list()).map((x) => x.ID)) : null;
      need(
        (await page.goto(origin + '/login?logged_out=1', { waitUntil: 'domcontentloaded' }))?.status() === 200,
        'branded-login-unavailable',
      );
      await page.locator('a[href^="/api/auth/login?"]').click();
      const form = page.locator('#kc-form-login');
      await form.locator('#username').waitFor();
      await page.locator('img[src*="imbc-logo"]').first().waitFor();
      const action = new URL(await form.getAttribute('action'), page.url()),
        location = new URL(page.url());
      need(
        location.origin === origin &&
          location.pathname.startsWith(realm) &&
          action.origin === origin &&
          action.pathname.startsWith(realm + 'login-actions/') &&
          oidcPkce &&
          branded &&
          !denied,
        'branded-pkce-not-observed',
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
          code = freshCode(await list(), old, a.email);
          if (!code) await ms(600);
        }
        need(code, 'otp-mail-not-received');
        await field.fill(code);
        code = null;
        const [verified] = await Promise.all([
          page.waitForResponse((r) => r.url() === origin + auth + '/otp/verify' && r.request().method() === 'POST'),
          page.locator('form:has(#email-code) button[type="submit"]').click(),
        ]);
        need(verified.status() === 200, 'otp-not-verified');
      } else await form.locator('button[type="submit"]').click();
      await page.waitForURL((u) => u.origin === origin && u.pathname === home);
      const f = await facts(ctx, i);
      checkActor(c, i, f.me, f.own);
      const cookies = await ctx.cookies(origin);
      const take = (name) => {
        const matches = cookies.filter((x) => x.name === name);
        need(matches.length === 1, 'missing-or-duplicate-cookie');
        return cookie(c, matches[0], name, Date.now());
      };
      need(oidcPkce && branded && callback && !denied, 'login-flow-incomplete');
      if (!enrollment) {
        need(
          events.sends === 0 && events.verifies === 0 && take(c.deviceName).value === device.value,
          'unexpected-mfa-on-remembered',
        );
        return {
          ...f,
          onlyExpectedDevice: true,
          anonymousBefore: true,
          oidcPkce,
          branded,
          callback,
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
        oidcPkce,
        branded,
        callback,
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
    enroll: (i) => login(i, null),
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
