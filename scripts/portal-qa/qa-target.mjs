// Each browser session is tied to a specific locally owned test stack or a live SSH attestation.
// A URL, synthetic email, environment flag or old release receipt is never sufficient.
import { execFileSync } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, request as httpRequest } from 'node:http';
import { once } from 'node:events';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const refuse = () => {
  throw new Error('QA scope refused');
};
const check = (ok) => {
  if (!ok) refuse();
};
const stage = 'imbc-staging-e8f1692',
  local = 'imbc-portal-verification';
const repo = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
const required = {
  nginx: '80/tcp',
  mailpit: '8025/tcp',
  postgres: null,
  keycloak: null,
  api: null,
  worker: null,
  web: null,
  rustfs: null,
  valkey: null,
};
const integration = [
  'ADATA_API_TOKEN',
  'ADATA_API_KEY',
  'E_ONDIRIS_URL',
  'EONDIRIS_URL',
  'E_ONDIRIS_API_TOKEN',
  'EONDIRIS_API_TOKEN',
  'MP_SMTP_RELAY_CONFIG',
  'MAILPIT_RELAY_CONFIG',
];
const docker = (...a) =>
  execFileSync('docker', a, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 10000,
    maxBuffer: 4 * 1024 * 1024,
  }).trim();

export function stagingTarget(value) {
  check(
    typeof value === 'string' &&
      value.length < 255 &&
      /^[a-z_][a-z0-9_-]{0,31}@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i.test(value),
  );
  return value;
}
export async function gateBrowserRoute(route, origin, checkTarget) {
  try {
    const req = route.request(),
      u = new URL(req.url());
    if (u.origin !== origin) return await route.abort();
    if (
      !['GET', 'HEAD', 'OPTIONS'].includes(req.method()) ||
      u.pathname.startsWith('/kc/') ||
      u.pathname.startsWith('/api/auth/')
    )
      await checkTarget();
    return await route.continue();
  } catch {
    return route.abort().catch(() => {});
  }
}
function validateDocker() {
  const c = JSON.parse(docker('context', 'inspect'))[0];
  check(
    !process.env.DOCKER_HOST &&
      !process.env.DOCKER_CONTEXT &&
      !process.env.DOCKER_CONFIG &&
      c.Endpoints.docker.Host.startsWith('unix://'),
  );
}
function fixedLocal(e) {
  check(
    e.PORTAL_QA_PROJECT === local &&
      e.PORTAL_BASE === 'http://localhost:8786' &&
      e.PORTAL_MAIL?.replace(/\/$/, '') === 'http://localhost:8787',
  );
  validateDocker();
  const services = Object.keys(required);
  const names = services.map((s) => local + '-' + s + '-1');
  const inspected = JSON.parse(docker('container', 'inspect', ...names));
  const expected = {};
  for (const c of inspected) {
    const labels = c.Config.Labels,
      svc = labels['com.docker.compose.service'],
      net = local + '_default';
    check(
      services.includes(svc) &&
        c.Name === '/' + local + '-' + svc + '-1' &&
        labels['com.docker.compose.project'] === local &&
        realpathSync(labels['com.docker.compose.project.working_dir']) === repo,
    );
    check(
      c.State.Running &&
        !c.State.Restarting &&
        !c.HostConfig.Privileged &&
        Object.keys(c.NetworkSettings.Networks).join(',') === net,
    );
    const b = c.HostConfig.PortBindings ?? {},
      port = svc === 'rustfs' && Object.keys(b).length ? '9001/tcp' : required[svc];
    check(
      port
        ? Object.keys(b).join(',') === port &&
            b[port].length === 1 &&
            b[port][0].HostIp === '127.0.0.1' &&
            b[port][0].HostPort === { nginx: '8786', mailpit: '8787', rustfs: '8788' }[svc]
        : !Object.keys(b).length,
    );
    for (const m of c.Mounts) check(m.Type === 'volume' ? m.Name.startsWith(local + '_') : m.Type === 'bind' && !m.RW);
    const vars = Object.fromEntries(c.Config.Env.map((v) => [v.slice(0, v.indexOf('=')), v.slice(v.indexOf('=') + 1)]));
    check(
      integration.every((k) => !vars[k]) &&
        ['', 'false'].includes(vars.ADATA_AUTOMATIC_DISPATCH_ENABLED ?? '') &&
        ['', 'false'].includes(vars.ADATA_QUARTERLY_SYNC_ENABLED ?? '') &&
        ['', 'false'].includes(vars.MP_SMTP_RELAY_ALL ?? ''),
    );
    if (svc === 'api' || svc === 'worker') {
      const db = new URL(vars.DATABASE_URL);
      check(
        db.hostname === 'postgres' &&
          db.pathname === '/imbc' &&
          db.username === 'imbc_app' &&
          vars.S3_ENDPOINT === 'http://rustfs:9000' &&
          vars.SMTP_URL === 'smtp://mailpit:1025' &&
          vars.PUBLIC_URL === e.PORTAL_BASE,
      );
    }
    if (svc === 'keycloak') check(vars.KEYCLOAK_SMTP_HOST === 'mailpit');
    expected[svc] = c.Id;
  }
  check(Object.keys(expected).length === services.length);
  const net = JSON.parse(docker('network', 'inspect', local + '_default'))[0];
  check(
    net.Labels['com.docker.compose.project'] === local &&
      Object.keys(net.Containers).sort().join(',') === Object.values(expected).sort().join(','),
  );
  const external = docker(
    'exec',
    expected.postgres,
    'psql',
    '-XAt',
    '-v',
    'ON_ERROR_STOP=1',
    '-U',
    'imbc',
    '-d',
    'imbc',
    '-c',
    "SELECT NOT EXISTS (SELECT FROM user_accounts WHERE email !~* '@[^@]+[.]local$') AND NOT EXISTS (SELECT FROM organizations WHERE nullif(btrim(notification_mailbox),'') is not null AND btrim(notification_mailbox) !~* '@[^@]+[.]local$')",
  );
  check(external === 't');
  return { project: local, ids: Object.values(expected), api: expected.api };
}
export function runtimeStamp(rows, networks) {
  check(rows.length > 0 && networks.length > 0 && rows.every((r) => r.running && !r.restarting));
  return JSON.stringify([
    rows.toSorted((a, b) => a.id.localeCompare(b.id)),
    networks.toSorted((a, b) => a.id.localeCompare(b.id)),
  ]);
}
function stamp(ids) {
  const fmt =
    '{"id":{{json .Id}},"started":{{json .State.StartedAt}},"running":{{.State.Running}},"restarting":{{.State.Restarting}},"networks":{{json .NetworkSettings.Networks}},"ports":{{json .NetworkSettings.Ports}},"bindings":{{json .HostConfig.PortBindings}}}';
  const rows = docker('container', 'inspect', '--format', fmt, ...ids)
    .split('\n')
    .map((line) => JSON.parse(line));
  check(rows.length === ids.length && rows.every((c) => ids.includes(c.id)));
  // The renderer uses Docker's "none" network: no interface or peers can reach it.
  const networks = [...new Set(rows.flatMap((r) => Object.keys(r.networks)))].filter((n) => n !== 'none').sort();
  check(networks.length >= 1 && networks.length <= 2);
  const netFmt = '{"id":{{json .Id}},"members":{{json .Containers}}}';
  const peers = docker('network', 'inspect', '--format', netFmt, ...networks)
    .split('\n')
    .map((line) => JSON.parse(line));
  return runtimeStamp(rows, peers);
}
async function bindLocalIdentity(p, e) {
  const inside = docker(
    'exec',
    p.api,
    'node',
    '-e',
    "fetch('http://keycloak:8080/kc/realms/imbc/protocol/openid-connect/certs',{redirect:'error'}).then(async r=>{if(!r.ok)throw Error();console.log(JSON.stringify((await r.json()).keys))}).catch(()=>process.exit(1))",
  );
  const res = await fetch(new URL('/kc/realms/imbc/protocol/openid-connect/certs', e.PORTAL_BASE), {
    redirect: 'error',
    signal: AbortSignal.timeout(6000),
  });
  check(res.ok);
  const keys = (await res.json()).keys;
  check(Array.isArray(keys) && keys.length > 0 && JSON.stringify(keys) === inside);
}
let active;
export async function browserAuthority() {
  return (active ??= createAuthority(process.env).catch(() => refuse()));
}
async function createAuthority(e) {
  check(!e.DEBUG && !e.PWDEBUG);
  if (e.PORTAL_QA_SCOPE === 'isolated-staging') {
    check(e.PORTAL_QA_PROJECT === stage);
    const { attestStage } = await import('./manufacturer-request/stage-scope.mjs');
    return attestStage();
  }
  let data;
  if (e.PORTAL_QA_SCOPE === 'local') data = fixedLocal(e);
  else if (e.PORTAL_QA_SCOPE === 'isolated-local') {
    const { attest } = await import('./manufacturer-request/scope.mjs');
    const project = attest();
    const ids = docker(
      'ps',
      '--no-trunc',
      '--filter',
      'label=com.docker.compose.project=' + project,
      '--format',
      '{{.ID}}',
    ).split('\n');
    check(ids.length >= 8 && ids.every((x) => /^[a-f0-9]{64}$/.test(x)));
    data = { project, ids, api: project + '-api-1' };
  } else refuse();
  const baseline = stamp(data.ids);
  await bindLocalIdentity(data, e);
  const ctl = new AbortController();
  let closed = false;
  const ensure = async () => {
    try {
      check(!closed && !ctl.signal.aborted && stamp(data.ids) === baseline);
    } catch {
      ctl.abort();
      refuse();
    }
  };
  await ensure();
  return {
    signal: ctl.signal,
    ensure,
    close: async () => {
      if (!closed) await ensure();
      closed = true;
    },
  };
}

// NFR-11: the pin, a single HTTP exchange and its release occupy one SSH protocol slot.
// Each queued hop checks the current local transport and instance independently before asking the broker to pin.
export function createStageRequestSupervisor({
  instance,
  signal,
  ensureCurrent,
  exchange,
  fail,
  onUnknown = fail,
  beforeClose = () => {},
  now = () => performance.now(),
  wall = () => Date.now(),
}) {
  let queue = Promise.resolve(),
    terminal,
    checking,
    closing;
  let sealed = false;
  const admissions = new Set();
  function accept() {
    requireLive();
    check(!sealed);
  }
  function requireLive() {
    if (terminal) throw terminal;
    signal.throwIfAborted();
  }
  function permanentlyRefuse() {
    if (!terminal) {
      terminal = Error('QA scope refused');
      fail();
    }
    throw terminal;
  }
  function unknown() {
    if (!terminal) {
      terminal = Object.assign(Error('QA request outcome unknown; scenario stopped without retry'), {
        code: 'qa_request_outcome_unknown',
      });
      onUnknown(terminal);
    }
    throw terminal;
  }
  function enqueue(work) {
    const result = queue.then(() => {
      requireLive();
      return work();
    });
    queue = result.catch(() => {});
    return result;
  }
  async function verify() {
    requireLive();
    try {
      await ensureCurrent();
      requireLive();
    } catch {
      permanentlyRefuse();
    }
  }
  async function ensure() {
    accept();
    return (checking ??= enqueue(verify).finally(() => {
      checking = undefined;
    }));
  }
  async function issueRequest(send, callerSignal) {
    requireLive();
    callerSignal?.throwIfAborted();
    return enqueue(async () => {
      callerSignal?.throwIfAborted();
      await verify();
      callerSignal?.throwIfAborted();
      const nonce = randomBytes(16).toString('hex'),
        start = now(),
        startWall = wall(),
        left = () => 6000 - Math.max(now() - start, wall() - startWall);
      let timeout, during, value;
      try {
        const reply = await exchange({ op: 'pin', instance, nonce }, 6000);
        check(reply?.pinned === nonce && Object.keys(reply).length === 1);
        signal.throwIfAborted();
        timeout = Math.min(4000, Math.floor(left() - 300));
        check(timeout > 0);
        during = AbortSignal.any([signal, AbortSignal.timeout(timeout), ...(callerSignal ? [callerSignal] : [])]);
      } catch {
        permanentlyRefuse();
      }
      async function release() {
        signal.throwIfAborted();
        const budget = Math.floor(left());
        check(budget > 0);
        const result = await exchange({ op: 'done', nonce }, budget);
        check(left() > 0 && result?.released === true && Object.keys(result).length === 1);
      }
      // A browser navigation can cancel a queued resource before send() is ever entered.
      // Only this provably unsent case can acknowledge release and keep the authority usable.
      if (during.aborted) {
        try {
          await release();
        } catch {
          permanentlyRefuse();
        }
        during.throwIfAborted();
      }
      try {
        during.throwIfAborted();
        value = await send({ signal: during, timeout });
        during.throwIfAborted();
      } catch {
        // NFR-11: timeout, cancellation or disconnect cannot prove the server did not commit.
        // Never send done, attempt compensation or permit another request on this authority.
        unknown();
      }
      try {
        await release();
      } catch {
        unknown();
      }
      return value;
    });
  }
  // Reserve before reading an authenticated upload or preparing a cookie jar. A reservation
  // admits exactly one future pin and expires when that preparation/request callback finishes.
  async function withRequest(work) {
    accept();
    const ticket = Promise.withResolvers();
    admissions.add(ticket.promise);
    let open = true,
      issued;
    try {
      return await work((send, signal) => {
        check(open && !issued);
        return (issued = issueRequest(send, signal));
      });
    } finally {
      open = false;
      try {
        await issued;
      } catch {
        /* The operation retains its error; terminal state is independently latched. */
      }
      admissions.delete(ticket.promise);
      ticket.resolve();
    }
  }
  return {
    ensure,
    withRequest,
    async ask(data) {
      accept();
      check(data?.op !== 'close');
      return enqueue(() => exchange(data));
    },
    async request(send, signal) {
      accept();
      return issueRequest(send, signal);
    },
    close() {
      if (closing) return closing;
      sealed = true;
      return (closing = (async () => {
        // An expired authority cannot finish an unstarted cookie/body preparation. A dispatched
        // request still resolves its protocol slot first, preserving "outcome unknown" on loss.
        const lost = Promise.withResolvers();
        const onLoss = () => lost.resolve();
        signal.addEventListener('abort', onLoss, { once: true });
        try {
          if (!signal.aborted) await Promise.race([Promise.all([...admissions]), lost.promise]);
        } finally {
          signal.removeEventListener('abort', onLoss);
        }
        await queue;
        requireLive();
        await verify(); // Same physical binding and instance immediately before the final broker command.
        beforeClose();
        const response = await exchange({ op: 'close' });
        check(response?.closed === true && Object.keys(response).length === 1);
        requireLive();
      })());
    },
  };
}

const hopHeaders = [
  'connection',
  'proxy-connection',
  'proxy-authenticate',
  'proxy-authorization',
  'keep-alive',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
];
function endToEnd(headers) {
  const result = { ...headers };
  const named = String(result.connection ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase());
  for (const h of [
    ...hopHeaders,
    ...named,
    'forwarded',
    'x-forwarded-host',
    'x-forwarded-proto',
    'x-forwarded-for',
    'x-original-url',
    'x-rewrite-url',
  ])
    delete result[h];
  return result;
}
async function readBounded(stream, limit) {
  const chunks = [];
  let length = 0;
  for await (const chunk of stream) {
    length += chunk.length;
    check(length <= limit);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}
function singleOriginHop(target, method, headers, body, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const req = httpRequest(target, { method, headers, agent: false, signal }, async (res) => {
      try {
        const outgoing = endToEnd(res.headers),
          status = res.statusCode;
        if (status >= 300 && status < 400 && outgoing.location) {
          const targetLocation = new URL(outgoing.location, target);
          check(targetLocation.origin === target.origin && !targetLocation.username && !targetLocation.password);
        }
        const bytes = await readBounded(res, 32 * 1024 * 1024);
        signal.throwIfAborted();
        resolve({ status, headers: outgoing, body: bytes });
      } catch (error) {
        res.destroy();
        reject(error);
      }
    });
    req.once('error', reject);
    req.end(body);
  });
}

// NFR-11: only these audited non-mutating resources may finish after the browser abandons them.
// GET auth actions, documents and other application routes do not qualify.
export function passiveStageRead(method, target) {
  if (method !== 'GET') return false;
  return (
    target.pathname === '/api/v1/catalog/search' ||
    target.pathname === '/favicon.ico' ||
    target.pathname === '/favicon.png' ||
    /^\/assets\/(?:[a-zA-Z0-9][a-zA-Z0-9_.-]{0,120}-)?[a-zA-Z0-9_-]{8,64}\.(?:js|css|woff2)$/.test(target.pathname) ||
    /^\/_next\/static\/[a-zA-Z0-9_.@()\[\]/-]+$/.test(target.pathname)
  );
}

// NFR-11: Chromium does not reroute network redirects through browserContext.route. Its HTTP
// transport must therefore guard the actual hop, including authenticated GETs and 307 POST replays.
export async function createStageBrowserTransport(origin, authority, { drainTimeoutMs = 15000 } = {}) {
  check(Number.isInteger(drainTimeoutMs) && drainTimeoutMs > 0 && drainTimeoutMs <= 15000);
  const upstream = new URL(origin);
  check(
    upstream.origin === origin &&
      upstream.protocol === 'http:' &&
      upstream.hostname === '127.0.0.1' &&
      upstream.port &&
      !upstream.username &&
      !upstream.password,
  );
  const username = 'qa',
    password = randomBytes(24).toString('hex'),
    token = Buffer.from('Basic ' + Buffer.from(username + ':' + password).toString('base64'));
  const probePath = '/__qa_transport_' + randomBytes(16).toString('hex'),
    proof = randomBytes(24).toString('hex');
  check(typeof authority.withRequest === 'function');
  const active = new AbortController();
  let accepting = true,
    closing;
  const operations = new Set(),
    sockets = new Map(),
    deliveries = new Set();
  let deliveryFailure;
  function unconfirmedDelivery() {
    const err = Object.assign(Error('QA response delivery unconfirmed'), { code: 'qa_delivery_unconfirmed' });
    if (!accepting) deliveryFailure ??= err;
    return err;
  }
  function deliver(out, result) {
    // ServerResponse.end() only queues bytes. Keep the admitted operation alive until Node
    // has actually flushed them, independently of the already acknowledged upstream pin.
    const flushed = Promise.withResolvers();
    let timer;
    const finish = () => flushed.resolve();
    const cut = () => {
      if (out.writableFinished) return finish();
      flushed.reject(unconfirmedDelivery());
    };
    const bound = () => {
      timer ??= setTimeout(() => {
        cut();
        out.destroy();
      }, drainTimeoutMs);
    };
    deliveries.add(bound);
    out.once('finish', finish);
    out.once('close', cut);
    out.once('error', cut);
    if (!accepting) bound();
    try {
      out.writeHead(result.status, result.headers);
      out.end(result.body);
    } catch {
      cut();
      out.destroy();
    }
    return flushed.promise.finally(() => {
      clearTimeout(timer);
      deliveries.delete(bound);
      out.off('finish', finish);
      out.off('close', cut);
      out.off('error', cut);
    });
  }
  const server = createServer(async (incoming, out) => {
    const socket = incoming.socket;
    sockets.set(socket, (sockets.get(socket) ?? 0) + 1);
    let ended = false;
    const finishResponse = () => {
      if (ended) return;
      ended = true;
      if (sockets.has(socket)) {
        const count = sockets.get(socket) - 1;
        sockets.set(socket, count);
        if (!accepting && count === 0) socket.end();
      }
    };
    out.once('finish', finishResponse);
    out.once('close', finishResponse);
    const disconnect = new AbortController();
    let drainPassive = false,
      abandonedBeforeClose = false;
    const downstreamGone = () => {
      if (out.writableFinished) return;
      if (accepting) abandonedBeforeClose = true;
      if (!drainPassive) disconnect.abort();
    };
    out.once('close', downstreamGone);
    out.once('error', downstreamGone);
    const refuseHttp = (status, headers = {}) => {
      if (!out.destroyed && !out.headersSent) {
        out.writeHead(status, { ...headers, 'cache-control': 'no-store', 'content-length': '0' });
        out.end();
      }
    };
    if (!accepting) return refuseHttp(503);
    try {
      let target;
      try {
        target = new URL(incoming.url);
      } catch {
        return refuseHttp(403);
      }
      if (
        target.origin !== origin ||
        target.username ||
        target.password ||
        target.hash ||
        incoming.headers.host !== upstream.host ||
        !['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(incoming.method)
      )
        return refuseHttp(403);
      const auth = Buffer.from(incoming.headers['proxy-authorization'] ?? '');
      if (auth.length !== token.length || !timingSafeEqual(auth, token))
        return refuseHttp(407, { 'proxy-authenticate': 'Basic realm="local-portal-qa"' });
      if (target.pathname === probePath && !target.search && incoming.method === 'GET')
        return refuseHttp(200, { 'x-imbc-qa-transport': proof });
      const maxFile = 25 * 1024 * 1024;
      const maxBody = /^multipart\/form-data(?:;|$)/i.test(incoming.headers['content-type'] ?? '')
        ? maxFile + 1024 * 1024
        : maxFile;
      if (Number(incoming.headers['content-length'] ?? 0) > maxBody) return refuseHttp(413);
      // Admission happens before the first await; close cannot lose this upload between body and pin.
      const operation = authority.withRequest(async (issue) => {
        let body;
        const bodyDeadline = setTimeout(() => incoming.destroy(), 15000);
        try {
          body = await readBounded(incoming, maxBody);
        } finally {
          clearTimeout(bodyDeadline);
        }
        const headers = endToEnd(incoming.headers);
        headers.host = upstream.host;
        const signal = AbortSignal.any([active.signal, disconnect.signal]);
        const result = await issue(({ signal: pin }) => {
          drainPassive = passiveStageRead(incoming.method, target);
          return singleOriginHop(target, incoming.method, headers, body, AbortSignal.any([pin, signal]));
        }, signal);
        if (out.destroyed || out.writableEnded || signal.aborted) {
          // A confirmed upstream effect is not proof its response reached the browser. A
          // previously abandoned passive read is allowed to drain in the background.
          if (!accepting && !abandonedBeforeClose && !active.signal.aborted) throw unconfirmedDelivery();
          signal.throwIfAborted();
          return;
        }
        await deliver(out, result);
      });
      operations.add(operation);
      try {
        await operation;
      } finally {
        operations.delete(operation);
      }
    } catch {
      refuseHttp(502);
    }
  });
  const denyTunnel = (_req, socket) =>
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  server.on('connection', (socket) => {
    // While accepted responses drain, this loopback listener rejects every new socket
    // before parsing a request; a keep-alive socket also checks accepting in the handler.
    if (!accepting) return socket.destroy();
    sockets.set(socket, 0);
    socket.once('close', () => sockets.delete(socket));
  });
  server.on('connect', denyTunnel);
  server.on('upgrade', denyTunnel);
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  server.keepAliveTimeout = 5000;
  server.maxConnections = 128;
  server.listen({ host: '127.0.0.1', port: 0, exclusive: true });
  await once(server, 'listening');
  function close() {
    if (closing) return closing;
    accepting = false;
    // HTTP Server.close() destroys so-called idle sockets whose end() has been called,
    // even if Node still has pending writes. Seal admission now, then close only after flush.
    for (const bound of deliveries) bound();
    for (const [socket, count] of sockets) if (count === 0) socket.end();
    return (closing = (async () => {
      await Promise.allSettled([...operations]);
      await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
      if (deliveryFailure) throw deliveryFailure;
    })());
  }
  return {
    proxy: { server: 'http://127.0.0.1:' + server.address().port, username, password },
    probeUrl: origin + probePath,
    matches: (value) => value === proof,
    close,
    abort() {
      active.abort();
      const stopped = close();
      server.closeAllConnections();
      return stopped;
    },
  };
}

// Stop admission on the same turn. Accepted uploads/direct cookie exchanges keep their own
// single-use reservation and all pins; shutting Chromium first could turn an acknowledged run into an unknown write.
export async function closeStageBrowser(chrome, transport, authority) {
  const drains = await Promise.allSettled([transport.close(), authority.close()]);
  try {
    await chrome.close();
  } catch (reason) {
    drains.push({ status: 'rejected', reason });
  }
  const failures = drains.filter((r) => r.status === 'rejected');
  if (failures.length)
    throw (failures.find((r) => r.reason?.code === 'qa_request_outcome_unknown') ?? failures[0]).reason;
}

// NFR-11: prove Chromium uses the authenticated intermediary before the context receives
// credentials. The random response proof exists only inside this process; no upstream request is needed.
export async function verifyStageBrowserTransport(context, transport) {
  const page = await context.newPage();
  try {
    const browserResponse = await page.goto(transport.probeUrl, { waitUntil: 'commit', timeout: 8000 });
    check(
      browserResponse?.status() === 200 && transport.matches(await browserResponse.headerValue('x-imbc-qa-transport')),
    );
  } finally {
    await page.close();
  }
}

// NFR-11: Playwright's APIRequestContext can use CONNECT even for HTTP. Do not open a tunnel.
// Send a single request to the exact authorized origin in a separate client inside the request pin.
export async function stageApiRequest(factory, authority, page, origin, target, options = {}) {
  const url = new URL(target);
  check(url.origin === origin && url.pathname.startsWith('/api/') && !url.username && !url.password && !url.hash);
  check(
    Object.keys(options).every((k) =>
      ['method', 'headers', 'timeout', 'maxRedirects', 'maxRetries', 'data', 'multipart'].includes(k),
    ),
  );
  const headers = options.headers ?? {};
  check(
    Object.entries(headers).every(
      ([k, v]) => k.toLowerCase() === 'cache-control' || (k.toLowerCase() === 'origin' && v === origin),
    ),
  );
  const method = (options.method ?? 'GET').toUpperCase();
  check(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method));
  return authority.withRequest(async (issue) => {
    const context = page.context(),
      cookies = await context.cookies(url.href);
    const client = await factory.newContext({ storageState: { cookies, origins: [] }, ignoreHTTPSErrors: false });
    let disposed = false;
    const dispose = async () => {
      if (!disposed) {
        disposed = true;
        await client.dispose();
      }
    };
    try {
      const result = await issue(async ({ signal, timeout }) => {
        const cancel = () => void dispose().catch(() => {});
        signal.addEventListener('abort', cancel, { once: true });
        try {
          signal.throwIfAborted();
          const r = await client.fetch(url.href, {
            ...options,
            method,
            headers,
            maxRedirects: 0,
            maxRetries: 0,
            timeout,
          });
          signal.throwIfAborted();
          const status = r.status(),
            body = await r.body(),
            withCookies = r.headersArray().some((h) => h.name.toLowerCase() === 'set-cookie');
          return { status, body, withCookies };
        } finally {
          signal.removeEventListener('abort', cancel);
        }
      });
      if (result.withCookies) {
        const after = (await client.storageState()).cookies;
        const key = (c) => JSON.stringify([c.name, c.domain, c.path, c.partitionKey ?? null]);
        const before = new Map(cookies.map((c) => [key(c), c])),
          now = new Map(after.map((c) => [key(c), c]));
        const changed = after.filter((c) => JSON.stringify(c) !== JSON.stringify(before.get(key(c))));
        const dropped = cookies.filter((c) => !now.has(key(c)));
        for (const c of dropped) await context.clearCookies({ name: c.name, domain: c.domain, path: c.path });
        if (changed.length) await context.addCookies(changed);
      }
      return { status: () => result.status, json: async () => JSON.parse(result.body.toString('utf8')) };
    } finally {
      await dispose();
    }
  });
}

// NFR-11: only the calling QA helper may construct these two Mailpit GET paths; no headers,
// credentials, retry or redirect are forwarded. Finish reading the body before releasing the pin.
export async function stageMailJson(authority, target) {
  const url = new URL(target);
  check(
    url.origin === 'http://127.0.0.1:18025' &&
      !url.username &&
      !url.password &&
      !url.hash &&
      ((url.pathname === '/dev-mail/api/v1/search' &&
        [...url.searchParams.keys()].sort().join(',') === 'limit,query,start' &&
        /^to:[a-z0-9-]+@[a-z0-9.-]+\.local$/.test(url.searchParams.get('query')) &&
        url.searchParams.get('start') === '0' &&
        url.searchParams.get('limit') === '10') ||
        (/^\/dev-mail\/api\/v1\/message\/[a-zA-Z0-9_-]{1,160}$/.test(url.pathname) && !url.search)),
  );
  const result = await authority.request(({ signal }) => singleOriginHop(url, 'GET', {}, undefined, signal));
  check(result.status === 200);
  return JSON.parse(result.body.toString('utf8'));
}

// NFR-11: a 401 from any other runtime proves nothing. Use a fresh socket with no cookie jar,
// bearer or proxy credentials; do not follow any redirect from the negative control.
export async function stageAnonymousDocumentHead(authority, origin, path) {
  check(/^\/api\/v1\/files\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/content\?version=1$/.test(path));
  const target = new URL(path, origin);
  check(target.origin === origin && target.protocol === 'http:' && target.hostname === '127.0.0.1');
  const { status } = await authority.request(({ signal }) => singleOriginHop(target, 'HEAD', {}, undefined, signal));
  check(status < 300 || status >= 400);
  return status;
}

// NFR-11: staging attests every hop; login contains many hops and must not compete with other
// roles' authentication. Only the outer browser budget grows, never the individual HTTP pin.
export function qaLoginPolicy(staging) {
  let queue = Promise.resolve();
  return {
    actionTimeout: staging ? 60000 : 12000,
    responseTimeout: staging ? 60000 : 25000,
    navigationTimeout: staging ? 90000 : 30000,
    run(work) {
      if (!staging) return work();
      const next = queue.then(work);
      queue = next.catch(() => {});
      return next;
    },
  };
}
