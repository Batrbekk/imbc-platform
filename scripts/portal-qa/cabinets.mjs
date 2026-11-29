import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { base, browser, roles, signIn, signOut } from './browser.mjs';

const endpoints = {
  '/account': 'auth/me',
  '/profile': 'v1/profiles/own',
  '/manufacturer/requests': 'v1/manufacturer/operator-requests',
  '/reviews': 'v1/reviews/queue',
  '/catalog': 'v1/catalog/search',
  '/lps': 'v1/lps/entries',
  '/lps?view=dashboard': 'v1/lps/dashboard',
  '/lps/companies': 'v1/lps/companies',
  '/imbc/forecast': 'v1/imbc/forecast',
  '/imbc/requests': 'v1/imbc/imbc-requests',
  '/imbc/requests/operator': 'v1/imbc/operator-requests',
  '/imbc/site-survey-requests': 'v1/site-survey-requests',
  '/admin/accounts': 'v1/admin/accounts',
  '/admin/forecast': 'v1/admin/forecast/versions',
  '/references': 'v1/dictionaries/certificate_type/entries',
  '/references?list=region': 'v1/dictionaries/region/entries',
  '/admin/reviews': 'v1/reviews/assignment-queue',
  '/admin/nda': 'v1/admin/nda/versions',
  '/imbc/nda': 'v1/imbc/nda/versions',
  '/admin/technical-requirements': 'v1/admin/technical-requirements/products',
  '/admin/migration-invitations': 'v1/admin/migration-invitations',
  '/admin/audit': 'v1/audit',
  '/admin/audit/snapshots': 'v1/audit/snapshots',
  '/lps/audit': 'v1/lps/audit',
  '/dashboard': 'v1/dashboard',
  '/lps/operator': 'v1/lps/operator/projects',
  '/operator/requests': 'v1/operator/imbc-requests',
  '/operator/requests/manufacturer': 'v1/operator/manufacturer-requests',
  '/catalog/subscriptions': 'v1/catalog/subscriptions',
  '/manufacturer/forecast': 'v1/forecast',
  '/technical-requirements': 'v1/technical-requirements',
  '/imbc/requests/reconciliation': 'v1/imbc/request-reconciliation',
};
const plans = {
  manufacturer: ['/profile', '/manufacturer/requests'],
  expert: [
    '/reviews',
    '/catalog',
    '/lps',
    '/lps?view=dashboard',
    '/lps/companies',
    '/imbc/forecast',
    '/imbc/requests',
    '/imbc/requests/operator',
    '/imbc/requests/reconciliation',
    '/imbc/site-survey-requests',
    '/technical-requirements',
  ],
  administrator: [
    '/admin/accounts',
    '/admin/forecast',
    '/references',
    '/references?list=region',
    '/admin/audit',
    '/admin/reviews',
    '/admin/migration-invitations',
    '/admin/nda',
    '/admin/technical-requirements',
    '/technical-requirements',
    '/lps',
    '/imbc/forecast',
  ],
  director: [
    '/dashboard',
    '/catalog',
    '/lps',
    '/lps?view=dashboard',
    '/lps/companies',
    '/references',
    '/admin/audit',
    '/lps/audit',
    '/imbc/forecast',
    '/imbc/nda',
    '/imbc/requests',
    '/imbc/requests/operator',
    '/imbc/requests/reconciliation',
    '/technical-requirements',
  ],
  operator: [
    '/dashboard',
    '/catalog',
    '/lps/operator',
    '/operator/requests',
    '/operator/requests/manufacturer',
    '/catalog/subscriptions',
  ],
  observer: ['/dashboard', '/catalog'],
};
const forbidden = {
  manufacturer: ['/lps', '/api/v1/lps/entries'],
  expert: ['/admin/accounts', '/api/v1/admin/accounts'],
  administrator: ['/catalog', '/api/v1/catalog/search'],
  director: ['/admin/accounts', '/api/v1/admin/accounts'],
  operator: ['/reviews', '/api/v1/lps/entries'],
  observer: ['/lps', '/api/v1/lps/entries'],
};
const locales = {
  manufacturer: 'ru',
  expert: 'kk',
  administrator: 'en',
  director: 'kk',
  operator: 'ru',
  observer: 'en',
};
const receipt = { roles: [], started: new Date().toISOString() };
const cleanType = (e) => (e?.code === 'ERR_ASSERTION' ? 'assertion' : e?.name || 'error');
async function checkPage(s, path, nav) {
  const { page, role } = s,
    pathname = new URL(path, base).pathname;
  const api =
    '/api/' +
    (path === '/technical-requirements' && role !== 'manufacturer'
      ? 'v1/staff/technical-requirements'
      : role === 'operator' && path === '/dashboard'
        ? 'v1/dashboard/overview'
        : endpoints[path]);
  const record = { path, api, assertions: [], dataStatus: null, failedApi: [], pageErrors: 0, passed: false };
  const onResp = (r) => {
    const u = new URL(r.url());
    if (u.origin === base && u.pathname.startsWith('/api/') && r.status() >= 400)
      record.failedApi.push({ path: u.pathname.replace(/[a-f0-9-]{36}/gi, ':id'), status: r.status() });
  };
  const onError = () => {
    record.pageErrors++;
  };
  page.on('response', onResp);
  page.on('pageerror', onError);
  try {
    const [data, document] = await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname === api && r.request().method() === 'GET', {
        timeout: 8500,
      }),
      page.goto(base + path),
    ]);
    record.dataStatus = data.status();
    assert.equal(document.status(), 200);
    assert.equal(data.status(), 200);
    await data.finished();
    record.assertions.push('api');
    await page.waitForLoadState('networkidle', { timeout: 10000 });
    assert.equal(new URL(page.url()).pathname, pathname);
    const main = page.locator('#main-content');
    await main.waitFor();
    assert((await main.innerText()).trim().length > 0);
    assert.equal(await main.locator('[data-slot=alert][class*="text-destructive"]').count(), 0);
    if (nav.includes(pathname)) {
      const current = page.locator('.top-nav-tab[aria-current="page"]');
      assert.equal(await current.count(), 1);
      assert.equal(await current.getAttribute('href'), pathname);
    }
    record.assertions.push('rendered');
    assert.equal(record.pageErrors, 0);
    assert.deepEqual(record.failedApi, []);
    record.passed = true;
  } catch (e) {
    record.failure = cleanType(e);
  } finally {
    page.off('response', onResp);
    page.off('pageerror', onError);
  }
  return record;
}
async function checkDashboardLinks(s) {
  const { page, role } = s;
  const [r] = await Promise.all([
    page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/dashboard'),
    page.goto(base + '/dashboard'),
  ]);
  assert.equal(r.status(), 200);
  const d = await r.json();
  const cases = [
    [{}, d.total],
    [{ surveyed: 'true' }, d.siteSurveyed],
    [{ unifiedRegister: 'true' }, d.unifiedRegister],
    ...Object.entries(d.updateStatus).map(([v, n]) => [{ updateStatus: v }, n]),
    ...Object.entries(d.tier ?? {}).map(([v, n]) => [{ tier: v }, n]),
    ...d.byRegion.map((v) => [{ region: v.region }, v.count]),
    ...d.byCommodityGroup.map((v) => [{ group: v.group }, v.count]),
  ];
  const scope = role === 'director' ? { register: 'published' } : {};
  let verified = 0;
  for (const [f, count] of cases) {
    if (verified) await page.goBack();
    await page.locator("#main-content a[href^='/catalog']").first().waitFor();
    const wanted = new URLSearchParams({ ...f, ...scope });
    wanted.sort();
    const hrefs = await page
      .locator("#main-content a[href^='/catalog']")
      .evaluateAll((ns) => ns.map((n) => n.getAttribute('href')));
    const href = hrefs.find((h) => {
      const u = new URL(h, base);
      u.searchParams.sort();
      return u.pathname === '/catalog' && u.searchParams.toString() === wanted.toString();
    });
    assert(href, 'Dashboard figure must have an exact, scoped drilldown');
    const link = page
      .locator('#main-content a')
      .filter({ visible: true })
      .and(page.locator('a[href=' + JSON.stringify(href) + ']'))
      .first();
    const [search] = await Promise.all([
      page.waitForResponse((r) => {
        const u = new URL(r.url());
        return u.pathname === '/api/v1/catalog/search' && [...wanted].every(([k, v]) => u.searchParams.get(k) === v);
      }),
      link.click(),
    ]);
    assert.equal(search.status(), 200);
    assert.equal((await search.json()).total, count);
    verified++;
  }
  return { verified, published: d.total };
}
try {
  const selected = process.env.PORTAL_ROLES?.split(',') ?? roles;
  assert(selected.length && selected.every((r) => roles.includes(r)));
  for (const role of selected) {
    const r = { role, routes: [], auth: false, permissions: false, signedOut: false, passed: false };
    let s;
    let step = 'login';
    try {
      s = await signIn(role, locales[role]);
      r.auth = true;
      const nav = await s.page
        .locator('.top-nav-tab[href]')
        .evaluateAll((nodes) => nodes.map((n) => n.getAttribute('href')));
      const paths = [...new Set([...plans[role], ...nav, '/account'])];
      step = 'routes';
      for (const path of paths) {
        assert(endpoints[path], 'Menu route has no declared API assertion');
        const check = await checkPage(s, path, nav);
        r.routes.push(check);
        console.log(
          JSON.stringify({
            role,
            path,
            passed: check.passed,
            dataStatus: check.dataStatus,
            failure: check.failure,
            failedApi: check.failedApi,
          }),
        );
      }
      if (['observer', 'director'].includes(role)) {
        step = 'dashboard-drilldowns';
        r.dashboard = await checkDashboardLinks(s);
      }
      step = 'boundaries';
      const [path, api] = forbidden[role];
      const denied = await s.page.evaluate(async (x) => (await fetch(x, { cache: 'no-store' })).status, api);
      assert.equal(denied, 403);
      await s.page.goto(base + path);
      await s.page.waitForURL((u) => u.origin === base && u.pathname === s.home);
      r.permissions = true;
      step = 'logout';
      await signOut(s);
      s = null;
      r.signedOut = true;
      r.passed = r.routes.every((x) => x.passed);
    } catch (e) {
      r.failure = { step, type: cleanType(e) };
    } finally {
      if (s) await s.context.close();
    }
    receipt.roles.push(r);
    console.log(JSON.stringify({ role, passed: r.passed, failure: r.failure }));
  }
} finally {
  await browser.close();
  receipt.finished = new Date().toISOString();
  if (process.env.PORTAL_RECEIPT)
    writeFileSync(process.env.PORTAL_RECEIPT, JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600 });
}
if (receipt.roles.some((r) => !r.passed)) process.exitCode = 1;
