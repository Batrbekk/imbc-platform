// NFR-11 / GEN-08. Loopback only. Real DOM clicks, documents and network totals; no staging credentials.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { checkDashboardLinks, expectedRoleMenu } from './cabinet-navigation.mjs';
const { chromium } = await import(process.env.PORTAL_PLAYWRIGHT_MODULE || 'playwright');
const d = {
  total: 12,
  siteSurveyed: 3,
  unifiedRegister: 1,
  updateStatus: { active: 3, outdated: 0, unresponsive: 1 },
  tier: { tier_1: 1, tier_2: 2 },
  byRegion: [{ region: 'R1', count: 3 }],
  byCommodityGroup: [{ group: 'B', count: 1 }],
};
const numbers = {
  '': 12,
  'surveyed=true': 3,
  'unifiedRegister=true': 1,
  'updateStatus=active': 3,
  'updateStatus=outdated': 0,
  'updateStatus=unresponsive': 1,
  'tier=tier_1': 1,
  'tier=tier_2': 2,
  'region=R1': 3,
  'group=B': 1,
};
async function fixture(role, run) {
  const nav = expectedRoleMenu(role),
    scope = role === 'director' ? 'register=published' : '';
  const totals = new Map(
    Object.entries(numbers).map(([k, v]) => {
      const u = new URLSearchParams([k, scope].filter(Boolean).join('&'));
      u.sort();
      return [u.toString(), v];
    }),
  );
  const counted = [],
    state = { drift: false, badTotal: false, badFigure: false };
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    res.setHeader('Cache-Control', 'no-store');
    const json = (v) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(v));
    };
    if (req.method !== 'GET') {
      res.writeHead(405).end();
      return;
    }
    if (url.pathname === '/api/v1/dashboard')
      return json(state.drift && String(req.headers.referer).includes('/catalog') ? { ...d, total: 13 } : d);
    if (url.pathname === '/api/v1/catalog/search') {
      url.searchParams.sort();
      const k = url.searchParams.toString();
      counted.push(k);
      return json({ total: state.badTotal ? -1 : totals.get(k) });
    }
    if (url.pathname === '/catalog')
      return res.end('<script>fetch("/api/v1/catalog/search"+location.search).then(r=>r.json())</script>');
    if (url.pathname !== '/dashboard') {
      res.writeHead(404).end();
      return;
    }
    res.setHeader('content-type', 'text/html');
    res.end(
      '<nav id="desktop-role-nav">' +
        nav
          .map((p) => '<a href="' + p + '" ' + (p === '/dashboard' ? 'aria-current="page"' : '') + '>' + p + '</a>')
          .join(' ') +
        '</nav><main id="main-content">' +
        [...totals.keys()]
          .map(
            (k) =>
              '<a href="/catalog' +
              (k ? '?' + k.replaceAll('&', '&amp;') : '') +
              '">Catalog <span class="tabular-nums">' +
              (state.badFigure ? -1 : totals.get(k)) +
              '</span></a>',
          )
          .join(' ') +
        '</main><script>fetch("/api/v1/dashboard").then(r=>r.json())</script>',
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PORTAL_CHROME || undefined,
    args: ['--disable-background-networking'],
  });
  const segment = async (index, digest) => {
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    try {
      await ctx.route('**/*', (route) =>
        new URL(route.request().url()).origin === base ? route.continue() : route.abort(),
      );
      const page = await ctx.newPage();
      page.setDefaultTimeout(6000);
      return await checkDashboardLinks({ page, role }, { index, digest }, base, nav);
    } finally {
      await ctx.close();
    }
  };
  try {
    await run(segment, totals, counted, state);
  } finally {
    await browser.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}
for (const role of ['director', 'observer'])
  test(role + ': distinct fresh contexts visit every scoped figure against the real HTTP result', async () => {
    await fixture(role, async (segment, totals, counted, state) => {
      const first = await segment(0);
      const keys = [...first.checked];
      for (let i = 1; i < Math.ceil(totals.size / 2); i++) {
        const next = await segment(i, first.digest);
        assert.deepEqual(next.manifest, first.manifest);
        keys.push(...next.checked);
      }
      assert.equal(new Set(keys).size, totals.size);
      assert.deepEqual(counted.toSorted(), [...totals.keys()].sort());
      state.drift = true;
      await assert.rejects(segment(0), /changed during the group/);
      state.drift = false;
      state.badTotal = true;
      await assert.rejects(segment(1, first.digest), { name: 'AssertionError' });
      state.badTotal = false;
      state.badFigure = true;
      await assert.rejects(segment(0), /Rendered figure/);
    });
  });
