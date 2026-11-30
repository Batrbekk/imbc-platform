// OP-03 / IMBC-09: offline renderer. The reference allowlist never includes prototype datasets.
import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { CATALOG_DOWNLOAD_CONTEXT_HEADER, catalogDownloadContext, portalDiligenceViewSchema } from '../../packages/contracts/dist/index.js';
import { companyCards, editionAddresses } from './diligence-visual-fixtures.mjs';
const root = process.cwd(),
  ref = path.join(root, 'design-reference/imbc-portal'),
  dist = path.join(root, 'apps/web/dist'),
  out = process.argv[2];
if (!out || !path.isAbsolute(out)) throw Error('Pass an absolute, empty output directory.');
await fs.mkdir(out, { recursive: true });
if ((await fs.readdir(out)).length) throw Error('Output must be empty.');
const source = await fs.readFile(path.join(ref, 'js/shared-views.js'), 'utf8');
function slice(a, b) {
  const i = source.indexOf(a),
    j = source.indexOf(b, i);
  if (i < 0 || j <= i) throw Error('Reference changed');
  return source.slice(i, j);
}
const snippet = `(()=>{const F=FinalUI,E=F.esc,mobileViewport=matchMedia("(max-width: 768px)"),localized=x=>x||"",reviewText=(k,v)=>I18N.t("profileReview."+k,v);
 ${slice('function diligenceBadge(report)', 'function profileDiligence(company)')}
 ${slice('const reportText =', 'function openDiligenceReport(id)')}
 ${slice('function showDiligenceReport(company)', 'function expandDiligenceGroups')}
 window.renderReport=m=>showDiligenceReport(m);document.addEventListener("click",e=>{const b=e.target.closest("[data-report-tab]");if(b)switchDiligenceTab(b.dataset.reportTab,b)});})();`;
const scripts = ['js/rbac.js', 'js/i18n.js', 'js/locales/operator.js', 'js/ui.js', 'reference.js'],
  css = [...(await fs.readFile(path.join(ref, 'index.html'), 'utf8')).matchAll(/<link\b[^>]*rel="stylesheet"[^>]*>/g)]
    .map((x) => x[0])
    .join('\n');
const R = 'http://127.0.0.1:46911',
  C = 'http://127.0.0.1:46912',
  id = (n) => '90000000-0000-4000-8000-' + String(n).padStart(12, '0'),
  p = id(1),
  r = id(2),
  companyName = 'QA Example Works',
  date = '2026-11-20';
const company = {
  profileId: p,
  bin: '900000000001',
  nameEn: companyName,
  nameRu: companyName,
  region: 'KZ-ATY',
  commodityGroups: [],
  tnvedCodes: [],
  mainTnved: null,
  headcountTotal: null,
  certificates: [],
  siteSurveyed: false,
  tier: 'tier_2',
  unifiedRegister: false,
  worksWithCount: 0,
  updateStatus: 'active',
  pendingChanges: false,
  verifiedAt: date + 'T10:00:00Z',
  companyPhone: null,
  companyEmail: null,
};
const cards = companyCards(company, id);
const staff = ['expert', 'director', 'administrator'];
const publicRoles = ['operator', 'observer'];
function session(role, locale) {
  const index = [...staff, ...publicRoles].indexOf(role);
  return {
    user: {
      id: id(100 + index), organizationId: id(publicRoles.includes(role) ? 120 + index : 110),
      role, organizationType: publicRoles.includes(role) ? role : 'imbc', fullName: 'QA Reader',
      email: role + '@qa.local', locale,
    },
    gates: { mfa: true, responsibility: true, initialNdaRequired: false }, homePath: '/dashboard',
  };
}
const meta = { id: r, checkedAt: date },
  report = {
    ...meta,
    risk: 'amber',
    overview: { companyName, bin: company.bin, taxRegime: null },
    registries: [{ code: 'company_enterprise.01', label: 'QA public register', mark: 'no_answer' }],
    taxPayments: [{ year: 2025, tax: '1200', payroll: '500', total: '1700' }],
    contracts: { count: '0', total: '0' },
  };
const view = portalDiligenceViewSchema.parse({
  profileId: p,
  checkedAt: date,
  enhanced: true,
  access: 'report',
  reports: [meta],
  report,
  canRequest: false,
  request: null,
  publication: { canPublish: false, sourceVersion: null },
});
const summary = portalDiligenceViewSchema.parse({ ...view, access: 'summary', reports: [], report: null });
const referenceCompany = {
  name: companyName,
  bin: company.bin,
  dueDiligence: {
    result: 'amber',
    checkedOn: date,
    source: 'adata',
    reviewer: 'complianceTeam',
    conclusion: 'routineMonitoring',
    details: {
      groups: [{ id: 'enterprise', checks: [{ label: 'registerBin', value: 'noAnswer', status: 'noAnswer' }] }],
      tax: { regime: 'generalRegime', years: [{ year: 2025, tax: 1200, payroll: 500 }], checks: [] },
      contracts: [],
      founders: [],
      score: 65,
      sanctionsMatches: 0,
    },
  },
};
const mime = (f) =>
  ({
    js: 'application/javascript',
    html: 'text/html',
    css: 'text/css',
    woff2: 'font/woff2',
    ttf: 'font/ttf',
    svg: 'image/svg+xml',
  })[path.extname(f).slice(1)] ?? 'application/octet-stream';
async function serve(route, file) {
  try {
    await route.fulfill({ contentType: mime(file), body: await fs.readFile(file) });
  } catch {
    await route.abort();
  }
}
const results = [], access = [], editionViews = [],
  browser = await chromium.launch({ channel: 'chrome', headless: true });
const scenes = [
  { side: 'reference', capture: true },
  ...staff.map(role => ({ side: 'candidate', role, card: 'published', capture: true })),
  ...['director', 'administrator'].map(role => ({ side: 'candidate', role, card: 'unpublished', capture: false })),
  ...publicRoles.map(role => ({ side: 'candidate', role, card: role, capture: false })),
];
try {
  for (const locale of ['kk', 'ru', 'en'])
    for (const width of [375, 768, 1440]) {
      const ctx = await browser.newContext({
        viewport: { width, height: width === 375 ? 812 : 900 },
        deviceScaleFactor: 1,
        locale: { kk: 'kk-KZ', ru: 'ru-RU', en: 'en-US' }[locale],
        timezoneId: 'Asia/Almaty',
        serviceWorkers: 'block',
        reducedMotion: 'reduce',
      });
      await ctx.addCookies([{ name: 'NEXT_LOCALE', value: locale, url: C }]);
      await ctx.addInitScript(
        ({ R, locale }) => {
          if (location.origin === R) {
            window.IMBC_DATA = {};
            window.AppShell = {};
            window.PortalStore = {};
            localStorage.setItem('imbc-portal-language', locale);
          }
        },
        { R, locale },
      );
      for (const { side, role, card, capture } of scenes) {
        const page = await ctx.newPage(), me = role && session(role, locale);
        const label = [side, role, card, locale, width].filter(Boolean).join('/');
        const problems = [];
        page.on('pageerror', (e) => { problems.push(e.message); console.error(label, e.message); });
        page.on('requestfailed', (req) => {
          const url = new URL(req.url());
          if (url.origin === C && /^\/assets\/.*\.js$/.test(url.pathname)) {
            problems.push(url.pathname);
            console.error(label, 'Candidate module failed:', url.pathname);
          }
        });
        await page.route('**/*', async (route) => {
          const u = new URL(route.request().url()),
            f = u.pathname.slice(1);
          if (route.request().method() !== 'GET' || f.includes('..')) return route.abort();
          if (u.origin === R) {
            // Only the prototype has dataset scripts. Vite may name a real portal chunk data-table-*.js.
            if (/(^|\/)data[^/]*\.js$/.test(f)) return route.abort();
            if (f === 'ref')
              return route.fulfill({
                contentType: 'text/html',
                body:
                  '<!doctype html><html lang="' +
                  locale +
                  '"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
                  css +
                  '</head><body><div id="final-overlay"></div><div id="final-popover"></div>' +
                  scripts.map((s) => '<script src="/' + s + '"></script>').join('') +
                  '</body></html>',
              });
            if (f === 'reference.js') return route.fulfill({ contentType: 'application/javascript', body: snippet });
            return scripts.includes(f) || /^(styles|assets|vendor)\/[\w./@+-]+\.(css|woff2?|ttf)$/.test(f)
              ? serve(route, path.join(ref, f))
              : route.abort();
          }
          if (u.origin !== C || !me) return route.abort();
          if (f.startsWith('api/')) {
            const companyPath = 'api/v1/catalog/companies/' + p, diligencePath = 'api/v1/profiles/' + p + '/portal-diligence';
            if (f === companyPath || f === diligencePath) {
              const header = f === companyPath ? CATALOG_DOWNLOAD_CONTEXT_HEADER : 'x-imbc-diligence-context';
              assert.equal(route.request().headers()[header], catalogDownloadContext(me.user), label + ': ' + header);
            }
            const value =
              f === 'api/auth/me'
                ? me
                : f === companyPath
                  ? cards[card]
                  : f === diligencePath
                    ? publicRoles.includes(role) ? { ...summary, canRequest: role === 'operator' } : view
                    : undefined;
            return value
              ? route.fulfill({ json: value })
              : route.fulfill({ status: 404, json: { status: 404, code: 'not_found' } });
          }
          return f === 'companies/' + p
            ? serve(route, path.join(dist, 'index.html'))
            : /^(assets|fonts|portal-assets)\/[\w./@+-]+$/.test(f)
              ? serve(route, path.join(dist, f))
              : route.abort();
        });
        page.setDefaultTimeout(7000);
        await page.goto(side === 'reference' ? R + '/ref' : C + '/companies/' + p);
        if (side === 'reference') await page.evaluate((c) => window.renderReport(c), referenceCompany);
        else {
          const profile = page.locator('[data-screen="OP-03"][data-company="' + p + '"]');
          const diligence = profile.locator('[data-profile-diligence]');
          await diligence.locator('time[datetime="' + date + '"]').waitFor();
          const open = diligence.locator('[data-fa="profile-diligence-report"]');
          const about = profile.locator('[data-profile-section="about"]'), current = profile.locator('[data-internal-sections]');
          assert.equal(await about.count(), card === 'unpublished' ? 0 : 1, label);
          if (card !== 'unpublished') assert.equal(await about.getByText(editionAddresses.published, { exact: true }).isVisible(), true, label);
          if (role === 'administrator') {
            assert.equal(await current.getByText(editionAddresses.current, { exact: true }).isVisible(), true, label);
            assert.equal(await current.getByText(editionAddresses.published).count(), 0, label);
            if (card !== 'unpublished') {
              const target = await current.getAttribute('id');
              const link = profile.locator('a[href="#' + target + '"]');
              await page.evaluate(() => document.fonts.ready);
              await link.scrollIntoViewIfNeeded();
              const publishedFile = locale + '-' + width + '-profile-published.png', currentFile = locale + '-' + width + '-profile-current.png';
              await page.screenshot({path: path.join(out, publishedFile), animations: 'disabled'});
              await link.click();
              assert.equal(await current.evaluate(el => el === document.activeElement), true, label);
              const geometry = await current.evaluate(el => ({document: document.documentElement.scrollWidth, top: el.getBoundingClientRect().top}));
              assert.ok(geometry.document <= width && geometry.top >= 0 && geometry.top < page.viewportSize().height, label);
              await page.screenshot({path: path.join(out, currentFile), animations: 'disabled'});
              editionViews.push({locale, width, publishedFile, currentFile, ...geometry});
            }
          } else {
            assert.equal(await current.count(), 0, label);
            assert.equal(await profile.getByText(editionAddresses.current).count(), 0, label);
          }
          if (publicRoles.includes(role)) {
            assert.equal(await open.count(), 0, label + ': summary exposed a report');
            assert.equal(await page.locator('[data-panel-kind="diligence-report"],[data-report-risk]').count(), 0, label);
            assert.ok(!(await profile.innerText()).includes(report.registries[0].label), label);
            if (width <= 768 || role === 'observer')
              assert.equal(await diligence.locator('[data-fa="profile-diligence-request"]').count(), 0, label);
            assert.deepEqual(problems, [], label);
            access.push({ locale, width, role, card, access: 'summary' });
            await page.close();
            continue;
          }
          await open.click();
        }
        await page.evaluate(() => document.fonts.ready);
        for (const tab of ['overview', 'registries', 'taxes', 'contracts']) {
          await page.locator('[data-report-tab="' + tab + '"]').click();
          const panel = page.locator('[data-panel-kind="diligence-report"]');
          await panel.locator('[data-report-page="' + tab + '"]:visible').waitFor();
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
          const geometry = await panel.evaluate((el) => {
            const rect = (n) => {
              const b = n.getBoundingClientRect();
              return [b.x, b.y, b.width, b.height].map((v) => Math.round(v * 10) / 10);
            };
            return {
              dialog: rect(el),
              rail: rect(el.querySelector('.adata-rail')),
              tabs: rect(el.querySelector('[role="tablist"]')),
              viewport: innerWidth,
              document: document.documentElement.scrollWidth,
              scroll: el.scrollWidth,
              client: el.clientWidth,
            };
          });
          if (geometry.document > width || geometry.scroll > geometry.client + 1)
            throw Error('Unexpected horizontal overflow: ' + JSON.stringify(geometry));
          if (side === 'candidate' && tab === 'registries')
            await panel.getByText(report.registries[0].label, { exact: true }).waitFor();
          if (capture) {
            const file = [locale, width, tab, side, role].filter(Boolean).join('-') + '.png';
            await panel.screenshot({ path: path.join(out, file), animations: 'disabled' });
            results.push({ locale, width, tab, side, role, file, ...geometry });
          }
        }
        assert.deepEqual(problems, [], label);
        if (role) access.push({ locale, width, role, card, access: 'report', tabs: 4 });
        await page.close();
      }
      await ctx.close();
    }
} finally {
  await browser.close();
}
await fs.writeFile(path.join(out, 'geometry.json'), JSON.stringify(results, null, 2));
await fs.writeFile(path.join(out, 'access.json'), JSON.stringify(access, null, 2));
await fs.writeFile(path.join(out, 'profile-editions.json'), JSON.stringify(editionViews, null, 2));
const pairs = results
  .filter((x) => x.side === 'candidate')
  .map((candidate) => {
    const reference = results.find((r) => r.side === 'reference' && r.locale === candidate.locale &&
      r.width === candidate.width && r.tab === candidate.tab);
    assert.ok(reference, 'Missing reference for ' + candidate.file);
    // The report bodies intentionally differ; compare the shared frame, toolbar and tab navigation.
    for (const part of ['dialog', 'rail', 'tabs']) {
      assert.ok(candidate[part].every((v, i) => Math.abs(v - reference[part][i]) <= 1),
        candidate.file + ': ' + part + ' differs from the reference by more than one CSS pixel');
    }
    return [reference, candidate];
  });
await fs.writeFile(
  path.join(out, 'index.html'),
  '<!doctype html><html lang="ru"><meta charset="utf-8"><title>OP-03 · Due Diligence</title><style>body{font:16px system-ui;background:#f7f9fb;color:#17303e;margin:2rem}article{display:flex;align-items:flex-start;gap:1rem}figure{margin:0;max-width:48%}img{max-width:100%;height:auto}figcaption{margin:.6rem 0}</style><h1>OP-03 · Due Diligence</h1><p>Пар: ' + pairs.length + '. Четыре вкладки, три языка, ширины 375, 768 и 1440 пикселей. Слева эталон; справа — портал на локальных синтетических ответах. Сведения о физических лицах и санкциях не имитируются.</p>' +
    pairs
      .map(
        ([a, b]) =>
          '<h2>' +
          a.locale +
          ' · ' +
          a.width +
          ' · ' +
          a.tab + ' · ' + b.role +
          '</h2><article>' +
          [
            [a, 'Прототип'],
            [b, 'Портал'],
          ]
            .map(
              ([x, l]) =>
                '<figure><figcaption>' +
                l +
                '</figcaption><img loading="lazy" src="' +
                x.file +
                '" alt="' +
                l +
                '"></figure>',
            )
            .join('') +
          '</article>',
      )
      .join(''),
);
console.log(pairs.length + ' screenshot pairs; ' + access.length + ' role/card checks; no page/dialog horizontal overflow');
