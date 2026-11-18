import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, chmod, writeFile, symlink, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { SOURCE, ROLES, LOCALES, CHANNELS, MATRIX, PAGES, PRODUCTS, validateFixture, markerMatches, browserMatches, channelResult } from './contract.mjs';
import { flags, privateFixture, apiCheck, verifyStand } from './run.mjs';
import { WebDriver, browserGet, pageObservation } from './webdriver.mjs';

const now = Date.now();
const browserPin = (channel = 'chrome') => ({ channel, product: PRODUCTS[channel].product, version: ({chrome:'157.0.8103.79',edge:'157.0.1.0',firefox:'145.0',safari:'26.5'})[channel], appBundle: `/private/synthetic/${channel}.app`, binarySha256: 'b'.repeat(64), attestation: {headed:true,dedicatedDriver:true,driverUsesPinnedBinary:true,noArgumentOverrides:true} });
function fixture() {
  return { schemaVersion: 2, browserPins: [browserPin()], purpose: 'imbc-uat-readonly-disposable', cohort: 'a123456789ab', target: 'http://127.0.0.1:18080', sourceRoot: '/private/synthetic/source', sourceSha: SOURCE,
    configSha256: 'a'.repeat(64), window: { from: now - 1000, until: now + 60_000 },
    attestation: { disposable: true, syntheticOnly: true, realAppModule: true, realSessionService: true, noResponseOverrides: true, providersDisabled: true, workersStopped: true },
    cookieName: 'imbc-session', sessions: ROLES.map((role, i) => ({ role, accountId: `12345678-1234-4234-8234-${String(i).padStart(12, '0')}`,
      organizationId: `22345678-1234-4234-8234-${String(i).padStart(12, '0')}`, email: `${role}@uat-a123456789ab.local`, session: String.fromCharCode(65 + i).repeat(43) })),
    assets: [{ path: '/index.html', sha256: '1'.repeat(64) }, { path: '/assets/index-abc.js', sha256: '2'.repeat(64) }, { path: '/assets/index-abc.css', sha256: '3'.repeat(64) }, { path: '/favicon.png', sha256: '4'.repeat(64) }] };
}
test('six distinct saved synthetic sessions, three locales and explicit allow/deny expectations', () => {
  assert.equal(validateFixture(fixture(), now).sessions.length, 6);
  assert.equal(LOCALES.length, 3);
  for (const role of ROLES) { assert.ok(MATRIX[role].allowed.length && MATRIX[role].denied.length); assert.ok(PAGES[MATRIX[role].home]); }
});
test('the imported IMBC PNG logo is part of the bound built asset set', () => {
  const v = fixture(); v.assets.push({ path: '/assets/imbc-logo-hash.png', sha256: '5'.repeat(64) });
  assert.equal(validateFixture(v, now).assets.length, 5);
  const logo = readFileSync(new URL('../../apps/web/src/components/app/logo.tsx', import.meta.url), 'utf8');
  assert.equal(logo.includes('imbc-logo.png'), true);
});
test('canonical LPS-03 permits all three IMBC staff roles; only manufacturer and observer are refused', () => {
  for (const role of ['expert', 'administrator', 'director']) {
    assert.equal(MATRIX[role].allowed.includes('/lps'), true);
    assert.equal(MATRIX[role].denied.includes('/lps'), false);
  }
  for (const role of ['manufacturer', 'observer']) assert.equal(MATRIX[role].denied.includes('/lps'), true);
  assert.equal(MATRIX.operator.allowed.includes('/lps/operator'), true);
});
for (const [label, change] of Object.entries({
  'external target': v => { v.target = 'https://example.com'; },
  'loopback lookalike': v => { v.target = 'http://127.0.0.1.evil.local:18080'; },
  'credentials in URL': v => { v.target = 'http://secret@127.0.0.1:18080'; },
  'wrong source': v => { v.sourceSha = 'f'.repeat(40); },
  'expired stand window': v => { v.window.until = now; },
  'unbounded stand window': v => { v.window.until += 2 * 24 * 60 * 60_000; },
  'mocked SessionService': v => { v.attestation.realSessionService = false; },
  'overridden responses': v => { v.attestation.noResponseOverrides = false; },
  'enabled providers': v => { v.attestation.providersDisabled = false; },
  'missing role': v => { v.sessions.pop(); },
  'duplicate role': v => { v.sessions[1] = { ...v.sessions[0] }; },
  'shared account': v => { v.sessions[1].accountId = v.sessions[0].accountId; },
  'shared session': v => { v.sessions[1].session = v.sessions[0].session; },
  'non-synthetic recipient': v => { v.sessions[0].email = 'withheld'; },
  'host cookie over HTTP': v => { v.cookieName = '__Host-imbc-session'; },
  'asset path traversal': v => { v.assets[1].path = '/assets/../private.js'; },
  'missing CSS': v => { v.assets[2].path = '/assets/second.js'; },
  'unknown private fields': v => { v.password = 'synthetic-test-value'; },
})) test(`refuses ${label}`, () => { const v = fixture(); change(v); assert.throws(() => validateFixture(v, now), e => /^[a-z-]+$/.test(e.message)); });

test('live marker must bind the whole cohort, source, configuration and window', () => {
  const v = fixture(), marker = Object.fromEntries(['purpose', 'cohort', 'sourceSha', 'configSha256', 'window'].map(k => [k, v[k]]));
  assert.equal(markerMatches(marker, v), true);
  for (const key of ['sourceSha', 'configSha256', 'cohort']) assert.equal(markerMatches({ ...marker, [key]: 'wrong' }, v), false);
  assert.equal(markerMatches({ ...marker, window: { ...v.window, until: v.window.until + 1 } }, v), false);
});

const identities = {
  chrome: [{ browserName: 'chrome', browserVersion: '157.0.8103.79' }, 'Mozilla/5.0 Chrome/157.0.0.0 Safari/537.36'],
  edge: [{ browserName: 'MicrosoftEdge', browserVersion: '157.0.1.0' }, 'Mozilla/5.0 Chrome/157.0.0.0 Safari/537.36 Edg/157.0.1.0'],
  firefox: [{ browserName: 'firefox', browserVersion: '145.0', 'moz:headless': false }, 'Mozilla/5.0 Gecko/20100101 Firefox/145.0'],
  safari: [{ browserName: 'safari', browserVersion: '26.5' }, 'Mozilla/5.0 AppleWebKit/605.1.15 Version/26.5 Safari/605.1.15'],
};
test('all four actual browser identities are distinct; WebKit, headless and wrong versions fail', () => {
  for (const channel of CHANNELS) {
    assert.equal(browserMatches(channel, ...identities[channel], browserPin(channel)), true);
    for (const other of CHANNELS.filter(c => c !== channel)) assert.equal(browserMatches(channel, ...identities[other], browserPin(channel)), false);
    assert.equal(browserMatches(channel, { ...identities[channel][0], browserVersion: '999' }, identities[channel][1], browserPin(channel)), false);
  }
  assert.equal(browserMatches('safari', { browserName: 'webkit', browserVersion: '26.5' }, identities.safari[1], browserPin('safari')), false);
  assert.equal(browserMatches('chrome', identities.chrome[0], identities.chrome[1].replace('Chrome', 'HeadlessChrome'), browserPin()), false);
});

test('no partial, duplicated, wrong-path or wrong-locale evidence graduates a channel', () => {
  const rows = ROLES.flatMap(role => LOCALES.flatMap(locale => [
    { kind: 'landing', path: MATRIX[role].home }, ...MATRIX[role].allowed.map(path => ({ kind: 'allowed', path })),
    ...MATRIX[role].denied.map(path => ({ kind: 'denied', path })),
  ].map(row => ({ ...row, role, locale, outcome: 'passed' }))));
  assert.equal(rows.length, 87);
  assert.equal(channelResult(rows), 'passed-readonly-smoke');
  assert.equal(channelResult(rows.slice(1)), 'incomplete');
  assert.equal(channelResult([...rows, { role: 'expert', locale: null, kind: 'setup', outcome: 'failed' }]), 'incomplete');
  for (const replacement of [{ ...rows[0], outcome: 'failed' }, rows[1], { ...rows[0], path: '/wrong' }, { ...rows[0], locale: 'fr' }])
    assert.equal(channelResult([replacement, ...rows.slice(1)]), 'incomplete');
});

test('matrix page titles and readiness reflect exact committed UI in every locale', () => {
  for (const locale of LOCALES) {
    const messages = JSON.parse(readFileSync(new URL(`../../apps/web/messages/${locale}.json`, import.meta.url)));
    for (const page of Object.values(PAGES)) assert.equal(typeof page.title.split('.').reduce((v, k) => v?.[k], messages), 'string');
  }
  assert.equal(PAGES['/lps'].ready, 'lps-result');
});

test('private JSON errors, symlinks and permissive files never expose their contents', async () => {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'imbc-uat-control-'));
  await chmod(dir, 0o700);
  const path = join(dir, 'fixture.json');
  try {
    await writeFile(path, JSON.stringify(fixture()), { mode: 0o600 });
    assert.equal((await privateFixture(path)).sessions.length, 6);
    await chmod(path, 0o644);
    await assert.rejects(privateFixture(path), { message: 'fixture-file-permissions' });
    await chmod(path, 0o600); await writeFile(path, 'synthetic-private-sentinel');
    await assert.rejects(privateFixture(path), { message: 'fixture-json' });
    await symlink(path, join(dir, 'link.json'));
    await assert.rejects(privateFixture(join(dir, 'link.json')), { message: 'fixture-realpath' });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('explicit opt-in and one named real browser are required', () => {
  assert.throws(() => flags(['--channel', 'safari']), { message: 'runner-arguments' });
  const args = ['--confirm-disposable', '--fixture', '/private/fixture.json', '--channel', 'safari', '--webdriver', 'http://127.0.0.1:4444', '--output', '/private/report.json'];
  assert.equal(flags(args).channel, 'safari');
  assert.throws(() => flags([...args, '--channel', 'chrome']), { message: 'runner-arguments' });
  assert.throws(() => new WebDriver('http://example.com:4444'), { message: 'webdriver-not-loopback' });
});

test('WebDriver vendor error text is discarded and credentials cannot reach error messages', async () => {
  const driver = new WebDriver('http://127.0.0.1:4444', async () => new Response(JSON.stringify({ value: { error: 'unknown error', message: 'synthetic-private-sentinel' } }), { status: 500 }));
  await assert.rejects(driver.open('chrome', browserPin(), '/private/synthetic/chrome.app/Contents/MacOS/Google Chrome'), { message: 'webdriver-command' });
});

test('API evidence needs exact 403, JSON, no-store and body semantics; 401/404/200 never count as refusal', async () => {
  const good = { transport: true, status: 403, matched: true, noStore: true, json: true, problem: true };
  const driver = value => ({ asyncScript: async () => value });
  assert.equal((await apiCheck(driver(good), '/api/v1/reviews/queue', 'denied', {})).status, 403);
  for (const value of [{ ...good, status: 401 }, { ...good, status: 404 }, { ...good, status: 200 }, { ...good, matched: false }, { ...good, noStore: false }, { ...good, json: false }])
    await assert.rejects(apiCheck(driver(value), '/api/v1/reviews/queue', 'denied', {}), { message: 'api-assertion' });
  await assert.rejects(apiCheck(driver(good), '/api/auth/logout', 'denied', {}), { message: 'probe-path' });
});

test('browser GET evaluates real response predicates without returning identity or response contents', async () => {
  const oldFetch = globalThis.fetch;
  const v = fixture(), expected = { ...v.sessions[0], home: MATRIX.manufacturer.home };
  const body = { user: { id: expected.accountId, organizationId: expected.organizationId, role: expected.role, email: expected.email }, gates: { mfa: true, responsibility: true }, homePath: expected.home };
  let observed;
  globalThis.fetch = async (path, init) => { observed = { path, init }; return new Response(JSON.stringify(body), { headers: { 'cache-control': 'no-store', 'content-type': 'application/json' } }); };
  try {
    const result = await new Promise(resolve => browserGet('/api/auth/me', 'me', expected, resolve));
    assert.equal(result.matched, true);
    assert.equal(observed.init.method, 'GET'); assert.equal(observed.init.redirect, 'error'); assert.equal(observed.init.cache, 'no-store');
    assert.equal(Object.hasOwn(observed.init, 'body'), false);
    assert.equal(JSON.stringify(result).includes(expected.email), false);
    body.user.organizationId = 'wrong';
    assert.equal((await new Promise(resolve => browserGet('/api/auth/me', 'me', expected, resolve))).matched, false);
  } finally { globalThis.fetch = oldFetch; }
});

test('the DOM observer only produces bounded booleans; it does not extract text, screenshots or storage', () => {
  const code = pageObservation.toString();
  assert.equal(/localStorage|sessionStorage|document\.cookie|outerHTML|innerHTML|toDataURL/.test(code), false);
  assert.ok(code.includes('document.visibilityState'));
  assert.ok(code.includes('document.hasFocus()'));
});

test('served marker, every asset and actual SPA fallback are observed; drift never passes', async () => {
  const v = fixture(), oldFetch = globalThis.fetch;
  const bytes = new Map(v.assets.map(a => [a.path, Buffer.from(a.path)]));
  v.assets = v.assets.map(a => ({ ...a, sha256: createHash('sha256').update(bytes.get(a.path)).digest('hex') }));
  let wrong = null; const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init }); const path = new URL(url).pathname;
    if (path.startsWith('/__imbc_uat/')) return new Response(JSON.stringify({ purpose: v.purpose, cohort: v.cohort,
      sourceSha: wrong === 'marker' ? '0'.repeat(40) : SOURCE, configSha256: v.configSha256, window: v.window }));
    if (wrong === path) return new Response('synthetic-wrong-build');
    return new Response(bytes.get(path) ?? bytes.get('/index.html'));
  };
  try {
    await verifyStand(v);
    assert.equal(calls.every(c => c.init.method === 'GET' && c.init.redirect === 'error' && !c.init.headers), true);
    for (const path of ['/', ...Object.keys(PAGES), ...v.assets.map(a => a.path)]) assert.equal(calls.some(c => c.url === v.target + path), true);
    wrong = 'marker'; await assert.rejects(verifyStand(v), { message: 'stand-marker-binding' });
    wrong = '/assets/index-abc.js'; await assert.rejects(verifyStand(v), { message: 'stand-asset-hash' });
    wrong = '/catalog'; await assert.rejects(verifyStand(v), { message: 'stand-spa-fallback' });
    v.window.until = Date.now() - 1;
    await assert.rejects(verifyStand(v), { message: 'fixture-window' });
  } finally { globalThis.fetch = oldFetch; }
});

test('live DOM rejects wrong locale/title/path, pending data, errors, external resources and hidden windows', () => {
  const element = text => ({ textContent: text, getClientRects: () => [{ width: 10, height: 10 }] });
  const heading = element('Catalog');
  const state = { path: '/catalog', locale: 'en', title: 'Catalog · IMBC', visible: 'visible', focused: true,
    busy: false, error: false, resource: 'http://127.0.0.1:18080/assets/index-abc.js' };
  const main = { querySelector: () => element(''), querySelectorAll: selector => selector === 'table' ? [element('')] : state.error ? [element('Load failed')] : [] };
  const context = {
    document: { get title() { return state.title; }, documentElement: { get lang() { return state.locale; } },
      get visibilityState() { return state.visible; }, hasFocus: () => state.focused, scripts: [],
      querySelector: () => main,
      querySelectorAll: selector => selector === 'h1' ? [heading] : selector === 'title' ? [{}] : selector.includes('skeleton') && state.busy ? [element('')] : [] },
    location: { get pathname() { return state.path; }, search: '', hash: '', origin: 'http://127.0.0.1:18080', href: 'http://127.0.0.1:18080/catalog' },
    performance: { getEntriesByType: () => [{ name: state.resource }] }, getComputedStyle: () => ({ visibility: 'visible' }), URL,
  };
  const read = () => runInNewContext(`(${pageObservation.toString()})('/catalog','en','Catalog','IMBC','table',[],['Load failed'],['/assets/index-abc.js'])`, context);
  assert.equal(Object.values(read()).every(Boolean), true);
  for (const [key, bad] of Object.entries({ path: '/login', locale: 'ru', title: 'wrong', visible: 'hidden', focused: false, busy: true, error: true, resource: 'https://external.local/script.js' })) {
    const old = state[key]; state[key] = bad;
    assert.equal(Object.values(read()).every(Boolean), false);
    state[key] = old;
  }
});
