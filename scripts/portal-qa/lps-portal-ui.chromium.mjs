// Offline contract rehearsal for OP-04. Build @imbc/web first. Every browser request is fulfilled
// from compiled local assets or synthetic data; there is no listener, live credential or backend.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkOperatorPanel, matchesLpsGet, searchAndSortProject } from './lps-portal-ui.mjs';

const dir = fileURLToPath(new URL('../../apps/web/dist/', import.meta.url));
const t = JSON.parse(await readFile(new URL('../../apps/web/messages/en.json', import.meta.url), 'utf8'));
const { chromium } = await import(process.env.PORTAL_PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({
  executablePath: process.env.PORTAL_CHROME || undefined,
  args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'],
});
const base = 'http://127.0.0.1:29741',
  q = 'SYNTHETIC ONLY',
  path = '/api/v1/lps/operator/projects',
  locale = 'en';
const id = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const ref = (n, code, name) => ({ id: id(n), code, names: { en: name, ru: null, kk: null } });
const company = { id: id(3), name: q + ' Company' },
  status = ref(4, 'planning', 'Planning'),
  region = ref(5, 'REGION', 'Synthetic region'),
  product = ref(6, 'GROUP', 'Synthetic product');
const project = {
  id: id(2),
  company,
  status,
  scopeDescription: q + ' scope',
  potential: 'high',
  manufacturerProfileId: null,
  regions: [region],
  commodityTypes: [product],
  commodityGroups: [product],
  lastUpdatedOn: '2026-11-01',
  plannedLaunch: 'Q1 2030',
};
const secret = 'SYNTHETIC PRIVATE MARKER';
const overview = {
  totalEntries: 1,
  totalCompanies: 1,
  statuses: [{ reference: status, count: 1 }],
  regions: [{ reference: region, count: 1 }],
  commodityTypes: [{ reference: product, count: 1 }],
  commodityGroups: [{ reference: product, count: 1 }],
  potentialByStatus: [{ statusId: status.id, potential: 'high', count: 1 }],
};
const mime = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.html': 'text/html',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};
let exists = true;
const unexpected = [];
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  await ctx.addCookies([{ name: 'NEXT_LOCALE', value: locale, url: base }]);
  await ctx.route('**/*', async (route) => {
    const req = route.request(),
      u = new URL(req.url());
    if (u.origin !== base || req.method() !== 'GET') {
      unexpected.push('unexpected-origin-or-method');
      return route.abort();
    }
    const p = u.pathname;
    if (p.startsWith('/api/')) {
      let body;
      if (p === '/api/auth/me')
        body = {
          user: {
            id: id(1),
            email: 'demo@cabinet-qa.local',
            fullName: null,
            role: 'operator',
            organizationId: id(7),
            organizationType: 'operator',
            locale,
          },
          gates: { mfa: true, responsibility: true },
          homePath: '/dashboard',
          otpDelivery: 'email',
        };
      else if (p === path)
        body = { items: exists ? [project] : [], total: exists ? 1 : 0, offset: 0, limit: 20 };
      else if (p === path + '/overview') body = overview;
      else if (p === path + '/' + project.id && exists) body = project;
      else {
        unexpected.push(p);
        return route.fulfill({ status: 404, json: { code: 'fixture_route_not_found' } });
      }
      return route.fulfill({ status: 200, json: body });
    }
    const f = resolve(dir, '.' + (p === '/lps/operator' ? '/index.html' : p));
    assert(f.startsWith(resolve(dir) + sep));
    try {
      return await route.fulfill({
        body: await readFile(f),
        contentType: mime[extname(f)] || 'application/octet-stream',
      });
    } catch {
      return route.fulfill({ status: 404, body: '' });
    }
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(3500);
  const target = base + '/lps/operator?' + new URLSearchParams({ q });
  const enter = () =>
    Promise.all([
      page.waitForResponse((r) => matchesLpsGet(r, base, path, { q, locale })),
      page.goto(target),
    ]);
  await enter();
  await checkOperatorPanel({ page, origin: base, project, privateMarker: secret, locale, t });
  await searchAndSortProject({ page, origin: base, project, locale, t });
  exists = false;
  await enter();
  await checkOperatorPanel({ page, origin: base, project: null, privateMarker: secret, locale, t });
  assert.deepEqual(unexpected, []);
  console.log(
    'OP-04: actual production DOM, guarded GETs, accessible project panel, numeric date, search, sorting and empty list passed.',
  );
} finally {
  await browser.close();
}
