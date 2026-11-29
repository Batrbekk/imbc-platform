// OP-03 / IMBC-09: offline renderer. The reference allowlist never includes prototype datasets.
import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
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
const me = {
  user: {
    id: id(10),
    organizationId: id(11),
    role: 'expert',
    organizationType: 'imbc',
    fullName: 'QA Specialist',
    email: 'specialist@qa.local',
    locale: 'ru',
  },
  gates: { mfa: true, responsibility: true },
  homePath: '/dashboard',
};
const meta = { id: r, checkedAt: date },
  report = {
    ...meta,
    risk: 'amber',
    overview: { companyName, bin: company.bin, taxRegime: null },
    registries: [{ code: 'company_enterprise.01', label: 'QA public register', mark: 'no_answer' }],
    taxPayments: [{ year: 2025, tax: '1200', payroll: '500', total: '1700' }],
    contracts: { count: '0', total: '0' },
  };
const view = {
  profileId: p,
  checkedAt: date,
  enhanced: true,
  access: 'report',
  reports: [meta],
  report,
  canRequest: false,
  request: null,
  publication: { canPublish: false, sourceVersion: null },
};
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
const results = [],
  browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  for (const locale of ['kk', 'ru', 'en'])
    for (const width of [375, 1440]) {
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
      await ctx.route('**/*', async (route) => {
        const u = new URL(route.request().url()),
          f = u.pathname.slice(1);
        if (route.request().method() !== 'GET' || f.includes('..') || /(^|\/)data[^/]*\.js$/.test(f))
          return route.abort();
        if (u.origin === R) {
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
        if (u.origin !== C) return route.abort();
        if (f.startsWith('api/')) {
          const value =
            f === 'api/auth/me'
              ? { ...me, user: { ...me.user, locale } }
              : f === 'api/v1/catalog/companies/' + p
                ? company
                : f === 'api/v1/profiles/' + p + '/portal-diligence'
                  ? view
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
      for (const side of ['reference', 'candidate']) {
        const page = await ctx.newPage();
        page.setDefaultTimeout(7000);
        page.on('pageerror', (e) => console.error(side, e.message));
        await page.goto(side === 'reference' ? R + '/ref' : C + '/companies/' + p);
        if (side === 'reference') await page.evaluate((c) => window.renderReport(c), referenceCompany);
        else await page.locator('[data-fa="profile-diligence-report"]').click();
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
          const file = [locale, width, tab, side].join('-') + '.png';
          await panel.screenshot({ path: path.join(out, file), animations: 'disabled' });
          results.push({ locale, width, tab, side, file, ...geometry });
        }
        await page.close();
      }
      await ctx.close();
    }
} finally {
  await browser.close();
}
await fs.writeFile(path.join(out, 'geometry.json'), JSON.stringify(results, null, 2));
const pairs = results
  .filter((x) => x.side === 'reference')
  .map((a) => [
    a,
    results.find((b) => b.locale === a.locale && b.width === a.width && b.tab === a.tab && b.side === 'candidate'),
  ]);
await fs.writeFile(
  path.join(out, 'index.html'),
  '<!doctype html><html lang="ru"><meta charset="utf-8"><title>OP-03 · Due Diligence</title><style>body{font:16px system-ui;background:#f7f9fb;color:#17303e;margin:2rem}article{display:flex;align-items:flex-start;gap:1rem}figure{margin:0;max-width:48%}img{max-width:100%;height:auto}figcaption{margin:.6rem 0}</style><h1>OP-03 · Due Diligence</h1><p>24 пары, четыре вкладки, три языка, две ширины. Слева оригинальные функции утверждённого HTML; справа — production bundle на локальных синтетических ответах. Отличия данных намеренны: клиент не присваивает индекс, отсутствующие суммы, сведения о физических лицах или санкциях.</p>' +
    pairs
      .map(
        ([a, b]) =>
          '<h2>' +
          a.locale +
          ' · ' +
          a.width +
          ' · ' +
          a.tab +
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
console.log(pairs.length + ' screenshot pairs; no page/dialog horizontal overflow');
