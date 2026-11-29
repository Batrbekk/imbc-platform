import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { base, browser, roles, signIn, signOut } from './browser.mjs';

import { checkCabinetRoute } from './cabinet-route.mjs';
import { expectedRoleMenu, assertRoleMenu, assertMobileAccountMenu } from './cabinet-navigation.mjs';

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
if (process.env.PORTAL_QA_SCOPE === 'isolated-staging') {
  assert(/^[0-9a-f]{40}$/.test(process.env.PORTAL_STAGE_REVISION ?? ''));
  receipt.revision = process.env.PORTAL_STAGE_REVISION;
}
const cleanType = (e) => (e?.code === 'ERR_ASSERTION' ? 'assertion' : e?.name || 'error');
async function checkPage(s, path, nav) {
  const { page, role } = s;
  const api =
    '/api/' +
    (path === '/technical-requirements' && role !== 'manufacturer'
      ? 'v1/staff/technical-requirements'
      : role === 'operator' && path === '/dashboard'
        ? 'v1/dashboard/overview'
        : endpoints[path]);
  return checkCabinetRoute({ page, base, path, api, nav, staging: process.env.PORTAL_QA_SCOPE === 'isolated-staging' });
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
      step = 'menu-contract';
      let published;
      if (role === 'manufacturer') {
        // The API, independent of the menu, decides whether publication-gated links must exist.
        const state = await s.page.evaluate(async () => {
          const response = await fetch('/api/auth/me', { cache: 'no-store', redirect: 'error' });
          const me = await response.json();
          return { status: response.status, role: me.user?.role, published: me.manufacturerProfilePublished };
        });
        assert.equal(state.status, 200);
        assert.equal(state.role, role);
        published = state.published;
      }
      const nav = expectedRoleMenu(role, published);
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
            failurePhase: check.failurePhase,
            documentStatus: check.documentStatus,
            dataRequested: check.dataRequested,
            elapsedMs: check.elapsedMs,
            failedApi: check.failedApi,
          }),
        );
        // A timed-out navigation may still commit inside Chromium. Retire the whole context before another route.
        if (!check.passed && (check.failurePhase === 'navigation' || check.failure === 'TimeoutError'))
          throw new Error('Unfinished cabinet route');
      }
      if (r.routes.find((item) => item.path === '/account')?.passed) {
        step = 'mobile-navigation';
        await assertMobileAccountMenu(s.page, nav);
        r.mobileNavigation = true;
      }
      if (role === 'administrator') {
        step = 'legacy-audit-redirect';
        const response = await s.page.goto(base + '/admin/audit/snapshots', { waitUntil: 'commit' });
        assert.equal(response?.status(), 200);
        await s.page.waitForURL(base + '/admin/audit');
        await s.page.locator('#main-content h1').first().waitFor();
        await assertRoleMenu(s.page, nav, '/admin/audit');
        r.legacyAuditRedirect = true;
      }
      if (['observer', 'director'].includes(role)) {
        step = 'dashboard-drilldowns';
        r.dashboard = await checkDashboardLinks(s);
      }
      step = 'boundaries';
      const [path, api] = forbidden[role];
      r.deniedApi = [];
      for (const endpoint of role === 'operator' ? [api, '/api/v1/reviews/queue'] : [api]) {
        const denied = await s.page.evaluate(
          async (x) => (await fetch(x, { cache: 'no-store', redirect: 'error' })).status,
          endpoint,
        );
        r.deniedApi.push({ path: endpoint, status: denied });
        assert.equal(denied, 403);
      }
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
