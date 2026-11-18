export const PROFILE_COUNT = 2000;
export const OPERATOR_COUNT = 196;
export const UPLOAD_COUNT = 4;
export const USER_COUNT = OPERATOR_COUNT + UPLOAD_COUNT;
export const UPLOAD_BYTES = 25 * 1024 * 1024;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const WARMUP_MS = 30_000;
export const LOAD_DURATION_MS = 300_000;
export const OBSERVATION_GAP_MS = 20_000;
export const RUN_TIMEOUT_MS = 9 * 60_000;
export const LIMITS_MS = Object.freeze({ login: 2000, search: 1000, company: 1500, upload: 30000 });
export const MARKER_KIND = 'imbc-nfr07-disposable';

const fields = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(k => Object.prototype.hasOwnProperty.call(value, k));
const require = (condition, message) => { if (!condition) throw new Error(message); };

export function loopbackOrigin(value) {
  require(typeof value === 'string', 'Target must be an explicit loopback HTTP(S) origin.');
  const match = /^(https?):\/\/(127\.0\.0\.1|\[::1\]):([1-9][0-9]{0,4})$/.exec(value);
  require(match && Number(match[3]) >= 1024 && Number(match[3]) <= 65535,
    'Target must be a literal loopback origin on a non-privileged port.');
  return value;
}

export const profilePrefix = (cohort) => 'NFR07' + cohort;
export const markerPath = (cohort) => '/__imbc_nfr07/' + cohort;
export const validBuildConfig = (buildSha, configSha256) =>
  typeof buildSha === 'string' && /^[0-9a-f]{40}$/.test(buildSha) &&
  typeof configSha256 === 'string' && /^[0-9a-f]{64}$/.test(configSha256);
export const markerMatches = (body, context) =>
  fields(body, ['kind', 'cohort', 'buildSha', 'configSha256', 'profiles', 'users']) &&
  body.kind === MARKER_KIND && body.cohort === context.cohort &&
  body.buildSha === context.buildSha && body.configSha256 === context.configSha256 &&
  body.profiles === PROFILE_COUNT && body.users === USER_COUNT;

export function validateFixture(value) {
  require(fields(value, ['schemaVersion', 'purpose', 'target', 'cohort', 'buildSha', 'configSha256', 'cookieName', 'sessions']),
    'Fixture keys do not match the NFR-07 contract.');
  require(value.schemaVersion === 2 && value.purpose === MARKER_KIND, 'Synthetic disposable fixture is required.');
  loopbackOrigin(value.target);
  require(typeof value.cohort === 'string' && /^[a-f0-9]{12}$/.test(value.cohort), 'Invalid synthetic cohort label.');
  require(validBuildConfig(value.buildSha, value.configSha256), 'A build SHA and configuration SHA-256 are required.');
  require(value.cookieName === 'imbc-session' || value.cookieName === '__Host-imbc-session', 'Unsupported session cookie name.');
  require(value.cookieName !== '__Host-imbc-session' || value.target.startsWith('https://'), 'Host session cookie requires HTTPS.');
  require(Array.isArray(value.sessions) && value.sessions.length === USER_COUNT, 'Exactly 200 distinct sessions are required.');
  const tokens = new Set(), accounts = new Set(), producers = new Set();
  for (let i = 0; i < value.sessions.length; i++) {
    const a = value.sessions[i];
    const role = i < OPERATOR_COUNT ? 'operator' : 'manufacturer';
    require(fields(a, ['accountId', 'organizationId', 'email', 'role', 'session']), 'Invalid session record shape.');
    require(typeof a.accountId === 'string' && UUID.test(a.accountId) &&
      typeof a.organizationId === 'string' && UUID.test(a.organizationId), 'Invalid synthetic session scope.');
    require(a.role === role && a.email === `${role}-${String(i + 1).padStart(3, '0')}@nfr07-${value.cohort}.local`,
      'Session roles or synthetic .local account labels do not match the cohort.');
    require(typeof a.session === 'string' && /^[A-Za-z0-9_-]{43}$/.test(a.session), 'Invalid session token shape.');
    require(!accounts.has(a.accountId) && !tokens.has(a.session), 'A session or account is shared between users.');
    require(role !== 'manufacturer' || !producers.has(a.organizationId), 'Upload users must own distinct manufacturer organizations.');
    accounts.add(a.accountId);
    tokens.add(a.session);
    if (role === 'manufacturer') producers.add(a.organizationId);
  }
  return value;
}

export function meMatches(body, expected) {
  return body?.user?.id === expected.accountId && body?.user?.organizationId === expected.organizationId &&
    body?.user?.role === expected.role && body?.user?.email === expected.email &&
    body?.gates?.mfa === true && body.gates.responsibility === true && body.gates.initialNdaRequired !== true;
}

export function catalogRoster(page, pageNumber, cohort) {
  const label = new RegExp('^' + profilePrefix(cohort) + ' [0-9]{4}$');
  require(page?.contractVersion === 2 && page.view === 'public' && page.total === PROFILE_COUNT &&
    page.page === pageNumber && page.pageSize === 100 && Array.isArray(page.items) && page.items.length === 100,
    'The public catalog must contain exactly 2,000 preverified synthetic companies.');
  return page.items.map(row => {
    require(row?.view === 'public' && typeof row.profileId === 'string' && UUID.test(row.profileId) &&
      typeof row.nameRu === 'string' && label.test(row.nameRu), 'A catalog card is outside the declared synthetic fixture.');
    return { profileId: row.profileId, name: row.nameRu };
  });
}

export function validRoster(rows, cohort) {
  const names = new Set(rows.map(row => row.name));
  return rows.length === PROFILE_COUNT && new Set(rows.map(row => row.profileId)).size === PROFILE_COUNT &&
    names.size === PROFILE_COUNT &&
    rows.every((_, i) => names.has(profilePrefix(cohort) + ' ' + String(i + 1).padStart(4, '0')));
}

export function percentile95(milliseconds) {
  const sorted = [...milliseconds].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.95) - 1] ?? null;
}
