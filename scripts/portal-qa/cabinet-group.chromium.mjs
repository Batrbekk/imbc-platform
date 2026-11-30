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
  tier: { tier_1: 5, tier_2: 6, tier_3: 1 },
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
  'tier=tier_1': 5,
  'tier=tier_2': 6,
  'region=R1': 3,
  'group=B': 1,
};
async function fixture(role, run) {
  const source = {
    ...d,
    ...(role === 'director' ? { tier3Manufacturers: 2 } : {}),
    agar: {
      year: 2026,
      total: 2,
      counts: { under_assessment: 0, recommendations_issued: 2, in_implementation: 0, ceased: 0 },
    },
  };
  const scopedNumbers = {
    ...numbers,
    ...(role === 'director' ? { 'productTier3=true&tier=tier_3': 2 } : {}),
    'agarYear=2026': 2,
    'agarStatus=recommendations_issued&agarYear=2026': 2,
  };
  const nav = expectedRoleMenu(role),
    scope = role === 'director' ? 'register=published' : '';
  const totals = new Map(
    Object.entries(scopedNumbers).map(([k, v]) => {
      const u = new URLSearchParams([k, scope].filter(Boolean).join('&'));
      u.sort();
      return [u.toString(), v];
    }),
  );
  const counted = [],
    state = { drift: false, badTotal: false, badFigure: false, productOnly: false };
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
    if (url.pathname === '/api/v1/dashboard/overview') {
      assert.equal(req.headers['x-imbc-catalog-context'], role);
      const field = ['region', 'group'].find((key) => url.searchParams.has(key));
      return json(
        field
          ? { ...source, total: numbers[field + '=' + url.searchParams.get(field)] }
          : state.drift && String(req.headers.referer).includes('/catalog')
            ? { ...source, total: 13, tier: { ...source.tier, tier_1: 6 } }
            : source,
      );
    }
    if (url.pathname === '/api/v1/catalog/search') {
      assert.equal(req.headers['x-imbc-catalog-context'], role);
      url.searchParams.delete('pageSize');
      url.searchParams.sort();
      const k = url.searchParams.toString();
      counted.push(k);
      return json({ total: state.badTotal ? -1 : totals.get(k) });
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    const fetcher =
      'function read(url){return fetch(url,{headers:{"x-imbc-catalog-context":' +
      JSON.stringify(role) +
      '}}).then(r=>r.json())}';
    if (url.pathname === '/catalog')
      return res.end(
        '<section data-screen="OP-02"><header class="page-header"><p class="section-subtitle"></p></header></section><script>' +
          fetcher +
          ';read("/api/v1/catalog/search"+location.search+(location.search?"&":"?")+"pageSize=20").then(d=>document.querySelector("p").textContent=d.total+" companies in the selection")</script>',
      );
    if (url.pathname !== '/dashboard') {
      res.writeHead(404).end();
      return;
    }
    res.setHeader('content-type', 'text/html');
    const item = (n) => (state.badFigure ? -1 : n);
    const href = (k) => '/catalog' + (k ? '?' + k : '');
    const scoped = (k) => new URLSearchParams([k, scope].filter(Boolean).join('&')).toString();
    const registry = Object.entries(numbers)
      .filter(([k]) => /^(tier=|unifiedRegister|updateStatus)/.test(k))
      .map(([k, count]) => '<a href="' + href(scoped(k)) + '"><strong>' + item(count) + '</strong></a>')
      .join('');
    res.end(
      '<nav id="desktop-role-nav">' +
        nav
          .map((p) => '<a href="' + p + '" ' + (p === '/dashboard' ? 'aria-current="page"' : '') + '>' + p + '</a>')
          .join(' ') +
        '</nav><main id="main-content"><section id="view-op01"><div id="kpi-manufacturers"><a href="' +
        href(scoped('')) +
        '">' +
        item(d.total) +
        '</a></div><a id="op01-audited-card" href="' +
        href(scoped('surveyed=true')) +
        '">' +
        item(d.siteSurveyed) +
        '</a>' +
        (role === 'director'
          ? '<a id="kpi-tier3-badge" href="' + href(scoped(state.productOnly ? 'productTier3=true' : 'productTier3=true&tier=tier_3')) + '">Tier 3: ' + item(2) + '</a>'
          : '') +
        '<a data-agar-kpi="all" href="' +
        href(scoped('agarYear=2026')) +
        '"><strong>' +
        item(2) +
        '</strong></a>' +
        '<a data-agar-kpi="recommendations_issued" href="' +
        href(scoped('agarStatus=recommendations_issued&agarYear=2026')) +
        '"><strong>' +
        item(2) +
        '</strong></a>' +
        '<details><summary>Registry</summary>' +
        registry +
        '</details><button data-bar-region="R1" onclick="choose(&quot;region&quot;,&quot;R1&quot;)">R1</button><button data-overview-group="B" onclick="choose(&quot;group&quot;,&quot;B&quot;)">B</button></section></main><script>' +
        fetcher +
        ';read("/api/v1/dashboard/overview?lang=en");function choose(k,v){const query=k+"="+v;read("/api/v1/dashboard/overview?"+query+"&lang=en").then(r=>{const a=document.querySelector("#kpi-manufacturers a");a.textContent=' +
        (state.badFigure ? '-1' : 'r.total') +
        ';a.href="/catalog?"+query+' +
        JSON.stringify(scope ? '&' + scope : '') +
        '})}</script>',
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
      if (role === 'director') {
        state.productOnly = true;
        await assert.rejects(segment(0), /destinations differ/);
        state.productOnly = false;
      }
      state.badFigure = true;
      await assert.rejects(segment(0), /Rendered figure/);
    });
  });
