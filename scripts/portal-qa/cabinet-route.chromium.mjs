// A loopback-only fixture: actual Chrome events and the staging per-request supervisor, without credentials or staging.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  createStageBrowserTransport,
  createStageRequestSupervisor,
  verifyStageBrowserTransport,
} from './qa-target.mjs';
import { checkCabinetRoute } from './cabinet-route.mjs';
import { assertMobileAccountMenu } from './cabinet-navigation.mjs';

const { chromium } = await import(process.env.PORTAL_PLAYWRIGHT_MODULE || 'playwright');
const fixtureNav = ['/dashboard', '/catalog', '/lps/operator'];
const account = '<h1>Account</h1><dl><dt>Role</dt><dd>Manufacturer</dd></dl>';
async function fixture(fn, lag = 0) {
  const apiRequests = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/v1/')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      const id = '91111111-1111-4111-8111-111111111111';
      const count = url.searchParams.get('mode') === 'empty' ? 0 : 1;
      return res.end(
        JSON.stringify(
          url.pathname.endsWith('director-summary')
            ? { verification: { total: 9 } }
            : url.pathname.endsWith('overview')
              ? { total: 1 }
              : { total: count, items: count ? [{ id, profileId: id }] : [] },
        ),
      );
    }
    if (url.pathname === '/api/auth/me') {
      apiRequests.push(true);
      res.writeHead(url.searchParams.has('error') ? 503 : 200, { 'content-type': 'application/json' });
      return res.end('{"ok":true}');
    }
    if (url.pathname.startsWith('/assets/')) return res.end('static');
    const mode = url.searchParams.get('mode');
    const nav =
      '<nav id="desktop-role-nav">' +
      (mode === 'missing-menu' ? [] : fixtureNav)
        .map(
          (h) =>
            '<a class="top-nav-tab" ' +
            (h === url.pathname || (mode === 'wrong-current' && h === '/dashboard') ? 'aria-current="page"' : '') +
            ' href="' +
            h +
            '">Menu</a>',
        )
        .join('') +
      '</nav>';
    res.writeHead(200, { 'content-type': 'text/html' });
    if (url.pathname !== '/account') {
      const route = url.pathname,
        endpoint = {
          '/reviews': '/api/v1/reviews/queue',
          '/dashboard': '/api/v1/dashboard/overview',
          '/catalog': '/api/v1/catalog/search',
          '/lps/operator': '/api/v1/lps/operator/projects',
        }[route];
      if (!endpoint) return res.end();
      const id = '91111111-1111-4111-8111-111111111111';
      const empty = (scope) =>
        '<div class="empty-state"><button data-fa="reset-filters" data-fv="' + scope + '">Reset</button></div>';
      const rowLink = '<a data-fa="company-open" href="/companies/' + id + '">Company</a>';
      const rowLps = '<article data-open-lps="' + id + '">Project</article>';
      let fragment =
        route === '/dashboard'
          ? '<section data-screen="OP-01"><strong id="kpi-manufacturers">' +
            (mode === 'wrong-count' ? 2 : 1) +
            '</strong></section>'
          : route === '/catalog'
            ? '<section data-screen="OP-02"><button id="catalogue-page-size">20</button>' +
              (mode === 'empty' || mode === 'wrong-empty' ? empty('catalogue') : rowLink) +
              '</section>'
            : '<section id="view-op04"><div id="op04-kpi-strip">KPI</div><div id="op04-data-container">' +
              (mode === 'empty' || mode === 'wrong-empty' ? empty('op04') : rowLps) +
              '</div></section>';
      if (route === '/reviews') fragment = '<p role="status" data-cabinet-result="reviews">1</p>';
      if (mode?.startsWith('director'))
        fragment +=
          '<strong data-cabinet-result="director-verification-total">' +
          (mode === 'director-wrong' ? '8' : '9') +
          '</strong>';
      if (mode === 'stuck') fragment = '<p role="status">Loading</p>';
      if (mode === 'dto-rejected')
        fragment += '<div role="alert" class="error-retry"><div class="empty-state">Rejected DTO</div></div>';
      if (mode === 'old-error') fragment += '<div role="alert" data-slot="alert" class="text-destructive">Error</div>';
      return res.end(
        nav +
          '<link rel="icon" href="data:,"><main id="main-content"><h1>Screen title</h1><div id="result"></div></main><script>fetch(' +
          JSON.stringify(endpoint + '?mode=' + mode) +
          ').then(r=>r.json()).then(()=>document.querySelector("#result").innerHTML=' +
          JSON.stringify(fragment) +
          ');' +
          (mode?.startsWith('director') && mode !== 'director-missing'
            ? 'fetch("/api/v1/dashboard/director-summary");'
            : '') +
          '</script>',
      );
    }
    const program =
      mode === 'missing'
        ? ''
        : `(async()=>{
      if (${mode === 'queued'}) for(let i=0;i<11;i++) await fetch('/assets/a-'+i+'.js');
      await fetch('/api/auth/me${mode === 'error' ? '?error=1' : ''}');
      if (${mode !== 'stuck'}) setTimeout(()=>document.querySelector('main').innerHTML=${JSON.stringify(account)},75);
    })();`;
    res.end(
      nav +
        '<link rel="icon" href="data:,"><main id="main-content"><h1>Account</h1><p>Loading…</p></main><script>' +
        program +
        '</script>',
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const authority = createStageRequestSupervisor({
    instance: 'a'.repeat(64),
    signal: new AbortController().signal,
    ensureCurrent: () => sleep(lag),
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
    const context = await chrome.newContext({ proxy: transport.proxy, serviceWorkers: 'block' });
    await verifyStageBrowserTransport(context, transport);
    const page = await context.newPage();
    await fn(
      (mode, timeoutMs, route = '/account') =>
        checkCabinetRoute({
          page,
          base: origin,
          path: route + '?mode=' + mode,
          api: {
            '/account': '/api/auth/me',
            '/reviews': '/api/v1/reviews/queue',
            '/dashboard': '/api/v1/dashboard/overview',
            '/catalog': '/api/v1/catalog/search',
            '/lps/operator': '/api/v1/lps/operator/projects',
          }[route],
          nav: fixtureNav,
          staging: true,
          directorSummary: mode.startsWith('director'),
          timeoutMs,
        }),
      apiRequests,
      page,
    );
  } finally {
    await chrome?.close();
    await transport.close();
    await new Promise((r) => server.close(r));
  }
}
test('staging accepts the rendered account after more than 8.5 seconds of individually pinned bootstrap requests', async () => {
  await fixture(async (visit, requests) => {
    const row = await visit('queued');
    assert.equal(row.dataStatus, 200);
    assert.equal(row.passed, true);
    assert.equal(requests.length, 1);
  }, 720);
});
test('distinguish missing API, upstream 503 and a screen stuck after its 200; a later visit needs its own response', async () => {
  await fixture(async (visit) => {
    const bad = await visit('error', 2500);
    assert.equal(bad.dataStatus, 503);
    assert.equal(bad.passed, false);
    assert.equal(bad.failurePhase, 'api-status');
    const missing = await visit('missing', 650);
    assert.equal(missing.passed, false);
    assert.equal(missing.dataStatus, null);
    assert.equal(missing.failurePhase, 'api-response');
    const stuck = await visit('stuck', 750);
    assert.equal(stuck.dataStatus, 200);
    assert.equal(stuck.passed, false);
    assert.equal(stuck.failurePhase, 'render');
    const good = await visit('good', 2500);
    assert.equal(good.dataStatus, 200);
    assert.equal(good.passed, true);
  });
});

test('an operator screen must render results matching its 200 DTO; errors and title-only states fail closed', async () => {
  await fixture(async (visit) => {
    for (const route of ['/dashboard', '/catalog', '/lps/operator']) {
      const good = await visit('good', 1800, route);
      assert.equal(good.passed, true, route);
      if (route !== '/dashboard') assert.equal((await visit('empty', 1800, route)).passed, true, route);
      for (const mode of [
        'dto-rejected',
        'old-error',
        'stuck',
        route === '/dashboard' ? 'wrong-count' : 'wrong-empty',
      ]) {
        const check = await visit(mode, 650, route);
        assert.equal(check.dataStatus, 200);
        assert.equal(check.passed, false, route + ' ' + mode);
        assert.equal(check.failurePhase, 'render');
      }
    }
  });
});

test('an empty role menu or wrong aria-current on the account page is not a passing cabinet', async () => {
  await fixture(async (visit) => {
    for (const mode of ['missing-menu', 'wrong-current']) {
      const result = await visit(mode, 1200);
      assert.equal(result.dataStatus, 200);
      assert.equal(result.passed, false);
      assert.equal(result.failurePhase, 'navigation-menu');
    }
  });
});

test('a responsive navigation check opens the mobile sheet, inspects its links and restores desktop', async () => {
  await fixture(async (_visit, _requests, page) => {
    const anchors = fixtureNav.map((h) => '<a href="' + h + '">Menu</a>').join('');
    await page.setContent(
      '<style>@media(max-width:700px){#desktop-role-nav{display:none}}@media(min-width:701px){#mobile-nav-trigger{display:none}}</style><nav id="desktop-role-nav">' +
        anchors +
        '</nav><button id="mobile-nav-trigger" onclick="this.nextElementSibling.showModal()">Menu</button><dialog id="mobile-nav-sheet"><nav id="mobile-role-nav">' +
        anchors +
        '</nav><button id="mobile-nav-close" onclick="this.parentElement.close()">Close</button></dialog>',
    );
    const viewport = page.viewportSize();
    await assertMobileAccountMenu(page, fixtureNav);
    assert.deepEqual(page.viewportSize(), viewport);
    await page
      .locator('#mobile-role-nav a')
      .last()
      .evaluate((e) => e.remove());
    await assert.rejects(assertMobileAccountMenu(page, fixtureNav), { name: 'AssertionError' });
    assert.deepEqual(page.viewportSize(), viewport);
  });
});

// GEN-08, NFR-11: a successful GET never certifies a legacy route stuck behind its loading heading.
test('a staff queue with HTTP 200 still requires the visible query result or its genuine empty state', async () => {
  await fixture(async (visit) => {
    const row = await visit('stuck', 850, '/reviews');
    assert.equal(row.dataStatus, 200);
    assert.equal(row.passed, false);
    assert.equal(row.failurePhase, 'render');
    assert.equal((await visit('good', 1800, '/reviews')).passed, true);
  });
});

test('director needs the real management response and its matching value independently of published catalogue totals', async () => {
  await fixture(async (visit) => {
    const good = await visit('director-ok', 3000, '/dashboard');
    assert.equal(good.passed, true);
    const wrong = await visit('director-wrong', 900, '/dashboard');
    assert.equal(wrong.passed, false);
    const missing = await visit('director-missing', 900, '/dashboard');
    assert.equal(missing.passed, false);
  });
});
