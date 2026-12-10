// Both origins are intercepted. Only bundled assets and the same synthetic company/empty feed are rendered.
import { makeNotesFixtures, notesPayload, reviewNotes } from './abay-operator-notes.mjs';
import { captureAbayPanel, checkAbayCards, checkAbayRegions } from './abay-operator-checks.mjs';
import { checkCounters } from './feedback-release-checks.mjs';
const release = process.argv.includes('--release');
import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
const [out, dist] = process.argv.slice(2),
  ref = path.resolve('design-reference/imbc-portal'),
  R = 'http://127.0.0.1:43301',
  C = 'http://127.0.0.1:43302';
if (!path.isAbsolute(out ?? '') || !path.isAbsolute(dist ?? '')) throw Error('Supply absolute output and build paths');
await fs.mkdir(out, { recursive: true });
if ((await fs.readdir(out)).length) throw Error('Use an empty output directory');
const css = [...(await fs.readFile(ref + '/index.html', 'utf8')).matchAll(/<link\b[^>]*rel="stylesheet"[^>]*>/g)]
  .map((x) => x[0])
  .join('');
const uid = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const company = {
  id: uid(1),
  name: 'Synthetic Mashzavod',
  english: 'Synthetic Mashzavod',
  bin: '000000000001',
  regions: [],
  documents: [],
  products: [{ id: uid(3), name: 'Valve', type: 'Valve', group: 'A', tnved: '848180', region: '' }],
  tier: 'Tier 2',
  verified: true,
  status: 'active',
  imbcVerifiedOn: '2026-11-12',
  legalForm: 'LLP',
  photos: [],
  contacts: [],
};
const data = {
  companies: [company],
  requests: [],
  notifications: [],
  notificationMatrix: {},
  agarProjects: [],
  agarStatuses: [],
  audit: [],
  lps: [],
  operations: { requests: [], notes: [], visits: [], coop: {} },
  subscriptions: [],
  subscriptionDemo: { subscriptions: [], history: [] },
  context: {},
  reference: {
    BASE_TOTALS: { manufacturers: 1 },
    ALL_REGIONS: [],
    KZ_OBLAST_POLYGONS: [],
    KZ_CITY_MARKERS: [],
    KZ_WATER_PATHS: [],
    COMMODITY_GROUPS: ['A', 'B', 'C', 'D', 'E'].map((id) => ({ id, name: 'Группа ' + id, color: '#2464be' })),
    TYPE_TO_CATALOGUE: {},
  },
};
const item = {
  profileId: company.id,
  nameRu: company.name,
  nameEn: company.english,
  bin: company.bin,
  region: '',
  regions: [],
  legalForm: 'LLP',
  view: 'public',
  commodityGroups: ['A'],
  mainTnved: '848180',
  certificateTypes: [],
  siteSurveyed: false,
  tier: 'tier_2',
  verifiedAt: '2026-11-12T00:00:00Z',
  updateStatus: 'active',
  pendingChanges: false,
  worksWithCount: 0,
  productSummary: {
    count: 1,
    first: {
      nameRu: 'Valve',
      nameEn: 'Valve',
      commodityType: { code: 'A1', names: { en: 'Valve', ru: 'Valve', kk: 'Valve' } },
    },
  },
};
const notes = process.argv.includes('--abay-notes') || process.argv.includes('--abay-loading-before');
const before = process.argv.includes('--abay-loading-before');
if (notes) {
  const s = await fs.readFile(path.join(ref, 'js/data.js'), 'utf8'),
    key = s.indexOf('"COMMODITY_GROUPS": [');
  if (key < 0) throw Error('Missing approved group labels');
  const start = s.indexOf('[', key),
    end = s.indexOf('\n    ]', start);
  data.reference.COMMODITY_GROUPS = JSON.parse(s.slice(start, end + 6)).map(({ id, name, caption, color }) => ({
    id,
    name,
    caption,
    color,
    count: 0,
  }));
}
const fx = notes ? makeNotesFixtures(uid, company, item, data) : null;
const proofNames = {};
const abayCards = process.argv.includes('--abay-cards');
const proofOption = process.argv.find((v) => v.startsWith('--abay-regions='));
const proof = proofOption ? JSON.parse(await fs.readFile(proofOption.slice('--abay-regions='.length), 'utf8')) : null;
if (abayCards) {
  company.survey = true;
  company.tier3 = true;
  item.siteSurveyed = true;
}
if (proof) {
  // Read only the approved map geometry and region labels; never render prototype company records.
  const source = await fs.readFile(path.join(ref, 'js/data.js'), 'utf8');
  for (const key of ['ALL_REGIONS', 'KZ_OBLAST_POLYGONS', 'KZ_CITY_MARKERS', 'KZ_WATER_PATHS']) {
    const start = source.indexOf('    "' + key + '": [');
    if (start < 0) throw Error('Missing map geometry: ' + key);
    const a = source.indexOf('[', start),
      end = source.indexOf('\n    ]', a);
    data.reference[key] = JSON.parse(source.slice(a, end + 6));
  }
  for (const r of data.reference.ALL_REGIONS) {
    r.count = 0;
    r.listings = 0;
    r.audited = 0;
    r.tier3 = 0;
  }
  const { REGIONS } = await import('../../apps/web/src/features/operator-overview/region-codes.ts');
  for (const r of data.reference.ALL_REGIONS) {
    for (const code of REGIONS[r.id] ?? []) proofNames[code] = r.name;
  }
  for (const { region } of proof.samples[''].overview.byRegion)
    if (!proofNames[region]) {
      proofNames[region] = region;
      data.reference.ALL_REGIONS.push({
        id: 'fixture-' + region,
        name: region,
        short: region,
        count: 0,
        listings: 0,
        audited: 0,
        tier3: 0,
      });
    }
  data.companies = proof.samples[''].list.items.map((row) => ({
    ...company,
    id: row.profileId,
    name: row.nameRu,
    english: row.nameEn,
    bin: row.bin,
    regions: row.regions.map((code) => proofNames[code]),
    status: row.updateStatus,
    survey: row.siteSurveyed,
    tier: row.tier === 'tier_2' ? 'Tier 2' : 'Tier 1',
    products: (row.regions.length ? row.regions : ['']).map((code, i) => ({
      ...company.products[0],
      id: row.profileId + '-' + i,
      region: proofNames[code] ?? '',
    })),
  }));
}
const metrics = [],
  pairs = [],
  types = {
    css: 'text/css',
    js: 'application/javascript',
    html: 'text/html',
    woff2: 'font/woff2',
    woff: 'font/woff',
    ttf: 'font/ttf',
    svg: 'image/svg+xml',
    png: 'image/png',
  };
const app = await fs.readFile(ref + '/js/app.js', 'utf8'),
  translation = app.slice(app.indexOf("I18N.register('shell'"), app.indexOf('  const languages ='));
if (!translation.endsWith('\n\n')) throw Error('Shell bundle boundary');
const scripts = [
  'js/rbac.js',
  'js/i18n.js',
  'shell-locale.js',
  'js/locales/operator.js',
  'js/ui.js',
  'js/mobile-dashboard.js',
  'js/shared-views.js',
  'js/mobile.js',
  'js/mobile-cards.js',
  'js/notifications.js',
];
const html = (lang) =>
  `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${css}</head><body><main id="main-content" class="shell-content flex-1 w-full max-w-[1440px] mx-auto px-4 sm:px-8 py-6"><div id="operator-dashboards"></div><section id="view-final"></section></main><div id="final-overlay"></div><div id="final-popover"></div><section hidden id="notifications-popover"></section><div id="final-toast"></div>${scripts.map((s) => '<script src="/' + s + '"></script>').join('')}</body></html>`;
const build = await chromium.launch({ channel: 'chrome', headless: true });
try {
  for (const mode of notes || abayCards || proof
    ? ['types']
    : release
      ? ['types', 'companies']
      : ['types', 'catalog', 'notices', 'companies'])
    for (const lang of before
      ? ['ru']
      : notes || abayCards
        ? ['ru', 'kk', 'en']
        : proof
          ? ['ru']
          : release
            ? ['ru']
            : mode === 'companies'
              ? ['ru']
              : ['ru', 'kk', 'en'])
      for (const width of notes
        ? [1152, 1440]
        : abayCards
          ? [1152, 1440, 390]
          : proof
            ? [1152, 1440]
            : release
              ? [1152, 1440]
              : mode === 'companies'
                ? [360, 390, 768, 1024, 1152, 1280, 1440]
                : [360, 390, 1152, 1280, 1440]) {
        const role = ['catalog', 'types'].includes(mode)
            ? 'operator'
            : mode === 'notices'
              ? 'director'
              : 'administrator',
          ctx = await build.newContext({
            viewport: { width, height: width === 390 ? 844 : width === 1280 || width === 360 ? 800 : 900 },
            locale: lang,
            serviceWorkers: 'block',
          }),
          requests = [];
        await ctx.addCookies([{ name: 'NEXT_LOCALE', value: lang, url: C }]);
        await ctx.addInitScript(
          ({ R, data, lang }) => {
            if (location.origin === R) {
              localStorage.setItem('imbc-portal-language', lang);
              window.IMBC_DATA = data;
              window.AppShell = {
                get activeUI() {
                  return window.UI;
                },
              };
            }
          },
          { R, data, lang },
        );
        let held = null;
        const delay = {
          hold(pathname) {
            let release;
            const wait = new Promise((resolve) => {
              release = resolve;
            });
            held = { pathname, wait };
            return () => {
              held = null;
              release();
            };
          },
        };
        await ctx.route('**/*', async (route) => {
          const u = new URL(route.request().url()),
            file = u.pathname.slice(1);
          if (route.request().method() !== 'GET' || ![C, R].includes(u.origin) || file.includes('..'))
            return route.abort();
          if (u.origin === C && file.startsWith('api/')) {
            requests.push(u.pathname + u.search);
            if (notes) {
              if (held && u.pathname.endsWith(held.pathname)) await held.wait;
              const reply = notesPayload(u, fx);
              if (reply) return route.fulfill({ json: reply });
            }
            const sample = proof?.samples[u.searchParams.get('region') ?? ''];
            if (
              proof &&
              (file.endsWith('dashboard/overview') ||
                file.endsWith('catalog/search') ||
                file.endsWith('/catalog/dashboard'))
            ) {
              if (!sample) return route.fulfill({ status: 400, json: { code: 'unknown_fixture_selection' } });
              return route.fulfill({ json: file.endsWith('catalog/search') ? sample.list : sample.overview });
            }
            if (proof && file.includes('/dictionaries/region/choices')) {
              const names = proofNames;
              const items = Object.entries(names).map(([code, name], i) => ({
                id: uid(i + 81),
                code,
                name,
                parentCode: null,
                customNameRequired: false,
              }));
              return route.fulfill({ json: { items, page: 1, pageSize: 100, total: items.length } });
            }
            const result =
              file === 'api/auth/me'
                ? {
                    user: {
                      id: uid(9),
                      organizationId: uid(8),
                      organizationType: role === 'operator' ? 'operator' : 'imbc',
                      role,
                      email: 'qa@fixture.local',
                      fullName: 'Fixture User',
                      locale: lang,
                    },
                    gates: { mfa: true, responsibility: true },
                    homePath: '/dashboard',
                  }
                : file.endsWith('notifications/feed')
                  ? { items: [], unread: 0, total: 0 }
                  : file.endsWith('dashboard/overview')
                    ? {
                        total: release ? 801 : 1,
                        byRegion: [],
                        byCommodityGroup: [{ group: 'A', count: 1 }],
                        siteSurveyed: release ? 206 : abayCards ? 1 : 0,
                        unifiedRegister: 0,
                        updateStatus: { active: release ? 801 : 1, outdated: 0, unresponsive: 0 },
                        tier: { tier_1: 0, tier_2: release ? 801 : 1 },
                        generatedAt: '2026-11-12T00:00:00Z',
                        tier3Manufacturers: abayCards ? 1 : 0,
                        production: {
                          products: notes ? (u.searchParams.get('group') === 'none' ? 1 : 2) : release ? 12480 : 1,
                          groups: notes && u.searchParams.get('group') === 'none' ? [] : [{ group: 'A', count: 1 }],
                          types: [{ code: 'A1', label: 'Valve', group: 'A', count: 1 }],
                        },
                        agar: {
                          year: 2026,
                          total: 0,
                          counts: { under_assessment: 0, recommendations_issued: 0, in_implementation: 0, ceased: 0 },
                        },
                      }
                    : file.endsWith('catalog/search')
                      ? {
                          view: 'public',
                          contractVersion: 2,
                          items: [item],
                          page: 1,
                          pageSize: width === 390 ? 10 : 20,
                          total: 1,
                        }
                      : file.endsWith('/dashboard')
                        ? { byRegion: [], unknownRegionCount: 0 }
                        : file.includes('/choices')
                          ? { items: [], total: 0, page: 1, pageSize: 100 }
                          : file.endsWith('lps/companies')
                            ? { items: [], total: 0, offset: 0, limit: 20 }
                            : null;
            return result
              ? route.fulfill({ json: result })
              : route.fulfill({ status: 403, json: { code: 'forbidden' } });
          }
          if (u.origin === R && file === 'shell-locale.js')
            return route.fulfill({ contentType: 'application/javascript', body: translation });
          if (u.origin === R && file === 'index.html')
            return route.fulfill({ contentType: 'text/html', body: html(lang) });
          if (
            u.origin === R &&
            !scripts.includes(file) &&
            !/^(styles|assets)\/[\w./@+-]+\.(css|woff2?|ttf)$/.test(file)
          )
            return route.abort();
          const asset = u.origin === C ? (file.startsWith('assets/') ? file : 'index.html') : file;
          try {
            return await route.fulfill({
              contentType: types[asset.split('.').at(-1)],
              body: await fs.readFile(path.join(u.origin === R ? ref : dist, asset)),
            });
          } catch {
            return route.abort();
          }
        });
        const snap = async (pg, sel, version, part) => {
          const el = pg.locator(sel).first();
          await el.waitFor({ timeout: 6000 });
          await pg.evaluate(() => document.fonts.ready);
          const filename = [mode, role, lang, width, part, version].join('-') + '.png';
          const overflow = await pg.evaluate(() => document.documentElement.scrollWidth - innerWidth);
          if (overflow > 1) throw Error('Page overflow ' + filename + ': ' + overflow);
          await el.screenshot({ path: path.join(out, filename), animations: 'disabled' });
          return filename;
        };
        const pg = await ctx.newPage();
        if (mode === 'companies') {
          await pg.goto(C + '/lps/companies');
          const search = pg.getByRole('searchbox');
          await search.fill('fixture');
          await pg.waitForURL('**/lps/companies?q=fixture');
          await search.fill('');
          await pg.waitForURL('**/lps/companies');
          if (width > 768) {
            await pg.locator('[data-screen="LPS-CO"] .page-header button').first().click();
            const field = pg.locator('[role=dialog] form input').first();
            await field.focus();
            const gaps = await field.evaluate((f) => {
              const clip = f.closest('.overflow-y-auto').getBoundingClientRect(),
                r = f.getBoundingClientRect();
              return [r.left - clip.left, r.top - clip.top, clip.right - r.right, clip.bottom - r.bottom];
            });
            if (Math.min(...gaps) < 3) throw Error('Focus clipped: ' + gaps);
            metrics.push({ width, gaps, search: true });
            await snap(pg, '[role=dialog]:visible', 'candidate', 'name-focus');
          } else {
            if (await pg.locator('[data-screen="LPS-CO"] .page-header button').count())
              throw Error('Unexpected mobile edit');
            metrics.push({ width, readOnly: true, search: true });
          }
        } else {
          const proto = await ctx.newPage();
          await proto.goto(R + '/index.html');
          await proto.evaluate(
            ({ mode, role, release, notes }) => {
              RBAC.activate(role);
              UI.role = role;
              UI.ops = IMBC_DATA.operations;
              UI.save = () => {};
              if (mode === 'types') {
                const w = SharedViews.create(role, UI, notes ? { profilePdf: () => {} } : {});
                if (notes) window.abayWorkspace = w;
                w.prepare();
                if (release) w.renderOverview(RBAC.capabilities(role));
                else UI.actions['commodity-types-open']();
              } else if (mode === 'catalog') {
                const w = SharedViews.create(role, UI, {});
                w.prepare();
                UI.state.catalogue.q = 'Mashzavod';
                w.renderManufacturers(RBAC.capabilities(role));
              } else document.querySelector('#view-final').innerHTML = PortalNotices.page(UI);
              I18N.observe(document.body);
              I18N.localize(document.body);
            },
            { mode, role, notes, release: release || notes || abayCards || !!proof },
          );
          if (notes) {
            metrics.push(await reviewNotes({ proto, page: pg, ctx, C, R, out, fx, width, lang, pairs, delay, before }));
            await ctx.close();
            continue;
          }
          await pg.goto(
            C + (mode === 'catalog' ? '/catalog?q=Mashzavod' : mode === 'types' ? '/dashboard' : '/notifications'),
          );
          if (abayCards || proof) {
            if (proof) {
              await proto.locator('[data-bar-region=atyrau]').click();
              const bar = proto.locator('[data-bar-region=atyrau]');
              if (!(await bar.innerText()).trim().endsWith('1') || (await bar.getAttribute('aria-pressed')) !== 'true')
                throw Error('Reference selection missing');
              for (const [id, kind] of [
                ['#region-bars-list', 'ranking'],
                ['#kz-map-container', 'map'],
              ]) {
                const f = 'reference-' + kind + '-operator-ru-' + width + '.png';
                await captureAbayPanel(proto, id, path.join(out, f));
                pairs.push([f, 'candidate-' + kind + '-operator-ru-' + width + '.png']);
              }
              metrics.push(await checkAbayRegions(pg, C, out, width, proof));
            } else {
              await pg.locator('#kpi-manufacturers a').waitFor();
              await pg.emulateMedia({ reducedMotion: 'reduce' });
              const reference = await snap(proto, '#op01-kpi-grid', 'reference', 'kpis'),
                candidate = await snap(pg, '#op01-kpi-grid', 'candidate', 'kpis');
              pairs.push([reference, candidate]);
              metrics.push(await checkAbayCards(pg, C, out, width, lang));
            }
            await ctx.close();
            continue;
          }
          if (mode === 'types') {
            if (release) {
              metrics.push(await checkCounters(pg, out, width));
              const reference = await snap(proto, '#op01-kpi-grid', 'reference', 'kpis');
              pairs.push([reference, 'operator-kpis-' + width + '.png']);
              await proto.evaluate(() => UI.actions['commodity-types-open']());
            }
            await pg.locator('#op01-all-types-btn').click();
            const field = pg.locator('#commodity-types-search');
            for (const value of ['val', '', 'v', '']) await field.fill(value);
            const gap = await field.evaluate((f) => {
              const icon = f.parentElement.querySelector('i').getBoundingClientRect();
              return f.getBoundingClientRect().left + parseFloat(getComputedStyle(f).paddingLeft) - icon.right;
            });
            const fill = await field.evaluate(
              (f) =>
                f.getBoundingClientRect().width /
                f.closest('.commodity-types-dialogbody').getBoundingClientRect().width,
            );
            if (fill < 0.98) throw Error('Short search input ' + fill);
            metrics.push({ width, lang, textIconGap: gap, widthRatio: fill });
            if (gap < 1) throw Error('Search icon overlaps text ' + gap);
          } else if (mode === 'catalog') {
            await pg.getByText(company.name, { exact: true }).first().waitFor();
            await proto.getByText(company.name, { exact: true }).first().waitFor();
          } else
            await pg
              .locator('.notification-page .empty-state,.notification-page [data-empty-state],.notification-page-list')
              .first()
              .waitFor();
          const selector =
            mode === 'catalog'
              ? '[data-screen="OP-02"]'
              : mode === 'types'
                ? '.commodity-types-dialogbody'
                : '.notification-page';
          const a = await snap(proto, selector, 'reference', 'view'),
            b = await snap(pg, selector, 'candidate', 'view');
          pairs.push([a, b]);
        }
        await ctx.close();
        console.log(mode, lang, width);
      }
} finally {
  await build.close();
}
await fs.writeFile(path.join(out, 'checks.json'), JSON.stringify({ metrics, pairs }, null, 2));
const title = notes
  ? 'Оператор: замечания Абая, пункты 3–9'
  : abayCards
    ? 'Оператор: карточки обзора'
    : proof
      ? 'Оператор: производственные регионы'
      : 'Реестр оператора и уведомления ГД';
await fs.writeFile(
  path.join(out, 'index.html'),
  '<!doctype html><meta charset=utf-8><title>IMBC</title><style>body{font:16px system-ui;margin:24px}article{display:flex;gap:1rem}figure{margin:0;max-width:48%}img{max-width:100%}</style><h1>' +
    title +
    '</h1>' +
    pairs
      .map(
        ([a, b]) =>
          '<h2>' +
          a.replace('-reference.png', '') +
          '</h2><article>' +
          [a, b].map((x) => '<figure><figcaption>' + x + '</figcaption><img src="' + x + '"></figure>').join('') +
          '</article>',
      )
      .join(''),
);
