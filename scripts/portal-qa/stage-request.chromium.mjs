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
