import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink, chmod, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { PRODUCTS, browserMatches, validateBrowserPin } from './contract.mjs';
import { verifyBrowserPin } from './browser-proof.mjs';
import { verifyCheckout, verifyDist } from './source-proof.mjs';
import { WebDriver, browserGet, pageObservation, cleanupState } from './webdriver.mjs';

const pinFor = (channel = 'chrome') => ({ channel, product: PRODUCTS[channel].product, version: '150.0', appBundle: `/private/synthetic/${channel}.app`,
  binarySha256: 'b'.repeat(64), attestation: { headed: true, dedicatedDriver: true, driverUsesPinnedBinary: true, noArgumentOverrides: true } });
const temporary = async () => mkdtemp(join(await realpath(tmpdir()), 'imbc-uat-hardening-'));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const response = value => new Response(JSON.stringify({ value }), { headers: { 'content-type': 'application/json' } });

test('Chrome-shaped UA/capabilities without an official product pin or headed attestation cannot pass', () => {
  const cap = { browserName: 'chrome', browserVersion: '150.0' }, ua = 'Mozilla/5.0 Chrome/150.0.0.0 Safari/537.36';
  assert.equal(browserMatches('chrome', cap, ua), false);
  assert.equal(browserMatches('chrome', cap, ua, { ...pinFor(), product: 'Chromium' }), false);
  for (const field of Object.keys(pinFor().attestation)) {
    const pin = pinFor(); pin.attestation[field] = false;
    assert.throws(() => validateBrowserPin(pin), { message: 'browser-owner-attestation' });
    assert.equal(browserMatches('chrome', cap, ua, pin), false);
  }
  assert.equal(browserMatches('chrome', { ...cap, 'goog:chromeOptions': { args: ['--headless=new'] } }, ua, pinFor()), false);
  assert.equal(browserMatches('chrome', { ...cap, 'goog:chromeOptions': { args: '--headless' } }, ua, pinFor()), false);
});

test('Firefox moz:headless true or absent is refused even with a normal Firefox UA', () => {
  const cap = { browserName: 'firefox', browserVersion: '150.0' }, ua = 'Mozilla/5.0 Firefox/150.0';
  assert.equal(browserMatches('firefox', { ...cap, 'moz:headless': false }, ua, pinFor('firefox')), true);
  assert.equal(browserMatches('firefox', { ...cap, 'moz:headless': true }, ua, pinFor('firefox')), false);
  assert.equal(browserMatches('firefox', cap, ua, pinFor('firefox')), false);
});

test('a renamed unsigned Chromium-style bundle with matching metadata and binary digest fails product verification', async () => {
  const dir = await temporary(), bundle = join(dir, 'Synthetic.app'), binary = join(bundle, 'Contents/MacOS/Google Chrome');
  try {
    await mkdir(join(bundle, 'Contents/MacOS'), { recursive: true });
    await writeFile(binary, 'synthetic file, never executable by this test'); await chmod(binary, 0o755);
    await writeFile(join(bundle, 'Contents/Info.plist'), '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.google.Chrome</string><key>CFBundleExecutable</key><string>Google Chrome</string><key>CFBundleShortVersionString</key><string>150.0</string></dict></plist>');
    const pin = { ...pinFor(), appBundle: bundle, binarySha256: hash(await readFile(binary)) };
    await assert.rejects(verifyBrowserPin(pin), { message: process.platform === 'darwin' ? 'browser-product-signature' : 'browser-product-platform-unsupported' });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

for (const channel of ['chrome', 'edge', 'firefox', 'safari']) test(`${channel} requests the pinned version and an explicit executable where the protocol supports it`, async () => {
  const commands = [], driver = new WebDriver('http://127.0.0.1:4444', async (url, init) => {
    commands.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null });
    return response(url.endsWith('/session') ? { sessionId: 'synthetic-driver-session', capabilities: {} } : null);
  });
  const pin = pinFor(channel), binary = `${pin.appBundle}/Contents/MacOS/${PRODUCTS[channel].executable}`;
  await driver.open(channel, pin, binary);
  const cap = commands[0].body.capabilities.alwaysMatch;
  assert.equal(cap.browserVersion, pin.version);
  const option = { chrome: 'goog:chromeOptions', edge: 'ms:edgeOptions', firefox: 'moz:firefoxOptions' }[channel];
  if (option) { assert.equal(cap[option].binary, binary); assert.equal(cap[option].args.some(a => a.includes('headless')), false); }
  else assert.equal(cap.browserName, 'safari');
  await driver.close();
});

test('full checkout checks include root config and bytes hidden from git status', async () => {
  const dir = await temporary();
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const configs = ['pnpm-workspace.yaml', 'tsconfig.json', 'turbo.json'];
  try {
    git('init', '-q');
    for (const file of configs) await writeFile(join(dir, file), '{}\n');
    git('add', '.'); git('-c', 'user.name=Synthetic fixture', '-c', 'user.email=fixture@uat-control.local', 'commit', '-qm', 'synthetic source');
    const source = git('rev-parse', 'HEAD').trim();
    await verifyCheckout(dir, source);
    for (const file of configs) {
      await writeFile(join(dir, file), 'changed\n');
      await assert.rejects(verifyCheckout(dir, source), { message: 'source-dirty' });
      git('checkout', '--', file);
    }
    await writeFile(join(dir, 'extra-root-config.json'), '{}');
    await assert.rejects(verifyCheckout(dir, source), { message: 'source-dirty' });
    await rm(join(dir, 'extra-root-config.json'));
    git('update-index', '--assume-unchanged', 'tsconfig.json');
    await writeFile(join(dir, 'tsconfig.json'), 'hidden change\n');
    await assert.rejects(verifyCheckout(dir, source), { message: 'source-file-bytes' });
    await rm(join(dir, 'tsconfig.json')); await symlink(join(dir, 'turbo.json'), join(dir, 'tsconfig.json'));
    await assert.rejects(verifyCheckout(dir, source), error => ['source-dirty', 'source-symlink'].includes(error.message));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('dist recursion accounts for every root/nested file and refuses file/directory symlinks and extra empty roots', async () => {
  const dir = await temporary(), dist = join(dir, 'dist');
  const files = ['/index.html', '/favicon.png', '/assets/index.js', '/assets/nested/index.css'];
  const assets = files.map(path => ({ path, sha256: hash(path) }));
  try {
    await mkdir(join(dist, 'assets/nested'), { recursive: true });
    for (const path of files) await writeFile(join(dist, path), path);
    await verifyDist(dist, assets);
    for (const path of ['extra-root.js', 'assets/nested/extra.js']) {
      await writeFile(join(dist, path), 'extra');
      await assert.rejects(verifyDist(dist, assets), { message: 'source-asset-set' });
      await rm(join(dist, path));
    }
    await mkdir(join(dist, 'extra-empty-root'));
    await assert.rejects(verifyDist(dist, assets), { message: 'source-asset-set' });
    await rm(join(dist, 'extra-empty-root'), { recursive: true });
    await rm(join(dist, 'index.html')); await symlink(join(dist, 'favicon.png'), join(dist, 'index.html'));
    await assert.rejects(verifyDist(dist, assets), { message: 'dist-symlink' });
    await rm(join(dist, 'index.html')); await writeFile(join(dist, 'index.html'), '/index.html');
    await symlink(join(dist, 'assets/nested'), join(dist, 'assets/link'));
    await assert.rejects(verifyDist(dist, assets), { message: 'dist-symlink' });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('a denial requires exact Problem Details media type, forbidden code and matching request instance', async () => {
  const oldFetch = globalThis.fetch, path = '/api/v1/lps/entries';
  const body = { status: 403, code: 'forbidden', instance: path };
  const probe = async (type, value) => {
    globalThis.fetch = async () => new Response(JSON.stringify(value), { status: 403, headers: { 'content-type': type, 'cache-control': 'no-store' } });
    return new Promise(resolve => browserGet(path, 'denied', {}, resolve));
  };
  try {
    assert.equal((await probe('application/problem+json; charset=utf-8', body)).matched, true);
    for (const [type, value] of [['application/json', body], ['text/html', body], ['application/problem+json', { ...body, code: 'different' }],
      ['application/problem+json', { ...body, instance: '/api/v1/reviews/queue' }], ['application/problem+json', { status: 403, code: 'forbidden' }]])
      assert.equal((await probe(type, value)).matched, false);
  } finally { globalThis.fetch = oldFetch; }
});

test('visible readiness and LPS results exclude a lone control, hidden table, pending total or missing empty state', () => {
  const node = (text = '', shown = true) => ({ textContent: text, getClientRects: () => shown ? [{ width: 10, height: 10 }] : [], parentElement: null });
  const state = { readyVisible: true, statuses: [], rows: [], empty: [], path: '/catalog' };
  const main = { querySelectorAll: selector => {
    if (selector === 'table') return [node('', state.readyVisible)];
    if (selector === '[role="status"]') return state.statuses;
    if (selector === 'table tbody tr') return state.rows;
    if (selector === 'h2,p') return state.empty;
    return [];
  } };
  const context = {
    document: { title: 'Page · IMBC', documentElement: { lang: 'en' }, visibilityState: 'visible', hasFocus: () => true, scripts: [],
      querySelector: () => main, querySelectorAll: s => s === 'h1' ? [node('Page')] : s === 'title' ? [{}] : s === '[role="status"]' ? state.statuses : [] },
    location: { get pathname() { return state.path; }, search: '', hash: '', origin: 'http://127.0.0.1:18080', href: 'http://127.0.0.1:18080/catalog' },
    performance: { getEntriesByType: () => [] }, getComputedStyle: () => ({ visibility: 'visible', opacity: '1' }), URL,
  };
  const read = ready => runInNewContext(`(${pageObservation.toString()})('${state.path}','en','Page','IMBC','${ready}',['Loading'],[],[],{suffixes:['entry','entries'],empty:'No entries'})`, context);
  assert.equal(read('table').ready, true); state.readyVisible = false; assert.equal(read('table').ready, false);
  state.path = '/lps'; assert.equal(read('lps-result').ready, false);
  state.statuses = [node('Loading')]; state.rows = [node()]; assert.equal(read('lps-result').ready, false);
  state.statuses = [node('2 entries')]; state.rows = [node('', false)]; assert.equal(read('lps-result').ready, false);
  state.rows = [node()]; assert.equal(read('lps-result').ready, true);
  state.statuses = [node('0 entries')]; state.rows = []; assert.equal(read('lps-result').ready, false);
  state.empty = [node('No entries', false)]; assert.equal(read('lps-result').ready, false);
  state.empty = [node('No entries')]; assert.equal(read('lps-result').ready, true);
  state.rows = [node()]; assert.equal(read('lps-result').ready, false);
});

test('DELETE retries an ambiguous transport using the same retained session and clears only after acknowledgment', async () => {
  let calls = 0; const seen = [];
  const driver = new WebDriver('http://127.0.0.1:4444', async (url, init) => {
    calls++; seen.push({ url, method: init.method }); if (calls === 1) throw Error('synthetic lost transport'); return response(null);
  });
  driver.id = 'synthetic-driver-session';
  const result = await driver.close();
  assert.equal(result.confirmed, true); assert.equal(result.attempts, 2); assert.equal(driver.id, null);
  assert.equal(seen[0].url === seen[1].url && seen.every(v => v.method === 'DELETE'), true);
});

test('unknown DELETE retains custody after two attempts and forbids creating another session', async () => {
  let calls = 0; const driver = new WebDriver('http://127.0.0.1:4444', async () => { calls++; throw Error('synthetic lost transport'); });
  driver.id = 'synthetic-driver-session';
  await assert.rejects(driver.close(), { message: 'webdriver-cleanup-unknown' });
  assert.equal(calls, 2); assert.equal(driver.id !== null, true);
  const notice = cleanupState(driver);
  assert.equal(notice.confirmed, false);
  assert.equal(notice.ownerAction, 'destroy-dedicated-webdriver-and-owned-automation-windows');
  assert.equal(JSON.stringify(notice).includes(driver.id), false);
  await assert.rejects(driver.open('chrome', pinFor(), '/private/synthetic/chrome'), { message: 'webdriver-cleanup-required' });
  assert.equal(calls, 2);
});

test('explicit invalid-session reply confirms absence; an arbitrary DELETE 200 body does not', async () => {
  const absent = new WebDriver('http://127.0.0.1:4444', async () => new Response(JSON.stringify({ value: { error: 'invalid session id', message: 'discard this' } }), { status: 404 }));
  absent.id = 'synthetic-driver-session'; assert.equal((await absent.close()).confirmed, true); assert.equal(absent.id, null);
  const unknown = new WebDriver('http://127.0.0.1:4444', async () => response({ unexpected: 'discard this' }));
  unknown.id = 'synthetic-driver-session'; await assert.rejects(unknown.close(), { message: 'webdriver-cleanup-unknown' });
  assert.equal(unknown.id !== null, true);
});

test('an ambiguous new-session response also requires owner destruction instead of assuming cleanup', async () => {
  const driver = new WebDriver('http://127.0.0.1:4444', async () => { throw Error('synthetic lost create acknowledgment'); });
  await assert.rejects(driver.open('chrome', pinFor(), '/private/synthetic/chrome'), { message: 'webdriver-transport' });
  assert.equal(driver.creationUnknown, true);
  await assert.rejects(driver.close(), { message: 'webdriver-cleanup-unknown' });
});
