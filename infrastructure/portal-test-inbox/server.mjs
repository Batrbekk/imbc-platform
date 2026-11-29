import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Dedicated synthetic UAT inboxes from scripts/portal-qa/browser.mjs. Never accept a request-supplied address.
export const FIXED = Object.freeze({
  manufacturer: 'manufacturer@demo.local',
  expert: 'expert@imbc.local',
  administrator: 'admin@imbc.local',
  director: 'director@imbc.local',
  operator: 'operator@operator.local',
  observer: 'observer@observer.local',
});
const UPSTREAMS = new Set(['http://imbc-public-green-ingress:8025/dev-mail/', 'http://mailpit:8025/dev-mail/']);
const subjects = ['Код входа в платформу IMBC: ', 'IMBC платформасына кіру коды: ', 'IMBC Platform sign-in code: '];
const stamp = (s) =>
  typeof s === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(s)
    ? Date.parse(s)
    : NaN;
const exact = (obj, keys) =>
  obj && typeof obj === 'object' && Object.keys(obj).sort().join('|') === keys.slice().sort().join('|');
function must(ok) {
  if (!ok) throw new Error('Invalid staging inbox configuration');
}
export function parseConfig(raw, basic, { env, origin, upstream, sender }) {
  must(
    env === 'staging' &&
      typeof origin === 'string' &&
      origin.startsWith('https://') &&
      new URL(origin).origin === origin &&
      UPSTREAMS.has(upstream),
  );
  must(typeof sender === 'string' && sender === sender.trim() && /^[^\s@,:<>]+@[^\s@,:<>]+$/.test(sender));
  must(typeof basic === 'string' && basic.length <= 1024 && /^[^:\r\n\x00-\x1f]+:[^\r\n\x00-\x1f]+$/.test(basic));
  must(
    exact(raw, ['accounts', 'version']) &&
      raw.version === 1 &&
      Array.isArray(raw.accounts) &&
      raw.accounts.length === 6,
  );
  const roles = new Set(),
    hashes = new Set();
  const accounts = raw.accounts.map((a) => {
    must(
      exact(a, ['role', 'email', 'tokenSha256', 'expiresAt']) &&
        Object.hasOwn(FIXED, a.role) &&
        a.email === FIXED[a.role] &&
        typeof a.tokenSha256 === 'string' &&
        /^[0-9a-f]{64}$/.test(a.tokenSha256) &&
        Number.isFinite(stamp(a.expiresAt)) &&
        a.expiresAt.endsWith('Z') &&
        !roles.has(a.role) &&
        !hashes.has(a.tokenSha256),
    );
    roles.add(a.role);
    hashes.add(a.tokenSha256);
    return { email: a.email, digest: Buffer.from(a.tokenSha256, 'hex'), expires: stamp(a.expiresAt) };
  });
  return {
    accounts,
    origin,
    upstream,
    sender: sender.toLowerCase(),
    basic: 'Basic ' + Buffer.from(basic).toString('base64'),
  };
}
const freshWindow = 10 * 60_000;
export function findFreshCode(messages, email, sender, now) {
  if (!Object.values(FIXED).includes(email) || !Array.isArray(messages)) return null;
  const candidates = [];
  for (const m of messages) {
    const issued = stamp(m?.Created);
    if (
      !Number.isFinite(issued) ||
      issued > now ||
      now - issued >= freshWindow ||
      m.From?.Address?.toLowerCase() !== sender ||
      !Array.isArray(m.To) ||
      m.To.length !== 1 ||
      m.To[0]?.Address?.toLowerCase() !== email ||
      !['Cc', 'Bcc'].every((k) => m[k] == null || (Array.isArray(m[k]) && m[k].length === 0)) ||
      m.Attachments !== 0 ||
      typeof m.Subject !== 'string'
    )
      continue;
    const prefix = subjects.find((p) => m.Subject.startsWith(p));
    if (!prefix) continue;
    const code = m.Subject.slice(prefix.length);
    if (code.length === 6 && /^[0-9]{6}$/.test(code)) candidates.push({ issued, code });
  }
  candidates.sort((a, b) => b.issued - a.issued);
  return candidates.length &&
    !(
      candidates[1]?.issued === candidates[0].issued &&
      candidates.some((c) => c.issued === candidates[0].issued && c.code !== candidates[0].code)
    )
    ? candidates[0].code
    : null;
}
export async function loadUpstream(cfg, email, request = fetch) {
  if (!Object.values(FIXED).includes(email) || !UPSTREAMS.has(cfg.upstream)) throw new Error('Unavailable');
  const target = new URL('api/v1/search', cfg.upstream);
  target.search = new URLSearchParams({ query: 'to:' + email, start: '0', limit: '40' }).toString();
  const res = await request(target, {
    method: 'GET',
    headers: { Authorization: cfg.basic, Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(4000),
  });
  const maximum = 384 * 1024;
  if (
    res.status !== 200 ||
    !res.body ||
    !/^application\/json(?:;|$)/i.test(res.headers.get('content-type') ?? '') ||
    Number(res.headers.get('content-length') || 0) > maximum
  ) {
    await res.body?.cancel();
    throw new Error('Unavailable');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.byteLength;
    if (size > maximum) throw new Error('Unavailable');
    chunks.push(chunk);
  }
  const js = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!Array.isArray(js.messages) || js.messages.length > 40) throw new Error('Unavailable');
  return js.messages;
}
const page = readFileSync(new URL('./page.html', import.meta.url));
const js = readFileSync(new URL('./client.js', import.meta.url));
const style = readFileSync(new URL('./style.css', import.meta.url));
const hash = (x) => "'sha256-" + createHash('sha256').update(x).digest('base64') + "'";
// No external resource, favicon, or remote JS; only this immutable inline browser code is executable.
const pageContent = Buffer.from(
  page
    .toString('utf8')
    .replace('<!-- CLIENT -->', () => '<script>' + js.toString('utf8') + '</script>')
    .replace('<!-- STYLE -->', () => '<style>' + style.toString('utf8') + '</style>'),
);
const CSP = `default-src 'none'; script-src ${hash(js)}; style-src ${hash(style)}; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; object-src 'none'; worker-src 'none'`;
export function makeServer(cfg, { now = Date.now, read = (email) => loadUpstream(cfg, email) } = {}) {
  // Valid and invalid credentials use separate buckets. Incoming addresses are not recorded or trusted.
  const slots = new Map();
  let active = 0;
  const take = (key, n, t) => {
    const b = slots.get(key);
    if (!b || t - b.at >= 60_000) {
      slots.set(key, { at: t, n: 1 });
      return true;
    }
    if (b.n >= n) return false;
    b.n++;
    return true;
  };
  const app = createServer(async (req, res) => {
    const end = (status, body = null, type = 'text/plain; charset=utf-8') => {
      res.statusCode = status;
      if (body !== null) res.setHeader('Content-Type', type);
      res.end(body);
    };
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    if (req.url === '/healthz') return req.method === 'GET' ? end(200, 'ok') : end(405);
    if (req.url === '/test-access/')
      return req.method === 'GET' ? end(200, pageContent, 'text/html; charset=utf-8') : end(405);
    if (req.url !== '/test-access/code') return end(404);
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return end(405);
    }
    if (
      (req.headers.origin !== undefined && req.headers.origin !== cfg.origin) ||
      req.headers['sec-fetch-site'] === 'cross-site'
    )
      return end(403);
    if (
      req.headers['transfer-encoding'] !== undefined ||
      (req.headers['content-length'] !== undefined && req.headers['content-length'] !== '0')
    )
      return end(400);
    const t = now(),
      auth = req.headers.authorization ?? '',
      token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    const canonical =
      token.length === 43 &&
      /^[A-Za-z0-9_-]{43}$/.test(token) &&
      Buffer.from(token, 'base64url').toString('base64url') === token;
    const digest = createHash('sha256')
      .update(canonical ? token : '')
      .digest();
    let account = null;
    for (const a of cfg.accounts) {
      const equal = timingSafeEqual(a.digest, digest);
      if (equal && canonical && a.expires > t) account = a;
    }
    const limit = () => {
      res.setHeader('Retry-After', '60');
      return end(429);
    };
    if (!account) {
      if (!take('unknown', 120, t)) return limit();
      res.setHeader('WWW-Authenticate', 'Bearer realm="IMBC staging test inbox"');
      return end(401);
    }
    if (!take(account.email, 10, t) || active >= 6) return limit();
    active++;
    try {
      const messages = await read(account.email);
      const finish = now();
      if (account.expires <= finish) return end(401);
      const code = findFreshCode(messages, account.email, cfg.sender, finish);
      return code ? end(200, JSON.stringify({ code }), 'application/json') : end(204);
    } catch {
      return end(503);
    } finally {
      active--;
    }
  });
  app.headersTimeout = 6000;
  app.requestTimeout = 8000;
  app.keepAliveTimeout = 3000;
  app.maxHeadersCount = 24;
  app.maxRequestsPerSocket = 50;
  return app;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const cfg = parseConfig(
      JSON.parse(readFileSync('/run/secrets/portal-test-inbox.json', 'utf8')),
      readFileSync('/run/secrets/mailpit-basic', 'utf8').replace(/\r?\n$/, ''),
      {
        env: process.env.TEST_INBOX_ENV,
        origin: process.env.TEST_INBOX_PUBLIC_ORIGIN,
        upstream: process.env.TEST_INBOX_UPSTREAM,
        sender: process.env.TEST_INBOX_MAIL_FROM,
      },
    );
    const app = makeServer(cfg);
    app.on('error', () => {
      process.stderr.write('Staging inbox unavailable\n');
      process.exitCode = 1;
    });
    app.listen(8080, '0.0.0.0');
    process.on('SIGTERM', () => {
      app.close();
      app.closeAllConnections();
    });
  } catch {
    process.stderr.write('Staging inbox configuration is invalid\n');
    process.exitCode = 1;
  }
}
