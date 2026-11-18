import { loopbackOrigin, UUID, meMatches } from '../nfr07/contract.mjs';

export { meMatches };
export const SOURCE = 'f4091c7b597d28c98958e0a21da547947b37dba6';
export const ROLES = ['manufacturer', 'expert', 'administrator', 'director', 'operator', 'observer'];
export const LOCALES = ['en', 'ru', 'kk'];
export const CHANNELS = ['chrome', 'edge', 'firefox', 'safari'];
export class SmokeError extends Error { constructor(code) { super(code); this.code = code; } }
export const require = (condition, code) => { if (!condition) throw new SmokeError(code); };
export const fields = (v, keys) => v && typeof v === 'object' && !Array.isArray(v) &&
  Object.keys(v).length === keys.length && keys.every(key => Object.hasOwn(v, key));
export const sha256Pattern = /^[a-f0-9]{64}$/;

// Product authentication is deliberately macOS-only. No UA-based Chromium -> Google Chrome promotion.
export const PRODUCTS = {
  chrome: { product: 'Google Chrome', id: 'com.google.Chrome', executable: 'Google Chrome', team: 'EQHXZ8M8AV' },
  edge: { product: 'Microsoft Edge', id: 'com.microsoft.edgemac', executable: 'Microsoft Edge', team: 'UBF8T346G9' },
  firefox: { product: 'Mozilla Firefox', id: 'org.mozilla.firefox', executable: 'firefox', team: '43AQ936H96' },
  safari: { product: 'Apple Safari', id: 'com.apple.Safari', executable: 'Safari', team: null },
};
export function validateBrowserPin(pin) {
  const product = PRODUCTS[pin?.channel];
  require(product && fields(pin, ['channel', 'product', 'version', 'appBundle', 'binarySha256', 'attestation']), 'browser-pin-shape');
  require(pin.product === product.product && typeof pin.version === 'string' && /^\d+(?:\.\d+){0,3}$/.test(pin.version) &&
    typeof pin.appBundle === 'string' && /^\/(?:[^\u0000-\u001f\u007f]+)\.app$/.test(pin.appBundle) && sha256Pattern.test(pin.binarySha256), 'browser-pin-product');
  require(fields(pin.attestation, ['headed', 'dedicatedDriver', 'driverUsesPinnedBinary', 'noArgumentOverrides']) &&
    Object.values(pin.attestation).every(v => v === true), 'browser-owner-attestation');
  return pin;
}

// Independent expectations: canonical 2026-11-16 RU v1.4 §4, LPS-03, OPR-31, GEN-08, ACC-02/06.
// Do not derive expectations from destinationFor/can: a broken guard must fail this matrix.
export const PAGES = {
  '/profile': { title: 'nav.profile', ready: 'a[href^="/profile/"]', api: '/api/v1/profiles/own', kind: 'profile' },
  '/reviews': { title: 'reviews.title', ready: 'table', api: '/api/v1/reviews/queue', kind: 'list' },
  '/admin/accounts': { title: 'adminAccounts.title', ready: '[data-slot="card"]', api: '/api/v1/admin/accounts', kind: 'accounts' },
  '/dashboard': { title: 'dashboard.title', ready: '[data-slot="card"]', api: '/api/v1/dashboard', kind: 'dashboard' },
  '/catalog': { title: 'catalog.title', ready: 'table', api: '/api/v1/catalog/search', kind: 'catalog' },
  '/references': { title: 'references.title', ready: '[role="tablist"]', api: '/api/v1/dictionaries/certificate_type/entries?status=active&page=1', kind: 'list' },
  '/account': { title: 'account.title', ready: 'dl', api: '/api/auth/me', kind: 'me' },
  '/lps': { title: 'lps.title', ready: 'lps-result', api: '/api/v1/lps/entries', kind: 'list' },
  '/lps/operator': { title: 'lpsOperator.title', ready: 'lps-result', api: '/api/v1/lps/operator/entries', kind: 'list' },
};
export const MATRIX = {
  manufacturer: { home: '/profile', allowed: ['/account'], denied: ['/catalog', '/lps'] },
  expert: { home: '/reviews', allowed: ['/catalog', '/lps', '/account'], denied: ['/admin/accounts'] },
  administrator: { home: '/admin/accounts', allowed: ['/references', '/lps', '/account'], denied: ['/catalog'] },
  director: { home: '/dashboard', allowed: ['/catalog', '/lps', '/account'], denied: ['/admin/accounts'] },
  operator: { home: '/dashboard', allowed: ['/catalog', '/lps/operator', '/account'], denied: ['/reviews'] },
  observer: { home: '/dashboard', allowed: ['/catalog', '/account'], denied: ['/lps', '/admin/accounts'] },
};

export function validateFixture(v, now = Date.now()) {
  require(fields(v, ['schemaVersion', 'purpose', 'cohort', 'target', 'sourceRoot', 'sourceSha', 'configSha256',
    'window', 'attestation', 'cookieName', 'sessions', 'assets', 'browserPins']), 'fixture-shape');
  require(v.schemaVersion === 2 && v.purpose === 'imbc-uat-readonly-disposable', 'fixture-purpose');
  try { loopbackOrigin(v.target); } catch { throw new SmokeError('target-not-loopback'); }
  require(typeof v.cohort === 'string' && /^[a-f0-9]{12}$/.test(v.cohort), 'fixture-cohort');
  require(v.sourceSha === SOURCE && sha256Pattern.test(v.configSha256), 'fixture-source');
  require(typeof v.sourceRoot === 'string' && v.sourceRoot.startsWith('/'), 'fixture-source-root');
  require(fields(v.window, ['from', 'until']) && Number.isSafeInteger(v.window.from) && Number.isSafeInteger(v.window.until) &&
    v.window.from <= now && now < v.window.until && v.window.until - v.window.from <= 24 * 60 * 60_000, 'fixture-window');
  require(fields(v.attestation, ['disposable', 'syntheticOnly', 'realAppModule', 'realSessionService', 'noResponseOverrides', 'providersDisabled', 'workersStopped']) &&
    Object.values(v.attestation).every(flag => flag === true), 'fixture-owner-attestation');
  require(Array.isArray(v.browserPins) && v.browserPins.length > 0 && v.browserPins.length <= 4, 'fixture-browser-pins');
  const channels = new Set();
  for (const pin of v.browserPins) { validateBrowserPin(pin); require(!channels.has(pin.channel), 'fixture-duplicate-browser'); channels.add(pin.channel); }
  require(['imbc-session', '__Host-imbc-session'].includes(v.cookieName) &&
    (v.cookieName !== '__Host-imbc-session' || v.target.startsWith('https:')), 'fixture-cookie');
  require(Array.isArray(v.sessions) && v.sessions.length === 6, 'fixture-six-sessions');
  const roles = new Set(), accounts = new Set(), tokens = new Set();
  for (const s of v.sessions) {
    require(fields(s, ['role', 'accountId', 'organizationId', 'email', 'session']) && ROLES.includes(s.role) &&
      UUID.test(s.accountId) && UUID.test(s.organizationId) && s.email === `${s.role}@uat-${v.cohort}.local` &&
      typeof s.session === 'string' && /^[A-Za-z0-9_-]{43}$/.test(s.session), 'fixture-session');
    require(!roles.has(s.role) && !accounts.has(s.accountId) && !tokens.has(s.session), 'fixture-duplicate-session');
    roles.add(s.role); accounts.add(s.accountId); tokens.add(s.session);
  }
  require(Array.isArray(v.assets) && v.assets.length >= 4 && v.assets.length <= 512, 'fixture-assets');
  const paths = new Set();
  for (const asset of v.assets) {
    require(fields(asset, ['path', 'sha256']) && typeof asset.path === 'string' &&
      (/^\/assets\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.(?:js|css|woff2|png|svg|jpg|jpeg|webp|ico)$/.test(asset.path) || ['/index.html', '/favicon.png'].includes(asset.path)) &&
      sha256Pattern.test(asset.sha256) && !paths.has(asset.path), 'fixture-asset');
    paths.add(asset.path);
  }
  require(paths.has('/index.html') && paths.has('/favicon.png') && [...paths].some(p => p.endsWith('.js')) && [...paths].some(p => p.endsWith('.css')), 'fixture-assets-incomplete');
  return v;
}

export const markerPath = v => `/__imbc_uat/${v.cohort}.json`;
export function markerMatches(m, v) {
  return fields(m, ['purpose', 'cohort', 'sourceSha', 'configSha256', 'window']) &&
    m.purpose === v.purpose && m.cohort === v.cohort && m.sourceSha === v.sourceSha &&
    m.configSha256 === v.configSha256 && fields(m.window, ['from', 'until']) &&
    m.window.from === v.window.from && m.window.until === v.window.until;
}

export function browserMatches(channel, cap, userAgent, pin) {
  try { validateBrowserPin(pin); } catch { return false; }
  if (pin.channel !== channel || cap?.browserVersion !== pin.version) return false;
  if (!CHANNELS.includes(channel) || typeof cap?.browserVersion !== 'string' || !/^\d+(?:\.\d+){0,3}$/.test(cap.browserVersion)) return false;
  const name = { chrome: 'chrome', edge: 'MicrosoftEdge', firefox: 'firefox', safari: 'safari' }[channel];
  if (cap.browserName !== name || typeof userAgent !== 'string' || /Headless|Playwright|PhantomJS/i.test(userAgent)) return false;
  if (cap.headless === true || cap['moz:headless'] === true || (channel === 'firefox' && cap['moz:headless'] !== false)) return false;
  for (const key of ['goog:chromeOptions', 'ms:edgeOptions', 'moz:firefoxOptions']) {
    const args = cap[key]?.args;
    if (args !== undefined && (!Array.isArray(args) || args.some(arg => typeof arg !== 'string' || /headless/i.test(arg)))) return false;
  }
  const major = cap.browserVersion.split('.')[0];
  if (channel === 'chrome') return new RegExp(`Chrome/${major}\\.`).test(userAgent) && !/Edg\//.test(userAgent);
  if (channel === 'edge') return new RegExp(`Edg/${major}\\.`).test(userAgent);
  if (channel === 'firefox') return new RegExp(`Firefox/${major}\\.`).test(userAgent);
  return new RegExp(`Version/${major}\\.`).test(userAgent) && /Safari\//.test(userAgent) && !/Chrome|Chromium|Edg|Firefox|Playwright/.test(userAgent);
}

export function channelResult(rows) {
  const expectedCount = ROLES.reduce((total, role) => total + LOCALES.length *
    (1 + MATRIX[role].allowed.length + MATRIX[role].denied.length), 0);
  if (rows.length !== expectedCount || rows.some(row => !ROLES.includes(row.role) || !LOCALES.includes(row.locale) || row.outcome !== 'passed')) return 'incomplete';
  return ROLES.every(role => LOCALES.every(locale => {
    const m = MATRIX[role];
    const expected = [`landing:${m.home}`, ...m.allowed.map(path => `allowed:${path}`), ...m.denied.map(path => `denied:${path}`)];
    const cell = rows.filter(row => row.role === role && row.locale === locale);
    return cell.length === expected.length && expected.every(id => cell.filter(row => `${row.kind}:${row.path}` === id && row.outcome === 'passed').length === 1);
  })) ? 'passed-readonly-smoke' : 'incomplete';
}
