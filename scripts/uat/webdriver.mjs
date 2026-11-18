import { SmokeError, require, fields, CHANNELS, validateBrowserPin } from './contract.mjs';
import { loopbackOrigin } from '../nfr07/contract.mjs';

export const cleanupState = driver => driver.id === null && !driver.creationUnknown
  ? { confirmed: true, ownerAction: null }
  : { confirmed: false, ownerAction: 'destroy-dedicated-webdriver-and-owned-automation-windows' };

export const OBSERVATION_KEYS = ['pathMatches', 'localeMatches', 'titleMatches', 'headingMatches', 'ready', 'visible', 'focused', 'resourcesBound'];
export function checkedObservation(value) {
  require(fields(value, OBSERVATION_KEYS) && OBSERVATION_KEYS.every(key => typeof value[key] === 'boolean'), 'page-observation-shape');
  return Object.fromEntries(OBSERVATION_KEYS.map(key => [key, value[key]]));
}

export function visibleLink(path) {
  return [...document.querySelectorAll('a')].some(element => {
    if (element.getAttribute('href') !== path || ![...element.getClientRects()].some(rect => rect.width > 0 && rect.height > 0)) return false;
    for (let current = element; current; current = current.parentElement) {
      const style = getComputedStyle(current);
      if (current.hidden || ['hidden', 'collapse'].includes(style.visibility) || style.display === 'none' || style.opacity === '0') return false;
    }
    return true;
  });
}

/** Existing dedicated local WebDriver only. Never starts a browser service, downloads or installs. */
export class WebDriver {
  constructor(origin, fetcher = fetch) {
    try { loopbackOrigin(origin); } catch { throw new SmokeError('webdriver-not-loopback'); }
    require(origin.startsWith('http:'), 'webdriver-requires-local-http');
    this.origin = origin; this.fetcher = fetcher; this.id = null; this.creationUnknown = false;
  }
  async request(method, path, body) {
    let r, payload;
    try {
      r = await this.fetcher(this.origin + path, { method, redirect: 'error', signal: AbortSignal.timeout(20_000),
        headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const text = await r.text();
      require(text.length < 2 * 1024 * 1024, 'webdriver-oversize');
      payload = JSON.parse(text);
    } catch { throw new SmokeError('webdriver-transport'); }
    // Vendor errors may contain cookies, full URLs, page text or arguments. Never expose them.
    if (r.status === 404 && payload?.value?.error === 'invalid session id') throw new SmokeError('webdriver-session-absent');
    require(r.ok && payload && Object.hasOwn(payload, 'value') && !payload.value?.error, 'webdriver-command');
    return payload.value;
  }
  async open(channel, pin, binary) {
    require(CHANNELS.includes(channel), 'browser-channel');
    validateBrowserPin(pin);
    require(pin.channel === channel && typeof binary === 'string' && binary.startsWith('/'), 'browser-pin-product');
    require(this.id === null && !this.creationUnknown, 'webdriver-cleanup-required');
    const browserName = { chrome: 'chrome', edge: 'MicrosoftEdge', firefox: 'firefox', safari: 'safari' }[channel];
    this.creationUnknown = true;
    const value = await this.request('POST', '/session', { capabilities: { alwaysMatch: {
      browserName, browserVersion: pin.version, acceptInsecureCerts: false, pageLoadStrategy: 'normal',
      ...(channel === 'chrome' ? { 'goog:chromeOptions': { binary, args: ['--disable-background-networking', '--disable-component-update', '--no-first-run'] } } : {}),
      ...(channel === 'edge' ? { 'ms:edgeOptions': { binary, args: ['--disable-background-networking', '--disable-component-update', '--no-first-run'] } } : {}),
      ...(channel === 'firefox' ? { 'moz:firefoxOptions': { binary, args: [] } } : {}),
    } } });
    require(typeof value?.sessionId === 'string' && /^[A-Za-z0-9-]{1,128}$/.test(value.sessionId), 'webdriver-session');
    this.id = value.sessionId; this.creationUnknown = false;
    await this.command('POST', '/timeouts', { implicit: 0, pageLoad: 15_000, script: 15_000 });
    await this.command('POST', '/window/rect', { width: 1440, height: 1000 });
    return value.capabilities;
  }
  command(method, path, body) {
    require(this.id !== null, 'webdriver-no-session');
    return this.request(method, `/session/${this.id}${path}`, body);
  }
  navigate(url) { return this.command('POST', '/url', { url }); }
  sync(script, args = []) { return this.command('POST', '/execute/sync', { script, args }); }
  asyncScript(fn, args = []) { return this.command('POST', '/execute/async', { script: `(${fn.toString()})(...arguments)`, args }); }
  async click(using, value) {
    let found; const until = Date.now() + 4000;
    do {
      try { found = await this.command('POST', '/element', { using, value }); break; }
      catch (error) { if (Date.now() >= until) throw error; await new Promise(resolve => setTimeout(resolve, 100)); }
    } while (Date.now() < until);
    const element = found?.['element-6066-11e4-a52e-4f735466cecf'];
    require(typeof element === 'string', 'webdriver-element');
    await this.command('POST', `/element/${encodeURIComponent(element)}/click`, {});
  }
  async close() {
    if (this.id === null) { require(!this.creationUnknown, 'webdriver-cleanup-unknown'); return { confirmed: true, attempts: 0 }; }
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        require(await this.command('DELETE', '') === null, 'webdriver-delete-unconfirmed');
        this.id = null; return { confirmed: true, attempts: attempt };
      } catch (error) {
        if (error instanceof SmokeError && error.code === 'webdriver-session-absent') {
          this.id = null; return { confirmed: true, attempts: attempt };
        }
      }
    }
    // Preserve ID in memory for a later bounded retry. It must never enter the receipt/log.
    throw new SmokeError('webdriver-cleanup-unknown');
  }
}

// Executes inside the real browser. No fetch/XHR interception, response stubbing or app globals.
// Bodies, identities and user agent never leave the browser in receipts; only small predicates do.
export function browserGet(path, kind, expected, done) {
  (async () => {
    const r = await fetch(path, { method: 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10_000) });
    const text = await r.text();
    if (text.length > 4 * 1024 * 1024) return done({ transport: false });
    let b; try { b = JSON.parse(text); } catch { return done({ transport: false }); }
    const list = b && Array.isArray(b.items) && Number.isInteger(b.total) && b.total >= 0;
    let matched = false;
    const mediaType = (r.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    const problem = mediaType === 'application/problem+json' && r.status === 403 && b?.status === 403 && b.code === 'forbidden' && b.instance === path;
    if (kind === 'denied') matched = problem;
    if (kind === 'list') matched = list;
    if (kind === 'profile') matched = typeof b?.profileId === 'string' && typeof b.organizationName === 'string' &&
      typeof b.bin === 'string' && Number.isInteger(b.completenessPct) && b.completenessPct >= 0 && b.completenessPct <= 100;
    if (kind === 'accounts') matched = Array.isArray(b?.organizations) && Object.hasOwn(b, 'imbcMailbox');
    if (kind === 'dashboard') matched = Number.isInteger(b?.total) && Array.isArray(b.byRegion) && typeof b.updateStatus === 'object';
    if (kind === 'catalog') matched = list && b.contractVersion === 2 && b.view === (['expert', 'director'].includes(expected.role) ? 'internal' : 'public');
    if (kind === 'me') matched = b?.user?.id === expected.accountId && b.user.organizationId === expected.organizationId &&
      b.user.role === expected.role && b.user.email === expected.email && b.gates?.mfa === true &&
      b.gates.responsibility === true && b.gates.initialNdaRequired !== true && b.homePath === expected.home;
    done({ transport: true, status: r.status, matched: matched === true,
      noStore: /(?:^|,)\s*no-store\s*(?:,|$)/i.test(r.headers.get('cache-control') ?? ''),
      problem, json: kind === 'denied' ? mediaType === 'application/problem+json' : mediaType === 'application/json' });
  })().catch(() => done({ transport: false }));
}

export function pageObservation(path, locale, title, appName, ready, loading, errors, assets, lps) {
  const visible = element => {
    if (!element || element.hidden || ![...element.getClientRects()].some(rect => rect.width > 0 && rect.height > 0)) return false;
    for (let current = element; current; current = current.parentElement) {
      const style = getComputedStyle(current);
      if (current.hidden || ['hidden', 'collapse'].includes(style.visibility) || style.display === 'none' || style.opacity === '0') return false;
    }
    return true;
  };
  const main = document.querySelector('main');
  const headings = [...document.querySelectorAll('h1')].filter(visible);
  const busy = [...document.querySelectorAll('[data-slot="skeleton"],[aria-busy="true"],[role="alert"]')].some(visible) ||
    [...document.querySelectorAll('[role="status"]')].some(e => visible(e) && loading.includes(e.textContent?.trim())) ||
    [...(main?.querySelectorAll('p,div,span') ?? [])].some(e => visible(e) && errors.includes(e.textContent?.trim()));
  const resources = [...performance.getEntriesByType('resource').map(e => e.name), ...[...document.scripts].map(s => s.src).filter(Boolean)];
  const resourcesBound = resources.every(raw => {
    const url = new URL(raw, location.href);
    return url.origin === location.origin && (url.pathname.startsWith('/api/') || url.pathname === '/favicon.png' || assets.includes(url.pathname));
  });
  let dataReady = !!main && [...main.querySelectorAll(ready === 'lps-result' ? '[role="status"]' : ready)].some(visible);
  if (ready === 'lps-result') {
    const statuses = [...(main?.querySelectorAll('[role="status"]') ?? [])].filter(visible).map(e => e.textContent?.trim());
    const escaped = (lps?.suffixes ?? []).map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    const found = escaped && statuses.find(text => new RegExp(`^[0-9][0-9 ,\\u00a0\\u202f]* (?:${escaped})$`).test(text));
    const emptyCount = found && /^0 /.test(found);
    const visibleRows = [...(main?.querySelectorAll('table tbody tr') ?? [])].some(visible);
    const emptyState = [...(main?.querySelectorAll('h2,p') ?? [])].some(e => visible(e) && e.textContent?.trim() === lps?.empty);
    dataReady = Boolean(found && (emptyCount ? emptyState && !visibleRows : visibleRows));
  }
  return {
    pathMatches: location.pathname === path && !location.search && !location.hash,
    localeMatches: document.documentElement.lang === locale,
    titleMatches: document.title === `${title} · ${appName}` && document.querySelectorAll('title').length === 1,
    headingMatches: headings.length === 1 && headings[0].textContent?.trim() === title,
    ready: dataReady && !busy,
    visible: document.visibilityState === 'visible', focused: document.hasFocus(), resourcesBound,
  };
}
