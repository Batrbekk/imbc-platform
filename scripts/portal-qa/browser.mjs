// Run only against a local demo or an existing loopback tunnel to isolated staging.
import assert from 'node:assert/strict';
import { challengeKind, readFixedRoster } from './otp-challenge.mjs';
import {browserAuthority,gateBrowserRoute,createStageBrowserTransport,verifyStageBrowserTransport,stageApiRequest,stageMailJson,stageAnonymousDocumentHead,qaLoginPolicy,closeStageBrowser} from './qa-target.mjs';

// Do not load credentials, Playwright, or issue even an auth GET until the runtime is identified.
const authority=await browserAuthority();
export const assertQaWrite=()=>authority.ensure();
import { lstatSync, readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const loopback = (value) => {
  const url = new URL(value);
  assert(
    url.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash,
    'A loopback QA URL is required',
  );
  return url;
};
const app = loopback(process.env.PORTAL_BASE);
assert.equal(app.pathname, '/');
export const base = app.origin;
const mail = loopback(process.env.PORTAL_MAIL);
const file = process.env.PORTAL_ENV_FILE;
assert(file, 'Set PORTAL_ENV_FILE to the private demo environment file');
const envStat=lstatSync(file);
assert(envStat.isFile() && envStat.uid===process.getuid() && !(envStat.mode&0o077), 'Expected private environment file');
const password = readFileSync(file, 'utf8').match(/^KEYCLOAK_DEV_USER_PASSWORD=([^\r\n]+)$/m)?.[1];
assert(password, 'Missing demo password');
const homes = {
  manufacturer: ['manufacturer@demo.local', '/manufacturer/overview'],
  expert: ['expert@imbc.local', '/imbc/overview'],
  administrator: ['admin@imbc.local', '/admin/overview'],
  director: ['director@imbc.local', '/dashboard'],
  operator: ['operator@operator.local', '/dashboard'],
  observer: ['observer@observer.local', '/dashboard'],
};
export const roles = Object.keys(homes);
const fixedRoster = readFixedRoster(process.env.PORTAL_QA_OTP_ROSTER);
const module = await import(process.env.PORTAL_PLAYWRIGHT_MODULE || 'playwright');
// NFR-11: only staging uses a private fixed-upstream intermediary and one HTTP request per attestation.
const stage=process.env.PORTAL_QA_SCOPE==='isolated-staging';if(stage)assert(base==='http://127.0.0.1:18080'&&typeof authority.request==='function');
const loginPolicy=qaLoginPolicy(stage);
const transport=stage?await createStageBrowserTransport(base,authority):undefined;
const chrome = await module.chromium.launch({
  headless: true,
  executablePath: process.env.PORTAL_CHROME || undefined,
  args: [
    '--disable-background-networking',
    '--no-first-run',
    '--no-default-browser-check',
    ...(stage?[]:['--no-proxy-server']),
    '--host-resolver-rules=MAP localhost 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
  ],
}).catch(async error=>{try{await transport?.close();}finally{await authority.close();}throw error;});
const stopOnLoss=()=>Promise.allSettled([transport?.abort(),chrome.close()]);
authority.signal.addEventListener('abort',()=>{void stopOnLoss();},{once:true});
if(authority.signal.aborted){await stopOnLoss();authority.signal.throwIfAborted();}
let browserClosing;
export const browser={
  async newContext(options) {
    assert(!browserClosing);
    await assertQaWrite();
    assert(!browserClosing);
    if(stage)assert(!options?.storageState&&!options?.httpCredentials&&!options?.extraHTTPHeaders&&!options?.proxy);
    const context=await chrome.newContext({...options,serviceWorkers:'block',...(transport?{proxy:transport.proxy}:{})});
    try {
      if(transport){
        context.setDefaultTimeout(loginPolicy.actionTimeout);context.setDefaultNavigationTimeout(loginPolicy.navigationTimeout);
        context.on('page',page=>page.setDefaultNavigationTimeout(loginPolicy.navigationTimeout));
        await verifyStageBrowserTransport(context,transport);
      }
      await context.route('**/*',route=>gateBrowserRoute(route,base,transport?async()=>{}:assertQaWrite));
      return context;
    }catch(error){await context.close();throw error;}
  },
  close() {
    return browserClosing??=(async()=>{
      if(!transport){try{await chrome.close();}finally{await authority.close();}return;}
      await closeStageBrowser(chrome,transport,authority);
    })();
  }
};
export function anonymousDocumentStatus(path){assert(stage);return stageAnonymousDocumentHead(authority,base,path);}
export const scopedApiRequest=(page,target,options)=>stage
  ? stageApiRequest(module.request,authority,page,base,target,options)
  : page.request.fetch(target,options);
async function readMail(url){
  if(stage)return stageMailJson(authority,url);
  const r=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(7000)});assert.equal(r.status,200);return r.json();
}
export function getMailMessage(id){
  assert(typeof id==='string'&&/^[a-zA-Z0-9_-]{1,160}$/.test(id));
  return readMail(new URL(mail.pathname.replace(/\/$/,'')+'/api/v1/message/'+encodeURIComponent(id),mail.origin));
}
export const dictionary = (locale) =>
  JSON.parse(readFileSync(new URL('../../apps/web/messages/' + locale + '.json', import.meta.url), 'utf8'));
export const getMail = async (email) => {
  assert(typeof email === "string" && /^[a-z0-9-]+@[a-z0-9.-]+\.local$/.test(email), "Mailpit search requires a synthetic recipient");
  const query = new URL(mail.pathname.replace(/\/$/, '') + '/api/v1/search', mail.origin);
  query.search = new URLSearchParams({ query: 'to:' + email, start: '0', limit: '10' }).toString();
  const body = await readMail(query);
  return (body.messages ?? []).filter((m) => m.To?.some((a) => a.Address.toLowerCase() === email));
};
export function signIn(role,locale,options){return loginPolicy.run(()=>signInOne(role,locale,options));}
async function signInOne(role, locale, { existingOnly = false, noOtpResend = false, qaObserver, qaManufacturer } = {}) {
  const [demoEmail, home] = homes[role];
  if (qaObserver) assert(role === 'observer' && /^qa-observer-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}@auth-qa\.local$/.test(qaObserver.email) &&
    typeof qaObserver.password === 'string' && qaObserver.password.length >= 16, 'Expected owned QA observer credentials');
  if (qaManufacturer) assert(!qaObserver && role === 'manufacturer' &&
    /^qa-manufacturer-[a-f0-9-]{36}@cabinet-qa\.local$/.test(qaManufacturer.email) &&
    typeof qaManufacturer.password === 'string' && qaManufacturer.password.length >= 16, 'Expected owned QA manufacturer credentials');
  const synthetic = qaObserver ?? qaManufacturer;
  const email = synthetic?.email ?? demoEmail;
  assert(email.endsWith('.local'));
  const account = fixedRoster.get(email);
  const before = account ? null : new Set((await getMail(email)).map((m) => m.ID));
  const signInProof = { otpDispatches: 0, responsibilityAccepted: false, initialNdaAccepted: false };
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale, serviceWorkers: 'block' });
  try {
    await context.addCookies([{ name: 'NEXT_LOCALE', value: locale, url: base }]);
    const page = await context.newPage();
    page.setDefaultTimeout(loginPolicy.actionTimeout);
    const pkce = page.waitForRequest((req) => {
      const u = new URL(req.url());
      return (
        u.pathname.endsWith('/protocol/openid-connect/auth') &&
        u.searchParams.get('code_challenge_method') === 'S256' &&
        u.searchParams.get('redirect_uri') === base + '/api/auth/callback'
      );
    });
    await page.goto(base + '/login?logged_out=1');
    await page.locator('a[href^="/api/auth/login?"]').click();
    await pkce;
    const form = page.locator('#kc-form-login');
    await form.locator('input[name=username]').fill(email);
    await form.locator('input[name=password]').fill(synthetic?.password ?? password);
    const dispatch = () =>
      page.waitForResponse(
        (r) => new URL(r.url()).pathname === '/api/auth/otp/send' && r.request().method() === 'POST',
        { timeout: loginPolicy.responseTimeout },
      );
    signInProof.otpDispatches++;
    const first = dispatch();
    await form.locator('button[type="submit"]').click();
    const input = page.locator('input[name=code]');
    await input.waitFor();
    let resp = await first;
    assert.equal(resp.status(), 202);
    let state = await resp.json();
    if (!state.sent && state.reason === 'too_soon') {
      assert(!(existingOnly || noOtpResend), 'This check will not resend an OTP');
      const resend = page.locator('button.auth-submit[type=button]');
      await page.waitForFunction(
        () => !document.querySelector('button.auth-submit[type=button]')?.disabled,
        undefined,
        { timeout: 80000 },
      );
      signInProof.otpDispatches++;
      const second = dispatch();
      await resend.click();
      resp = await second;
      assert.equal(resp.status(), 202);
      state = await resp.json();
    }
    const pending = await page.evaluate(async () => {
      const r = await fetch('/api/auth/me', { cache: 'no-store' });
      if (!r.ok) throw new Error('Missing signed-in password session');
      return r.json();
    });
    const kind = challengeKind({account, role, email, session: pending, dispatch: state});
    let code;
    if (kind === 'fixed') {
      const button = page.locator('form:has(input[name=code]) button[type=submit]');
      await input.fill('000001');
      const wrong = page.waitForResponse(r => new URL(r.url()).origin === base &&
        new URL(r.url()).pathname === '/api/auth/otp/verify' && r.request().method() === 'POST');
      await button.click();
      assert.equal((await wrong).status(), 400, 'Incorrect test code must be rejected');
      const pendingAfterError = await page.evaluate(async () => (await fetch('/api/auth/me', {cache:'no-store'})).json());
      assert.equal(pendingAfterError.gates.mfa, false);
      assert.equal(pendingAfterError.user.id, account.id);
      code = '000000';
    } else {
    let message;
    for (let i = 0; i < 45 && !message; i++) {
      const fresh = (await getMail(email)).filter((m) => !before.has(m.ID));
      assert(fresh.length <= 1, 'Concurrent OTP login for the same role');
      message = fresh[0];
      if (!message) await delay(250);
    }
    assert(message, 'New Mailpit message not found');
    const codes = [...new Set(String(message.Subject).match(/\b\d{6}\b/g) ?? [])];
    assert.equal(codes.length, 1);
    code = codes[0];
    }
    signInProof.challenge = kind;
    await input.fill(code);
    await page.locator('form:has(input[name=code]) button[type=submit]').click();
    const on = (...paths) => page.waitForURL((u) => u.origin === base && paths.includes(u.pathname));
    await on(home, '/auth/responsibility', '/auth/nda');
    if (existingOnly) assert.equal(new URL(page.url()).pathname, home, 'Existing QA account has an incomplete gate');
    if (new URL(page.url()).pathname === '/auth/responsibility') {
      await page
        .getByRole('button', {
          name: dictionary(await page.locator('html').getAttribute('lang')).responsibility.accept,
          exact: true,
        })
        .click();
      await on(home, '/auth/nda');
      signInProof.responsibilityAccepted = true;
    }
    if (new URL(page.url()).pathname === '/auth/nda') {
      assert.equal(role, 'manufacturer');
      await page.getByRole('checkbox').click();
      await page.locator('form button[type=submit]').click();
      await on(home);
      signInProof.initialNdaAccepted = true;
    }
    await page.locator('#main-content h1').first().waitFor();
    const me = await page.evaluate(async () => {
      const r = await fetch('/api/auth/me', { cache: 'no-store' }),
        x = await r.json();
      return [r.status, x.user.id, x.user.role, x.gates.mfa, x.gates.responsibility, x.gates.initialNdaRequired === true];
    });
    assert.deepEqual(me, [200, pending.user.id, role, true, true, false]);
    const actualLocale = await page.locator('html').getAttribute('lang');
    assert.equal(actualLocale, locale);
    return { role, context, page, home, locale, signInProof };
  } catch (error) {
    await context.close();
    throw error;
  }
}
export async function signOut({ page, context }) {
  try {
    await page.locator('#shell-account-btn').click();
    await page.locator('#account-menu [data-shell-action=logout]').click();
    await page.waitForURL(
      (u) => u.origin === base && u.pathname === '/login' && u.searchParams.get('logged_out') === '1',
    );
    assert.equal(await page.evaluate(async () => (await fetch('/api/auth/me', { cache: 'no-store' })).status), 401);
  } finally {
    await context.close();
  }
}
