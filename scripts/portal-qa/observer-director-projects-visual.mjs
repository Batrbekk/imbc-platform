// Render both real interfaces against one synthetic project. No network outside these two intercepted origins.
import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
const [out, dist] = process.argv.slice(2),
  ref = path.resolve('design-reference/imbc-portal');
if (!path.isAbsolute(out ?? '') || !path.isAbsolute(dist ?? ''))
  throw Error('Supply an empty absolute output directory and the web build');
await fs.mkdir(out, { recursive: true });
if ((await fs.readdir(out)).length) throw Error('Output must be empty');
const html = await fs.readFile(path.join(ref, 'index.html'), 'utf8'),
  css = [...html.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*>/g)].map((m) => m[0]).join('\n');
const scripts = [
  'js/rbac.js',
  'js/i18n.js',
  'js/locales/operator.js',
  'js/ui.js',
  'js/mobile-dashboard.js',
  'js/shared-views.js',
  'js/mobile.js',
  'js/mobile-cards.js',
  'lps-detail.js',
];
const body = await fs.readFile(path.join(ref, 'js/roles/director.js'), 'utf8');
const from = body.indexOf('function lpsDetails(project)'),
  to = body.indexOf('const renderNotifications', from);
if (from < 0 || to < 0 || !body.slice(from, to).includes('data-director-lps-details'))
  throw Error('Design function changed');
const internalUI =
  '(()=>{const ui=UI,caption=k=>I18N.t("readWorkspace."+k),t=k=>I18N.t("director."+k);' +
  body.slice(from, to) +
  ';window.projectInternal=lpsDetails})()';
const id = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0'),
  projectId = id(1),
  name = 'Fixture Atlas',
  scope = 'Atlas A1',
  date = '2026-11-01',
  note = 'Fixture note';
const stage = { id: id(2), code: 'planning', names: { kk: 'Жоспарлау', ru: 'Планирование', en: 'Planning' } };
const core = {
  id: projectId,
  scopeDescription: scope,
  status: stage,
  regions: [],
  commodityTypes: [],
  potential: 'high',
  plannedLaunch: '2028',
  manufacturerProfileId: null,
};
const figures = {
  totalEntries: 1,
  statuses: [{ reference: stage, count: 1 }],
  regions: [{ reference: null, count: 1 }],
  commodityTypes: [{ reference: null, count: 1 }],
  potentialByStatus: [{ statusId: stage.id, potential: 'high', count: 1 }],
};
const authored = {
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-01T00:00:00Z',
  createdBy: id(9),
  updatedBy: id(9),
};
const staffRef = { ...stage, sortOrder: 1, retiredAt: null, parent: null };
const staff = {
  ...authored,
  id: projectId,
  company: { id: id(3), name, countries: [], ...authored },
  scopeDescription: scope,
  status: staffRef,
  sourceType: { ...staffRef, id: id(4), code: 'LPS' },
  locations: [],
  contacts: [],
  commodityGroups: [],
  commodityTypes: [],
  lastUpdatedOn: date,
  plannedLaunch: '2028',
  potential: 'high',
  comment: note,
  investmentUsd: null,
  newJobs: null,
};
const sourceData = {
  companies: [],
  requests: [],
  agarProjects: [],
  agarStatuses: [],
  audit: [],
  lps: [
    {
      id: projectId,
      company: name,
      scope,
      stage: 'planning',
      potential: 'high',
      regions: [],
      productTypes: [],
      plannedLaunch: '2028',
      classification: '',
      lastUpdatedOn: date,
      attachments: [],
    },
  ],
  lpsManagement: { [projectId]: { comment: note } },
  operations: { requests: [], notes: [], visits: [], coop: {} },
  subscriptions: [],
  subscriptionDemo: { subscriptions: [], history: [] },
  context: {},
  reference: {
    BASE_TOTALS: { manufacturers: 0 },
    ALL_REGIONS: [],
    KZ_OBLAST_POLYGONS: [],
    KZ_CITY_MARKERS: [],
    KZ_WATER_PATHS: [],
    COMMODITY_GROUPS: [],
    TYPE_TO_CATALOGUE: {},
  },
};
const origin = 'http://127.0.0.1:43275',
  original = 'http://127.0.0.1:43274',
  geo = [],
  errors = [];
const mime = (file) =>
  ({
    css: 'text/css',
    js: 'application/javascript',
    woff2: 'font/woff2',
    woff: 'font/woff',
    ttf: 'font/ttf',
    svg: 'image/svg+xml',
    html: 'text/html',
  })[file.split('.').pop()] ?? 'application/octet-stream';
function payload(url, role, locale, width) {
  const base = '/api/v1/lps/' + role + '/projects',
    observer = role === 'observer',
    item = observer
      ? { ...core, companyName: name }
      : { ...core, company: { id: id(3), name }, commodityGroups: [], lastUpdatedOn: date };
  const arr = observer ? figures : { ...figures, totalCompanies: 1, commodityGroups: [] };
  return {
    '/api/auth/me': {
      user: {
        id: id(9),
        email: 'projects@fixture.local',
        fullName: 'Fixture User',
        role,
        organizationType: observer ? 'observer' : 'imbc',
        organizationId: id(8),
        locale,
      },
      gates: { mfa: true, responsibility: true },
      homePath: '/dashboard',
    },
    [base]: { items: [item], total: 1, offset: 0, limit: width === 375 ? 10 : 20 },
    [base + '/overview']: arr,
    [base + '/' + projectId]: item,
    ...(!observer ? { ['/api/v1/lps/entries/' + projectId]: staff } : {}),
  }[url];
}
async function image(pg, role, lang, width, version, part, selector) {
  const el = pg.locator(selector).first();
  await el.waitFor({ timeout: 5000 });
  await pg.evaluate(() => document.fonts.ready);
  const info = await el.evaluate((e) => {
    const rect = e.getBoundingClientRect();
    return {
      width: rect.width,
      height: rect.height,
      horizontalOverflow: document.documentElement.scrollWidth - innerWidth,
    };
  });
  if (info.horizontalOverflow > 1)
    throw Error('Horizontal overflow: ' + JSON.stringify({ role, lang, width, version, part, ...info }));
  const file = [role, lang, width, part, version].join('-') + '.png';
  geo.push({ role, lang, viewport: width, part, version, file, ...info });
  await el.screenshot({
    path: path.join(out, file),
    animations: 'disabled',
    style:
      '.tsqd-parent-container, #app-header, .portal-shell-header, #header, header.portal-header, #portal-header {visibility:hidden!important}',
  });
}
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  for (const role of ['observer', 'director'])
    for (const lang of ['ru', 'kk', 'en'])
      for (const width of [1440, 375]) {
        const ctx = await browser.newContext({
          viewport: { width, height: width === 375 ? 812 : 900 },
          deviceScaleFactor: 1,
          locale: lang,
          reducedMotion: 'reduce',
          serviceWorkers: 'block',
        });
        await ctx.addCookies([{ name: 'NEXT_LOCALE', value: lang, url: origin }]);
        await ctx.route('**/*', async (r) => {
          const u = new URL(r.request().url());
          if (r.request().method() !== 'GET') return r.abort();
          const file = u.pathname.slice(1);
          if (u.origin === origin) {
            if (u.pathname.startsWith('/api/')) {
              const json = payload(u.pathname, role, lang, width);
              return json === undefined ? r.fulfill({ status: 403, json: { code: 'forbidden' } }) : r.fulfill({ json });
            }
            const asset = file.startsWith('assets/') ? file : 'index.html';
            if (!/^(index\.html|assets\/[\w@.+-]+)$/.test(asset)) return r.abort();
            return r.fulfill({ contentType: mime(asset), body: await fs.readFile(path.join(dist, asset)) });
          }
          if (u.origin !== original || file.includes('..') || /(^|\/)data[^/]*\.js$/.test(file)) return r.abort();
          if (file === 'lps-detail.js') return r.fulfill({ contentType: 'application/javascript', body: internalUI });
          if (file === 'index.html')
            return r.fulfill({
              contentType: 'text/html',
              body:
                '<!doctype html><html lang="' +
                lang +
                '"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
                css +
                '</head><body><main id="main-content" class="shell-content flex-1 w-full max-w-[1440px] mx-auto px-4 sm:px-8 py-6"><div id="operator-dashboards"></div><section id="view-final"></section></main><div id="final-overlay"></div><div id="final-popover"></div><section hidden id="notifications-popover"></section><div id="final-toast"></div>' +
                scripts.map((s) => '<script src="/' + s + '"></script>').join('') +
                '</body></html>',
            });
          if (!scripts.includes(file) && !/^(?:styles|assets)\/[\w./@+-]+\.(?:css|woff2?|ttf)$/.test(file))
            return r.abort();
          return r.fulfill({ contentType: mime(file), body: await fs.readFile(path.join(ref, file)) });
        });
        await ctx.addInitScript(
          ({ original, d, lang }) => {
            if (location.origin === original) {
              localStorage.setItem('imbc-portal-language', lang);
              window.IMBC_DATA = d;
              window.AppShell = {
                get activeUI() {
                  return window.UI;
                },
              };
            }
          },
          { original, d: sourceData, lang },
        );
        const proto = await ctx.newPage(),
          candidate = await ctx.newPage();
        for (const [p, label] of [
          [proto, 'reference'],
          [candidate, 'candidate'],
        ])
          p.on('pageerror', (e) => errors.push(label + ': ' + e.message));
        await proto.goto(original + '/index.html');
        await proto.evaluate((role) => {
          RBAC.activate(role);
          UI.role = role;
          UI.ops = IMBC_DATA.operations;
          UI.save = () => {};
          const workspace = SharedViews.create(role, UI, { lpsDetails: window.projectInternal });
          workspace.renderLps(RBAC.capabilities(role));
          I18N.observe(document.body);
          I18N.localize(document.body);
        }, role);
        await candidate.goto(origin + '/lps');
        await candidate.locator('[data-open-lps],[data-card-key]').first().waitFor();
        for (const [p, kind] of [
          [proto, 'reference'],
          [candidate, 'candidate'],
        ]) {
          await image(p, role, lang, width, kind, 'register', '#view-op04');
          await image(p, role, lang, width, kind, 'chart', '#op04-lps-summary');
          if (kind === 'reference')
            await p.evaluate((id) => {
              UI.actions['project-detail'](id);
              I18N.localize(document.body);
            }, projectId);
          else
            await p
              .locator(width === 375 ? '[data-card-key]' : '#project-open-' + projectId)
              .first()
              .click();
          await p.locator('[data-panel-kind="lps-detail"]').getByText(scope, {exact:true}).waitFor();
          if (role === 'director') await p.locator('[data-director-lps-details]').getByText(note).waitFor();
          await image(p, role, lang, width, kind, 'detail', '[data-panel-kind="lps-detail"]');
          if (role === 'observer' && (await p.locator('#lps-attachments-title,[data-director-lps-details]').count()))
            throw Error('Unexpected project scope');
        }
        await ctx.close();
        console.log('Rendered', role, lang, width);
      }
} finally {
  await browser.close();
  await fs.writeFile(path.join(out, 'geometry.json'), JSON.stringify({ geo, errors }, null, 2));
}
if (errors.length) throw Error(errors.join('\n'));
const pairs = geo
  .filter((x) => x.version === 'reference')
  .map((a) => [
    a,
    geo.find((b) => b.version === 'candidate' && ['role', 'lang', 'viewport', 'part'].every((k) => a[k] === b[k])),
  ]);
await fs.writeFile(
  path.join(out, 'index.html'),
  '<!DOCTYPE html><meta charset=utf-8><title>B · Проекты</title><style>body{font:16px system-ui;margin:24px}article{display:flex;gap:1rem}figure{margin:0;max-width:48%}img{max-width:100%}</style><h1>Проекты по локализации: наблюдатель / директор</h1><p>Одинаковые синтетические данные в исходном HTML и рабочей сборке React. Скрытые и недоступные вложения не подставлялись.</p>' +
    pairs
      .map(
        ([a, b]) =>
          '<h2>' +
          [a.role, a.lang, a.viewport, a.part].join(' · ') +
          '</h2><article>' +
          [a, b]
            .map(
              (x) =>
                '<figure><figcaption>' + x.version + '</figcaption><img loading="lazy" src="' + x.file + '"></figure>',
            )
            .join('') +
          '</article>',
      )
      .join(''),
);
console.log(pairs.length + ' pairs; no errors');
