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

import { publicCabinetPlan } from './public-cases/cabinet-matrix.mjs';

const forbidden = {
  manufacturer: ['/lps', '/api/v1/lps/entries'],
  expert: ['/admin/accounts', '/api/v1/admin/accounts'],
  administrator: ['/imbc/overview', '/api/v1/sme/tasks'],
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
      const plan = publicCabinetPlan(role, published);
      const paths = selectCabinetGroup(plan.map((row) => row.path), group);
      r.plannedPaths = paths;
      step = 'routes';
      for (const path of paths) {
        const row = plan.find((item) => item.path === path);
        assert(row?.api && row.selector, 'Menu route has no declared API and render assertion');
        const check = await checkCabinetRoute({ page:s.page, base, ...row, nav, staging:process.env.PORTAL_QA_SCOPE === 'isolated-staging', directorSummary:role === 'director' && path === '/dashboard' });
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
        if (path === '/account' && check.passed) {
          step = 'mobile-navigation';
          await assertMobileAccountMenu(s.page, nav);
          r.mobileNavigation = true;
          step = 'routes';
        }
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
      const denials = [[api, 403]];
      if (role === 'operator') denials.push(['/api/v1/reviews/queue', 403]);
      if (role === 'administrator') denials.push(['/api/v1/profiles/own', 404]); // IMBC has no manufacturer's own profile.
      for (const [endpoint, expectedStatus] of denials) {
        const denied = await s.page.evaluate(
          async (x) => (await fetch(x, { cache: 'no-store', redirect: 'error' })).status,
          endpoint,
        );
        r.deniedApi.push({ path: endpoint, status: denied });
        assert.equal(denied, expectedStatus);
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
