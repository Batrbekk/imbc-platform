import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { SOURCE, ROLES, LOCALES, CHANNELS, MATRIX, PAGES, SmokeError, require, validateFixture, markerPath, markerMatches, browserMatches, channelResult } from './contract.mjs';
import { WebDriver, browserGet, pageObservation, cleanupState, checkedObservation, OBSERVATION_KEYS, visibleLink } from './webdriver.mjs';
import { gitRead } from './git-read.mjs';
import { verifyCheckout, verifyDist } from './source-proof.mjs';
import { verifyBrowserPin } from './browser-proof.mjs';
import { withReceipt } from './receipt-output.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const usage = 'node scripts/uat/run.mjs --confirm-disposable --fixture /private/.../fixture.json --channel chrome|edge|firefox|safari --webdriver http://127.0.0.1:4444 --output /private/.../receipt.json';

export async function privateFixture(path) {
  require(isAbsolute(path) && await realpath(path) === path, 'fixture-realpath');
  const dir = await lstat(dirname(path));
  require(dir.isDirectory() && (dir.mode & 0o777) === 0o700 && dir.uid === process.getuid(), 'fixture-directory-permissions');
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = await file.stat();
    require(st.isFile() && (st.mode & 0o777) === 0o600 && st.uid === process.getuid() && st.size <= 128 * 1024, 'fixture-file-permissions');
    let v; try { v = JSON.parse(await file.readFile('utf8')); } catch { throw new SmokeError('fixture-json'); }
    return validateFixture(v);
  } finally { await file.close(); }
}

export function flags(args) {
  const parsed = new Map(); let confirmed = false;
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (key === '--confirm-disposable' && !confirmed) confirmed = true;
    else if (['--fixture', '--channel', '--webdriver', '--output'].includes(key) && !parsed.has(key) && args[i + 1] && !args[i + 1].startsWith('--')) parsed.set(key, args[++i]);
    else throw new SmokeError('runner-arguments');
  }
  require(confirmed && parsed.size === 4 && CHANNELS.includes(parsed.get('--channel')) && isAbsolute(parsed.get('--output')), 'runner-arguments');
  return Object.fromEntries([...parsed].map(([key, value]) => [key.slice(2), value]));
}

async function boundedGet(url) {
  try {
    const r = await fetch(url, { method: 'GET', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10_000) });
    require(r.ok, 'stand-http');
    const chunks = []; let size = 0;
    for await (const chunk of r.body) { size += chunk.length; require(size <= 16 * 1024 * 1024, 'stand-oversize'); chunks.push(chunk); }
    return Buffer.concat(chunks);
  } catch (error) { if (error instanceof SmokeError) throw error; throw new SmokeError('stand-transport'); }
}

export async function verifySource(v) {
  await verifyCheckout(v.sourceRoot);
  await verifyDist(join(v.sourceRoot, 'apps/web/dist'), v.assets);
  const messages = {};
  for (const locale of LOCALES) messages[locale] = JSON.parse(gitRead(v.sourceRoot, 'show', `${SOURCE}:apps/web/messages/${locale}.json`));
  return messages;
}

export async function verifyStand(v) {
  validateFixture(v);
  let marker; try { marker = JSON.parse((await boundedGet(v.target + markerPath(v))).toString()); } catch { throw new SmokeError('stand-marker'); }
  require(markerMatches(marker, v), 'stand-marker-binding');
  for (const a of v.assets) require(hash(await boundedGet(v.target + a.path)) === a.sha256, 'stand-asset-hash');
  const htmlHash = v.assets.find(a => a.path === '/index.html').sha256;
  for (const path of ['/', ...Object.keys(PAGES)]) require(hash(await boundedGet(v.target + path)) === htmlHash, 'stand-spa-fallback');
  validateFixture(v);
}

const messageAt = (messages, key) => key.split('.').reduce((value, name) => value?.[name], messages);
export async function apiCheck(driver, path, kind, actor) {
  require(path === '/api/auth/me' || Object.values(PAGES).some(p => p.api === path), 'probe-path');
  const result = await driver.asyncScript(browserGet, [path, kind, actor]);
  require(result?.transport === true && result.json === true && result.noStore === true &&
    result.matched === true && (kind !== 'denied' || result.problem === true) && result.status === (kind === 'denied' ? 403 : 200), 'api-assertion');
  return { status: result.status, noStore: true, contractMatched: true, problemDetails: kind === 'denied' };
}

async function observe(driver, v, path, locale, messages) {
  const page = PAGES[path], title = messageAt(messages, page.title);
  require(typeof title === 'string' && typeof messages.common.appName === 'string', 'translation-key');
  const loading = ['common.loading', 'lps.loading', 'lpsOperator.loading', 'catalog.loading'].map(k => messageAt(messages, k)).filter(Boolean);
  const errors = ['common.error', 'catalog.error', 'profile.loadError', 'adminAccounts.loadError', 'references.loadError'].map(k => messageAt(messages, k)).filter(Boolean);
  const lpsMessages = path === '/lps/operator' ? messages.lpsOperator : messages.lps;
  const lps = page.ready === 'lps-result' ? { suffixes: [...lpsMessages.found.matchAll(/\{\{total\} ([^{}]+)\}/g)].map(m => m[1]), empty: lpsMessages.empty } : null;
  const until = Date.now() + 12_000;
  do {
    require(Date.now() < v.window.until, 'stand-window-expired');
    const current = await driver.command('GET', '/url');
    require(typeof current === 'string' && current.startsWith(v.target + '/'), 'browser-left-origin');
    const result = checkedObservation(await driver.sync(`return (${pageObservation.toString()})(...arguments)`, [path, locale, title, messages.common.appName, page.ready, loading, errors, v.assets.map(a => a.path), lps]));
    require(result?.resourcesBound === true, 'browser-unbound-resource');
    if (OBSERVATION_KEYS.every(key => result[key] === true)) return result;
    await pause(150);
  } while (Date.now() < until);
  throw new SmokeError('page-assertion');
}

async function switchLocale(driver, current, next, messages) {
  const label = messages[current].common.language;
  await driver.click('css selector', `button[aria-label=${JSON.stringify(label)}]`);
  const text = { en: 'English', ru: 'Русский', kk: 'Қазақша' }[next];
  await driver.click('xpath', `//*[@role='menuitemradio' and normalize-space(.)='${text}']`);
}

export async function runChannel(v, channel, driver, messages) {
  const report = { schemaVersion: 2, kind: 'imbc-browser-readonly-smoke', sourceSha: SOURCE, channel,
    outcome: 'incomplete', ownerAttested: v.attestation, observed: { sourceAndAssetsBefore: false, sourceAndAssetsAfter: false },
    configSha256: v.configSha256, assetManifestSha256: hash(JSON.stringify(v.assets)),
    from: Date.now(), until: null, rows: [], browsers: [], browserProof: null,
    cleanup: { confirmed: true, ownerAction: null, sessions: [] }, errorCode: null };
  try {
    const pin = v.browserPins.find(p => p.channel === channel);
    require(pin, 'browser-pin-unavailable');
    const proof = await verifyBrowserPin(pin); report.browserProof = proof.receipt;
    await verifySource(v); await verifyStand(v); report.observed.sourceAndAssetsBefore = true;
    for (const role of ROLES) {
      const matrix = MATRIX[role], saved = v.sessions.find(s => s.role === role);
      // Never send the raw session in a script argument; cookie installation is the only use.
      const { session: token, ...identity } = saved, actor = { ...identity, home: matrix.home };
      let active = null;
      try {
        const capabilities = await driver.open(channel, pin, proof.binary);
        await driver.navigate(v.target + '/favicon.png');
        require(await driver.command('GET', '/url') === v.target + '/favicon.png', 'cookie-bootstrap-origin');
        const ua = await driver.sync('return navigator.userAgent');
        require(browserMatches(channel, capabilities, ua, pin), 'browser-identity');
        const window = await driver.command('GET', '/window');
        require(typeof window === 'string' && window.length > 0, 'browser-window');
        const windowSha256 = hash(window);
        report.browsers.push({ role, version: capabilities.browserVersion, windowSha256 });
        await driver.command('DELETE', '/cookie');
        await driver.command('POST', '/cookie', { cookie: { name: v.cookieName, value: token, path: '/', secure: v.target.startsWith('https:'), httpOnly: true, sameSite: 'Lax' } });
        await driver.command('POST', '/cookie', { cookie: { name: 'NEXT_LOCALE', value: 'en', path: '/', secure: v.target.startsWith('https:'), sameSite: 'Lax' } });
        for (const locale of LOCALES) {
          if (locale !== 'en') {
            await switchLocale(driver, LOCALES[LOCALES.indexOf(locale) - 1], locale, messages);
            await observe(driver, v, matrix.home, locale, messages[locale]);
          }
          const cases = [{ kind: 'landing', path: matrix.home }, ...matrix.allowed.map(path => ({ kind: 'allowed', path })), ...matrix.denied.map(path => ({ kind: 'denied', path }))];
          for (const step of cases) {
            active = { role, locale, ...step, windowSha256, startedAt: Date.now() };
            await driver.navigate(v.target + '/');
            await observe(driver, v, matrix.home, locale, messages[locale]);
            await apiCheck(driver, '/api/auth/me', 'me', actor);
            if (step.kind === 'allowed') await driver.click('css selector', `a[href=${JSON.stringify(step.path)}]`);
            if (step.kind === 'denied') {
              const linkVisible = await driver.sync(`return (${visibleLink.toString()})(...arguments)`, [step.path]);
              require(linkVisible === false, 'forbidden-navigation-visible');
              await driver.navigate(v.target + step.path);
            }
            const destination = step.kind === 'denied' ? matrix.home : step.path;
            const observation = await observe(driver, v, destination, locale, messages[locale]);
            const api = await apiCheck(driver, PAGES[step.path].api, step.kind === 'denied' ? 'denied' : PAGES[step.path].kind, actor);
            await apiCheck(driver, '/api/auth/me', 'me', actor);
            require(hash(await driver.command('GET', '/window')) === windowSha256, 'browser-window-changed');
            // Check again after HTTP and authority observations; the live window must still match.
            await observe(driver, v, destination, locale, messages[locale]);
            report.rows.push({ ...active, outcome: 'passed', finishedAt: Date.now(), api, observation }); active = null;
          }
          await driver.navigate(v.target + '/');
          await observe(driver, v, matrix.home, locale, messages[locale]);
        }
      } catch (error) {
        report.rows.push({ ...(active ?? { role, locale: null, kind: 'setup', path: null }), outcome: 'failed',
          errorCode: error instanceof SmokeError ? error.code : 'browser-run-failed', finishedAt: Date.now() });
      } finally { report.cleanup.sessions.push({ role, ...await driver.close() }); }
    }
    await verifyBrowserPin(pin);
    await verifySource(v); await verifyStand(v); report.observed.sourceAndAssetsAfter = true;
    report.outcome = channelResult(report.rows);
  } catch (error) {
    report.errorCode = error instanceof SmokeError ? error.code : 'smoke-precondition-failed';
    Object.assign(report.cleanup, cleanupState(driver));
  }
  report.until = Date.now();
  return report;
}

async function main() {
  if (process.argv.slice(2).join(' ') === '--help') { console.log(usage); return; }
  const options = flags(process.argv.slice(2));
  const v = await privateFixture(options.fixture);
  require(options.webdriver !== v.target, 'webdriver-is-app-origin');
  const driver = new WebDriver(options.webdriver);
  const messages = await verifySource(v);
  const { report, persisted } = await withReceipt(options.output, options.channel,
    () => runChannel(v, options.channel, driver, messages), async () => {
      try { await driver.close(); } catch { /* The retained state determines the owner action. */ }
      return cleanupState(driver);
    });
  console.log(JSON.stringify({ channel: report.channel, attempted: report.attempted, outcome: report.outcome,
    rows: report.rows.length, errorCode: report.errorCode, receiptPersisted: persisted,
    cleanup: { confirmed: report.cleanup.confirmed, ownerAction: report.cleanup.ownerAction } }));
  if (report.outcome !== 'passed-readonly-smoke' || !persisted) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(error => {
  console.error(JSON.stringify({ attempted: false, outcome: 'not-run', errorCode: error instanceof SmokeError ? error.code : 'smoke-precondition-failed' }));
  process.exitCode = 1;
});
