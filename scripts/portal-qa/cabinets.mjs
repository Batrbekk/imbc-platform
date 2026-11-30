import assert from 'node:assert/strict';
import { finalizeCabinets } from './cabinet-finalization.mjs';
import { base, browser, roles, signIn, signOut } from './browser.mjs';

import { checkCabinetRoute } from './cabinet-route.mjs';
import {
  expectedRoleMenu,
  assertRoleMenu,
  assertMobileAccountMenu,
  groupRequest,
  selectCabinetGroup,
  checkDashboardLinks,
} from './cabinet-navigation.mjs';

const endpoints = {
  '/account': 'auth/me',
  '/profile': 'v1/profiles/own',
  '/manufacturer/overview':'v1/profiles/own/portal',
  '/manufacturer/preview':'v1/profiles/own/portal/preview',
  '/manufacturer/development':'v1/profiles/own/portal',
  '/manufacturer/requests': 'v1/inquiries',
  '/imbc/overview':'v1/sme/overview',
  '/imbc/due-diligence':'v1/portal-diligence/journal',
  '/imbc/due-diligence/tasks':'v1/portal-diligence/tasks',
  '/reviews':'v1/sme/tasks',
  '/reviews?archive=1':'v1/reviews/queue',
  '/catalog': 'v1/catalog/search',
  '/lps': 'v1/lps/entries',
  '/lps?view=dashboard': 'v1/lps/dashboard',
  '/lps?archive=1&view=dashboard': 'v1/lps/dashboard',
  '/lps/companies': 'v1/lps/companies',
  '/imbc/forecast': 'v1/imbc/forecast',
  '/imbc/requests': 'v1/imbc/imbc-requests',
  '/imbc/requests/operator': 'v1/imbc/operator-requests',
  '/imbc/site-survey-requests': 'v1/site-survey-requests',
  '/admin/overview':'v1/admin/portal/overview','/admin/catalog':'v1/admin/portal/manufacturers','/admin/system':'v1/admin/portal/operators',
  '/admin/accounts': 'v1/admin/accounts',
  '/imbc/forecast/publication': 'v1/imbc/forecast/versions',
  '/references': 'v1/dictionaries/certificate_type/entries',
  '/references?list=region': 'v1/dictionaries/region/entries',
  '/admin/reviews':'v1/admin/sme-tasks',
  '/admin/reviews?archive=1':'v1/reviews/assignment-queue',
  '/admin/nda': 'v1/admin/nda/versions',
  '/imbc/nda': 'v1/imbc/nda/versions',
  '/imbc/forecast/standards': 'v1/imbc/technical-requirements/products',
  '/admin/migration-invitations': 'v1/admin/migration-invitations',
  '/admin/audit': 'v1/audit',
  '/lps/audit': 'v1/lps/audit',
  '/dashboard': 'v1/dashboard',
  '/lps/operator': 'v1/lps/operator/projects',
  '/operator/requests': 'v1/inquiries',
  '/operator/requests/manufacturer': 'v1/inquiries',
  '/catalog/subscriptions': 'v1/catalog/subscriptions/workspace',
  '/news': 'v1/news',
  '/admin/content/news': 'v1/admin/news',
  '/admin/content/help': 'v1/admin/help',
  '/help':'v1/help',
  '/notifications':'v1/notifications',
  '/manufacturer/forecast': 'v1/forecast',
  '/technical-requirements': 'v1/technical-requirements',
  '/imbc/requests/reconciliation': 'v1/imbc/request-reconciliation',
};
const plans = {
  manufacturer: ['/manufacturer/overview','/profile','/manufacturer/preview','/manufacturer/development','/manufacturer/requests'],
  expert: [
    '/imbc/overview',
    '/reviews',
    '/reviews?archive=1',
    '/imbc/due-diligence',
    '/imbc/due-diligence/tasks',
    '/catalog',
    '/lps',
    '/lps?view=dashboard',
    '/lps/companies',
    '/imbc/forecast',
    '/imbc/requests',
    '/imbc/requests/operator',
    '/imbc/requests/reconciliation',
    '/imbc/site-survey-requests',
    '/imbc/forecast/publication',
    '/imbc/forecast/standards',
    '/technical-requirements',
  ],
  administrator: [
    '/admin/overview','/admin/catalog','/admin/system',
    '/admin/accounts',
    '/admin/content/news',
    '/admin/content/help',
    '/references',
    '/references?list=region',
    '/admin/audit',
    '/admin/reviews',
    '/admin/reviews?archive=1',
    '/admin/migration-invitations',
    '/admin/nda',
    '/technical-requirements',
    '/lps',
    '/imbc/forecast',
  ],
  director: [
    '/dashboard',
    '/news',
    '/catalog',
    '/lps',
    '/lps?archive=1&view=dashboard',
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
    '/news',
  ],
  observer: ['/dashboard', '/catalog', '/lps', '/news'],
};
const forbidden = {
  manufacturer: ['/lps', '/api/v1/lps/entries'],
  expert: ['/admin/accounts', '/api/v1/admin/accounts'],
  administrator: ['/catalog', '/api/v1/catalog/search'],
  director: ['/admin/accounts', '/api/v1/admin/accounts'],
  operator: ['/reviews', '/api/v1/lps/entries'],
  observer: ['/lps/companies', '/api/v1/lps/entries'],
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
  assert(/^checkpoint\.[A-Za-z0-9]{8}$/.test(process.env.PORTAL_STAGE_CHECKPOINT ?? ''));
  receipt.checkpoint = process.env.PORTAL_STAGE_CHECKPOINT;
}
const cleanType = (e) => (e?.code === 'ERR_ASSERTION' ? 'assertion' : e?.name || 'error');
async function checkPage(s, path, nav) {
  const { page, role } = s;
  const api =
    '/api/' +
    (path === '/technical-requirements' && role !== 'manufacturer'
      ? 'v1/staff/technical-requirements'
      : ['operator', 'observer', 'director'].includes(role) && path === '/dashboard'
        ? 'v1/dashboard/overview'
        : path === '/admin/audit' && role === 'director'
          ? 'v1/audit/director/events'
          : path === '/lps' && ['observer', 'director'].includes(role)
          ? 'v1/lps/' + role + '/projects'
          : role === 'expert' && ['/imbc/requests', '/imbc/requests/operator'].includes(path)
          ? 'v1/inquiries'
          : endpoints[path]);
  return checkCabinetRoute({
    page,
    base,
    path,
    api,
    nav,
    directorSummary: role === 'director' && path === '/dashboard',
    staging: process.env.PORTAL_QA_SCOPE === 'isolated-staging',
  });
}

try {
  const group = groupRequest(process.env);
  if (group)
    receipt.cabinetGroup = {
      id: group.id,
      invocation: group.invocation,
      checkpoint: process.env.PORTAL_STAGE_CHECKPOINT,
    };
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
          return { status: response.status, role: me.user?.role, published: me.manufacturerExtendedAccess };
        });
        assert.equal(state.status, 200);
        assert.equal(state.role, role);
        published = state.published;
      }
      const nav = expectedRoleMenu(role, published);
      const paths = selectCabinetGroup([...new Set([...plans[role], ...nav, '/help', '/notifications', '/account'])], group);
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
      if (role === 'administrator' && (!group || paths.includes('/admin/audit'))) {
        step = 'legacy-audit-redirect';
        const response = await s.page.goto(base + '/admin/audit/snapshots', { waitUntil: 'commit' });
        assert.equal(response?.status(), 200);
        await s.page.waitForURL(base + '/admin/audit');
        await s.page.locator('#main-content h1').first().waitFor();
        await assertRoleMenu(s.page, nav, '/admin/audit');
        r.legacyAuditRedirect = true;
      }
      if (['observer', 'director'].includes(role) && (!group || group.kind === 'dashboard')) {
        step = 'dashboard-drilldowns';
        r.dashboard = await checkDashboardLinks(s, group, base, nav);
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
  if (!(await finalizeCabinets(receipt, () => browser.close(), process.env.PORTAL_RECEIPT))) process.exitCode = 1;
}
