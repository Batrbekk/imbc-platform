import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
const w = process.cwd(),
  out = process.argv[2],
  ref = path.join(w, 'design-reference/imbc-portal');
if (!out || !path.isAbsolute(out)) throw Error('Supply an absolute empty directory');
await fs.mkdir(out, { recursive: true });
if ((await fs.readdir(out)).length) throw Error('Output not empty');
const raw = await fs.readFile(path.join(ref, 'js/roles/director.js'), 'utf8'),
  execPart = raw.slice(
    raw.indexOf('function directorSummary()'),
    raw.indexOf('const caption =', raw.indexOf('function directorSummary()')),
  );
if (!execPart.includes('data-executive-overview')) throw Error('Reference changed');
const pure =
  '(()=>{const ui=UI,audit=[],t=(k,v)=>I18N.t("director."+k,v);' +
  execPart +
  ';window.renderExecutive=directorSummary;})();';
const shell = await fs.readFile(path.join(ref, 'index.html'), 'utf8'),
  css = [...shell.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*>/g)].map((m) => m[0]).join('\n');
const geo = JSON.parse(
  await fs.readFile(path.join(w, 'apps/web/src/features/operator-overview/kazakhstan-boundaries.json')),
);
const locales = Object.fromEntries(
  await Promise.all(
    ['en', 'ru', 'kk'].map(async (key) => [
      key,
      JSON.parse(await fs.readFile(path.join(w, 'apps/web/messages/' + key + '.json'))),
    ]),
  ),
);
const scripts = [
  'js/rbac.js',
  'js/i18n.js',
  'js/locales/operator.js',
  'js/ui.js',
  'js/mobile-dashboard.js',
  'js/shared-views.js',
  'js/mobile.js',
  'js/mobile-cards.js',
  'summary.js',
];
const oid = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0'),
  name = 'Fixture Atlas',
  scope = 'Atlas A1',
  code = 'A01',
  dt = '2026-11-01';
const overview = {
  total: 1,
  byRegion: [],
  byCommodityGroup: [{ group: 'A', count: 1 }],
  siteSurveyed: 0,
  unifiedRegister: 0,
  updateStatus: { active: 1, outdated: 0, unresponsive: 0 },
  tier: { tier_1: 1, tier_2: 0 },
  generatedAt: '2026-11-01T00:00:00Z',
  tier3Manufacturers: 0,
  production: {
    products: 1,
    groups: [{ group: 'A', count: 1 }],
    types: [{ code, label: scope, group: 'A', count: 1 }],
  },
  agar: {
    year: 2026,
    total: 0,
    rosterLoaded: false,
    counts: { under_assessment: 0, recommendations_issued: 0, in_implementation: 0, ceased: 0 },
  },
};
function mock(url, lang, role) {
  const me = {
    user: {
      id: oid(9),
      email: 'role@example.local',
      fullName: 'Fixture user',
      role,
      organizationId: oid(8),
      organizationType: role === 'director' ? 'imbc' : 'observer',
      locale: lang,
    },
    gates: { mfa: true, responsibility: true, initialNdaRequired: false },
    homePath: '/dashboard',
    otpDelivery: 'email',
  };
  return {
    '/api/auth/me': me,
    '/api/v1/dictionaries/commodity_type/choices': {
      items: [{ id: oid(7), code, name: scope, parentCode: 'A' }],
      total: 1,
      page: 1,
      pageSize: 100,
    },
    '/api/v1/dashboard/overview': {
      ...overview,
      unknownRegionCount: 1,
      ...(role === 'observer' ? { tier3Manufacturers: undefined } : {}),
    },
    '/api/v1/dashboard/director-summary': {
      verification: { total: 1, verified: 1, unverified: 0 },
      inquiries: { total: 0, waiting: 0, replied: 0 },
      surveys: { current: 0, previous: 0 },
      generatedAt: '2026-11-01T00:00:00Z',
    },
  }[url];
}
const mime = (f) =>
  ({
    css: 'text/css',
    js: 'application/javascript',
    woff: 'font/woff',
    woff2: 'font/woff2',
    svg: 'image/svg+xml',
    ttf: 'font/ttf',
  })[f.split('.').pop()] ?? 'application/octet-stream';
overview.agar.total = 1;
overview.agar.rosterLoaded = true;
overview.agar.counts.under_assessment = 1;
const stats = [],
  errors = [];
const origin = 'http://127.0.0.1:43273',
  referenceOrigin = 'http://127.0.0.1:43272';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  for (const role of ['observer', 'director'])
    for (const lang of ['kk', 'ru', 'en'])
      for (const width of [1440, 375]) {
        const ctx = await browser.newContext({
          viewport: { width, height: width === 375 ? 812 : 900 },
          deviceScaleFactor: 1,
          locale: lang,
          serviceWorkers: 'block',
          reducedMotion: 'reduce',
        });
        await ctx.addCookies([{ name: 'NEXT_LOCALE', value: lang, url: origin }]);
        const data = {
          requests: [],
          audit: [],
          companies: [
            {
              id: 'fixture-atlas',
              name,
              english: name,
              bin: '000000000000',
              legalForm: '',
              legalAddress: '',
              tier: 'Tier 1',
              verified: true,
              active: true,
              status: 'active',
              regions: [],
              products: [{ name: scope, type: scope, group: 'A', tier: 'Tier 1', tnved: '', kpved: '' }],
              documents: [],
              contacts: [],
              gallery: [],
              groups: ['A'],
              certificates: [],
              profileUpdatedOn: dt,
            },
          ],
          lps: [],
          agarProjects: [{ id: 'fixture-agar', status: 'assessment' }],
          agarStatuses: ['assessment', 'recommended', 'implementation', 'ceased'],
          operations: { requests: [], notes: [], visits: [], coop: {} },
          subscriptions: [],
          subscriptionDemo: { subscriptions: [], history: [] },
          context: {},
          reference: {
            BASE_TOTALS: { manufacturers: 1 },
            ALL_REGIONS: [...geo.regions, ...geo.cities].map((r) => ({
              id: r.id,
              name: locales.ru.portal.overview.regions[r.id] ?? r.id,
              short: locales.ru.portal.overview.regions[r.id] ?? r.id,
              count: 0,
            })),
            KZ_OBLAST_POLYGONS: geo.regions,
            KZ_CITY_MARKERS: geo.cities.map((c) => ({ ...c, label: locales.ru.portal.overview.regions[c.id] })),
            KZ_WATER_PATHS: geo.water.map((d) => ({ d })),
            COMMODITY_GROUPS: ['A', 'B', 'C', 'D', 'E'].map((id, i) => ({
              id,
              name: 'Группа ' + id,
              caption: locales.ru.portal.overview.groups[id],
              count: id === 'A' ? 1 : 0,
              color: ['#2563EB', '#7C3AED', '#0EA5E9', '#F59E0B', '#10B981'][i],
            })),
            TYPE_TO_CATALOGUE: {},
          },
        };
        await ctx.route('**/*', async (r) => {
          const u = new URL(r.request().url());
          if (u.origin === origin) {
            if (r.request().method() !== 'GET') return r.abort();
            if (u.pathname.startsWith('/api/')) {
              const value = mock(u.pathname, lang, role);
              if (value === undefined || (role === 'observer' && u.pathname.endsWith('/director-summary')))
                return r.fulfill({ status: 403, json: { code: 'forbidden' } });
              return r.fulfill({ json: value });
            }
            const asset = u.pathname.startsWith('/assets/') ? u.pathname.slice(1) : 'index.html';
            if (!/^(index\.html|assets\/[\w@.+-]+)$/.test(asset)) return r.abort();
            return r.fulfill({
              contentType: asset === 'index.html' ? 'text/html' : mime(asset),
              body: await fs.readFile(path.join(process.argv[3] || path.join(w, 'apps/web/dist'), asset)),
            });
          }
          if (u.origin !== referenceOrigin) return r.abort();
          const f = u.pathname.slice(1);
          if (f === 'summary.js') return r.fulfill({ contentType: 'application/javascript', body: pure });
          if (f === 'index.html')
            return r.fulfill({
              contentType: 'text/html',
              body:
                '<!DOCTYPE html><html lang="' +
                lang +
                '"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
                css +
                '</head><body><main id="main-content" class="shell-content flex-1 w-full max-w-[1440px] mx-auto px-4 sm:px-8 py-6"><div id="operator-dashboards"></div><section id="view-final"></section></main><div id="final-overlay"></div><div id="final-popover"></div><section hidden id="notifications-popover"></section><div id="final-toast"></div>' +
                scripts.map((s) => '<script src="/' + s + '"></script>').join('') +
                '</body></html>',
            });
          // Only design code, styles and font files are served. No original datasets, images, attachments or requests to external domains.
          if (
            /(?:^|\/)data[^/]*\.js$/.test(f) ||
            (!scripts.includes(f) && !/^(?:styles|assets)\/[\w./@+-]+\.(?:css|woff2?|ttf)$/.test(f))
          )
            return r.abort();
          if (f.includes('..')) return r.abort();
          try {
            return await r.fulfill({ contentType: mime(f), body: await fs.readFile(path.join(ref, f)) });
          } catch {
            return r.abort();
          }
        });
        await ctx.addInitScript(
          ({ data, lang, referenceOrigin }) => {
            if (location.origin === referenceOrigin) {
              localStorage.setItem('imbc-portal-language', lang);
              window.IMBC_DATA = data;
              window.AppShell = {
                get activeUI() {
                  return window.UI;
                },
              };
            }
          },
          { data, lang, referenceOrigin },
        );
        const proto = await ctx.newPage(),
          app = await ctx.newPage();
        proto.on('pageerror', (e) => errors.push('prototype ' + String(e).slice(0, 150)));
        app.on('pageerror', (e) => errors.push('candidate ' + String(e).slice(0, 150)));
        await proto.goto(referenceOrigin + '/index.html');
        await proto.evaluate((role) => {
          RBAC.activate(role);
          UI.role = role;
          UI.ops = IMBC_DATA.operations;
          UI.save = () => {};
          window.__ui = SharedViews.create(role, UI, { directorSummary: window.renderExecutive });
          I18N.observe(document.body);
        }, role);
        await proto.evaluate((role) => {
          window.__ui.renderOverview(RBAC.capabilities(role));
          I18N.localize(document.body);
        }, role);
        await app.goto(origin + '/dashboard');
        await app.locator('#kpi-manufacturers').waitFor({ timeout: 10000 });
        if (role === 'director') await app.locator('[data-executive-metric="verification"]').waitFor();
        for (const [label, pg] of [
          ['prototype', proto],
          ['candidate', app],
        ]) {
          await pg.evaluate(() => document.fonts.ready);
          for (const [part, selector] of [
            ['overview', '#view-op01'],
            ['kpis', '#op01-kpi-grid'],
            ['agar', '#op01-agar'],
            ...(role === 'director' ? [['executive', '[data-executive-overview]']] : []),
          ]) {
            const el = pg.locator(selector).first();
            await el.waitFor({ timeout: 5000 });
            const file = [role, part, lang, width, label].join('-') + '.png';
            const g = await el.evaluate((el) => {
              const b = el.getBoundingClientRect();
              return {
                w: b.width,
                h: b.height,
                overflow: document.documentElement.scrollWidth - innerWidth,
                metrics: [...el.querySelectorAll('.kpi-value')].map((n) => n.textContent.trim()),
              };
            });
            if (g.overflow > 1)
              throw Error('Horizontal page overflow ' + JSON.stringify({ role, lang, width, label, part, ...g }));
            stats.push({ role, lang, width, part, label, file, ...g });
            await el.screenshot({
              path: path.join(out, file),
              animations: 'disabled',
              style:
                '.tsqd-parent-container, #app-header, .portal-shell-header, #header, header.portal-header, #portal-header { visibility: hidden !important }',
            });
          }
        }
        await ctx.close();
        console.log('rendered', role, lang, width);
      }
} finally {
  await browser.close();
  await fs.writeFile(path.join(out, 'geometry.json'), JSON.stringify({ stats, errors }, null, 2));
}
const pairs = stats
  .filter((x) => x.label === 'prototype')
  .map((x) => [
    x,
    stats.find((y) => y.label === 'candidate' && ['role', 'lang', 'width', 'part'].every((k) => x[k] === y[k])),
  ]);
await fs.writeFile(
  path.join(out, 'index.html'),
  '<!DOCTYPE html><meta charset="UTF-8"><title>B · Обзор</title><style>body{font:16px system-ui;margin:24px;background:#f8fafc}article{display:flex;gap:1rem;align-items:flex-start}figure{margin:0;max-width:48%}img{max-width:100%;height:auto}</style><h1>Обзор наблюдателя и директора</h1><p>Исходный HTML и production bundle, одинаковые синтетические данные, три языка, 375 px и 1440 px. Реестр для графиков — опубликованные компании; управленческая сводка имеет собственную область. Демо-данные и внешние источники не загружались.</p>' +
    pairs
      .map(
        ([a, b]) =>
          '<h2>' +
          [a.role, a.lang, a.width, a.part].join(' · ') +
          '</h2><article>' +
          [
            [a, 'Прототип'],
            [b, 'Портал'],
          ]
            .map(
              ([x, l]) =>
                '<figure><figcaption>' + l + '</figcaption><img loading="lazy" src="' + x.file + '"></figure>',
            )
            .join('') +
          '</article>',
      )
      .join(''),
);
if (errors.length) throw Error('Reference or candidate runtime errors: ' + JSON.stringify(errors));
console.log(pairs.length + ' screenshot pairs');
