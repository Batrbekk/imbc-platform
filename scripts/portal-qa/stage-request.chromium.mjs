// NFR-11: standalone Chromium integration. Use PORTAL_PLAYWRIGHT_MODULE and PORTAL_CHROME; no real account or stage.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import {
  createStageBrowserTransport,
  verifyStageBrowserTransport,
  createStageRequestSupervisor,
  stageApiRequest,
} from './qa-target.mjs';
const { chromium, request } = await import(process.env.PORTAL_PLAYWRIGHT_MODULE ?? 'playwright');
test('cookies and form bodies pass through separate leases on 303 and 307; direct context API and redirect failures are bounded', async () => {
  let pinned = false,
    foreignHits = 0,
    origin;
  const hits = [];
  const foreign = createServer((_, res) => {
    foreignHits++;
    res.end();
  });
  foreign.listen(0, '127.0.0.1');
  await once(foreign, 'listening');
  const upstream = createServer(async (req, res) => {
    let body = '';
    for await (const s of req) body += s.toString();
    hits.push({
      path: req.url,
      method: req.method,
      cookie: req.headers.cookie ?? '',
      body,
      pinned,
      auth: req.headers['proxy-authorization'],
    });
    if (req.url === '/login') {
      res.setHeader('set-cookie', ['s1=fixture; Path=/; HttpOnly', 's2=fixture; Path=/']);
      res.setHeader('content-type', 'text/html');
      res.end(
        '<form method="post" action="/submit"><input name="proof" value="synthetic"><button>Continue</button></form>',
      );
    } else if (req.url === '/submit') {
      res.writeHead(303, { location: '/landed', 'set-cookie': 'approved=yes; HttpOnly; Path=/' });
      res.end();
    } else if (req.url === '/landed') {
      res.setHeader('content-type', 'text/html');
      res.end('<form method="post" action="/preserve"><input name="x" value="fake"><button>Next</button></form>');
    } else if (req.url === '/preserve') {
      res.writeHead(307, { location: '/final' });
      res.end();
    } else if (req.url === '/api/probe') {
      res.setHeader('set-cookie', ['approved=; Max-Age=0; Path=/', 'direct=updated; HttpOnly; Path=/']);
      res.end('ok');
    } else if (req.url === '/foreign') {
      res.writeHead(307, { location: 'http://127.0.0.1:' + foreign.address().port + '/closed' });
      res.end();
    } else res.end('ok');
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  origin = 'http://127.0.0.1:' + upstream.address().port;
  const nonces = new Set(),
    authority = createStageRequestSupervisor({
      instance: 'd'.repeat(64),
      signal: new AbortController().signal,
      ensureCurrent: async () => {},
      exchange: async (x) => {
        if (x.op === 'pin') {
          assert(!pinned && !nonces.has(x.nonce));
          nonces.add(x.nonce);
          pinned = true;
          return { pinned: x.nonce };
        }
        assert(pinned);
        pinned = false;
        return { released: true };
      },
      fail: () => {},
    });
  const transport = await createStageBrowserTransport(origin, authority);
  let browser, context;
  try {
    browser = await chromium.launch({
      executablePath: process.env.PORTAL_CHROME,
      headless: true,
      args: ['--disable-background-networking'],
    });
    context = await browser.newContext({ proxy: transport.proxy, serviceWorkers: 'block' });
    await verifyStageBrowserTransport(context, transport);
    const page = await context.newPage();
    await page.route('**/favicon.ico', (r) => r.abort());
    await page.goto(origin + '/login');
    await Promise.all([page.waitForURL(origin + '/landed'), page.getByText('Continue').click()]);
    await Promise.all([page.waitForURL(origin + '/final'), page.getByText('Next').click()]);
    const direct = await stageApiRequest(request, authority, page, origin, origin + '/api/probe', { method: 'DELETE' });
    assert.equal(direct.status(), 200);
    const cookies = await context.cookies(origin);
    assert(cookies.some((c) => c.name === 'direct' && c.value === 'updated' && c.httpOnly));
    assert(!cookies.some((c) => c.name === 'approved'));
    const refused = await page.evaluate(async () => (await fetch('/foreign', { redirect: 'manual' })).status);
    assert.equal(refused, 502);
    const rows = hits.filter((v) => v.path !== '/favicon.ico');
    assert(rows.every((v) => v.pinned && v.auth === undefined));
    assert.deepEqual(
      rows.map((r) => [r.path, r.method, r.body]),
      [
        ['/login', 'GET', ''],
        ['/submit', 'POST', 'proof=synthetic'],
        ['/landed', 'GET', ''],
        ['/preserve', 'POST', 'x=fake'],
        ['/final', 'POST', 'x=fake'],
        ['/api/probe', 'DELETE', ''],
        ['/foreign', 'GET', ''],
      ],
    );
    assert.match(rows[1].cookie, /s1=fixture/);
    assert.match(rows[1].cookie, /s2=fixture/);
    assert.match(rows[2].cookie, /approved=yes/);
    assert.match(rows[5].cookie, /approved=yes/);
    assert.equal(foreignHits, 0);
    assert.equal(nonces.size, hits.length);
  } finally {
    await context?.close();
    await browser?.close();
    await transport.close();
    for (const srv of [upstream, foreign]) {
      srv.closeAllConnections();
      await new Promise((r) => srv.close(r));
    }
  }
});

test('NFR-11: a real standalone APIRequestContext cannot retry a POST whose response disconnected', async () => {
  const hits = [],
    messages = [];
  const server = createServer(async (req, res) => {
    for await (const _ of req) {
    }
    hits.push(req.method);
    if (req.method === 'POST') {
      res.destroy();
    } else res.end('{}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const authority = createStageRequestSupervisor({
    instance: 'e'.repeat(64),
    signal: new AbortController().signal,
    ensureCurrent: async () => {},
    exchange: async (x) => {
      messages.push(x.op);
      return x.op === 'pin' ? { pinned: x.nonce } : { released: true };
    },
    fail: () => {},
  });
  const page = { context: () => ({ cookies: async () => [] }) };
  try {
    await assert.rejects(
      stageApiRequest(request, authority, page, origin, origin + '/api/write', {
        method: 'POST',
        data: { proof: 'fixture' },
      }),
      /outcome unknown/i,
    );
    await assert.rejects(stageApiRequest(request, authority, page, origin, origin + '/api/read'), /outcome unknown/i);
    assert.deepEqual(hits, ['POST']);
    assert.deepEqual(messages, ['pin']);
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});

test('NFR-11: cancelling a passive catalog search in Chromium drains its response under pin and permits the next query', async () => {
  const started = Promise.withResolvers(),
    release = Promise.withResolvers(),
    events = [],
    seen = [];
  let active = false;
  const srv = createServer(async (req, res) => {
    if (req.url === '/page') {
      res.setHeader('content-type', 'text/html');
      res.end('<link rel="icon" href="data:,">');
      return;
    }
    if (req.url?.startsWith('/api/v1/catalog/search?')) {
      seen.push(req.url);
      assert(active);
      if (req.url.endsWith('first')) {
        started.resolve();
        await release.promise;
      }
      res.end('read');
    } else res.end();
  });
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  const origin = 'http://127.0.0.1:' + srv.address().port;
  const authority = createStageRequestSupervisor({
    instance: 'c'.repeat(64),
    signal: new AbortController().signal,
    ensureCurrent: async () => {},
    exchange: async (x) => {
      events.push(x.op);
      if (x.op === 'pin') {
        active = true;
        return { pinned: x.nonce };
      }
      active = false;
      return { released: true };
    },
    fail: () => {},
  });
  const transport = await createStageBrowserTransport(origin, authority);
  let browser, context;
  try {
    browser = await chromium.launch({
      executablePath: process.env.PORTAL_CHROME,
      headless: true,
      args: ['--disable-background-networking'],
    });
    context = await browser.newContext({ proxy: transport.proxy, serviceWorkers: 'block' });
    await verifyStageBrowserTransport(context, transport);
    const page = await context.newPage();
    await page.route('**/favicon.ico', (r) => r.abort());
    await page.goto(origin + '/page');
    await page.evaluate(() => {
      window.cancelSearch = new AbortController();
      window.firstSearch = fetch('/api/v1/catalog/search?q=first', { signal: window.cancelSearch.signal }).then(
        () => false,
        () => true,
      );
    });
    await started.promise;
    assert(
      await page.evaluate(() => {
        window.cancelSearch.abort();
        return window.firstSearch;
      }),
    );
    const second = page.evaluate(async () => {
      const r = await fetch('/api/v1/catalog/search?q=second');
      return r.status;
    });
    await new Promise((r) => setTimeout(r, 70));
    release.resolve();
    assert.equal(await second, 200);
    assert.deepEqual(seen, ['/api/v1/catalog/search?q=first', '/api/v1/catalog/search?q=second']);
    assert.equal(events.filter((v) => v === 'pin').length, events.filter((v) => v === 'done').length);
  } finally {
    release.resolve();
    await context?.close();
    await browser?.close();
    await transport.close();
    srv.closeAllConnections();
    await new Promise((r) => srv.close(r));
  }
});

test('NFR-11: four concurrent synthetic role logins finish serially in Chromium under delayed per-hop attestation', async () => {
  const { qaLoginPolicy } = await import('./qa-target.mjs');
  const policy = qaLoginPolicy(true),
    webPaths = [],
    order = [];
  const server = createServer((req, res) => {
    if (req.url !== '/favicon.ico') webPaths.push(req.url);
    res.setHeader('content-type', 'text/html');
    res.end('<link rel="icon" href="data:,">');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const authority = createStageRequestSupervisor({
    instance: 'a'.repeat(64),
    signal: new AbortController().signal,
    ensureCurrent: () => new Promise((r) => setTimeout(r, 50)),
    exchange: async (x) => (x.op === 'pin' ? { pinned: x.nonce } : { released: true }),
    fail: () => {},
  });
  const transport = await createStageBrowserTransport(origin, authority);
  let chrome;
  try {
    chrome = await chromium.launch({
      executablePath: process.env.PORTAL_CHROME,
      headless: true,
      args: ['--disable-background-networking'],
    });
    const roles = ['manufacturer', 'expert', 'director', 'operator'];
    await Promise.all(
      roles.map((role) =>
        policy.run(async () => {
          order.push(role + ':open');
          const context = await chrome.newContext({ proxy: transport.proxy, serviceWorkers: 'block' });
          try {
            context.setDefaultTimeout(policy.actionTimeout);
            context.setDefaultNavigationTimeout(policy.navigationTimeout);
            await verifyStageBrowserTransport(context, transport);
            const page = await context.newPage();
            await page.route('**/favicon.ico', (r) => r.abort());
            await page.goto(origin + '/login/' + role);
            const statuses = await page.evaluate(async (role) => {
              const codes = [];
              for (let i = 0; i < 15; i++)
                codes.push((await fetch('/api/auth/step/' + role + '/' + i, { cache: 'no-store' })).status);
              return codes;
            }, role);
            assert(statuses.every((s) => s === 200));
            order.push(role + ':done');
          } finally {
            await context.close();
          }
        }),
      ),
    );
    assert.deepEqual(
      order,
      roles.flatMap((role) => [role + ':open', role + ':done']),
    );
    assert.equal(webPaths.length, 64);
  } finally {
    await chrome?.close();
    await transport.close();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});

test('NFR-11: after a real logout control returns 401, graceful close drains the already admitted API cookie operation and broker ACK in order', async () => {
  const { closeStageBrowser } = await import('./qa-target.mjs');
  const protocol = [],
    hits = [],
    prep = Promise.withResolvers(),
    release = Promise.withResolvers(),
    cookieApplied = Promise.withResolvers();
  const server = createServer((req, res) => {
    hits.push(req.url);
    if (req.url === '/api/auth/me') {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end('{}');
    } else {
      res.writeHead(200, { 'set-cookie': 'closedProof=yes; Path=/; HttpOnly', 'content-type': 'application/json' });
      res.end('{}');
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const authority = createStageRequestSupervisor({
    instance: 'a'.repeat(64),
    signal: new AbortController().signal,
    ensureCurrent: async () => {},
    fail: () => {},
    exchange: async (data) => {
      protocol.push(data.op);
      return data.op === 'pin' ? { pinned: data.nonce } : data.op === 'done' ? { released: true } : { closed: true };
    },
  });
  const transport = await createStageBrowserTransport(origin, authority);
  let chrome;
  try {
    chrome = await chromium.launch({
      executablePath: process.env.PORTAL_CHROME,
      headless: true,
      args: ['--disable-background-networking'],
    });
    const context = await chrome.newContext({ proxy: transport.proxy, serviceWorkers: 'block' });
    await verifyStageBrowserTransport(context, transport);
    const page = await context.newPage();
    assert.equal((await stageApiRequest(request, authority, page, origin, origin + '/api/auth/me')).status(), 401);
    const held = {
      context: () => ({
        cookies: async (...args) => {
          prep.resolve();
          await release.promise;
          return context.cookies(...args);
        },
        addCookies: async (...args) => {
          await context.addCookies(...args);
          cookieApplied.resolve();
        },
      }),
    };
    const accepted = stageApiRequest(request, authority, held, origin, origin + '/api/last');
    await prep.promise;
    const closing = closeStageBrowser(chrome, transport, authority);
    await assert.rejects(stageApiRequest(request, authority, page, origin, origin + '/api/late'));
    assert.deepEqual(protocol, ['pin', 'done']);
    assert(chrome.isConnected());
    release.resolve();
    assert.equal((await accepted).status(), 200);
    await cookieApplied.promise;
    await closing;
    assert.deepEqual(protocol, ['pin', 'done', 'pin', 'done', 'close']);
    assert.deepEqual(hits, ['/api/auth/me', '/api/last']);
    assert.equal(chrome.isConnected(), false);
  } finally {
    release.resolve();
    try {
      await transport.abort();
    } finally {
      await chrome?.close();
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    }
  }
});
