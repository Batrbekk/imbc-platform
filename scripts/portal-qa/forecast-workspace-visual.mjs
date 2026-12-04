// Original read-only forecast renderer and built React routes; all API calls use local synthetic data.
import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
const [out, dist] = process.argv.slice(2),
  ref = path.resolve('design-reference/imbc-portal');
if (!out || !dist || !path.isAbsolute(out) || !path.isAbsolute(dist) || (await fs.readdir(out)).length)
  throw Error('An empty absolute output directory and a built web directory are required');
const R = 'http://127.0.0.1:48331',
  C = 'http://127.0.0.1:48332',
  uid = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const raw = await fs.readFile(ref + '/js/shared-views.js', 'utf8'),
  begin = raw.indexOf('const forecastViews ='),
  end = raw.indexOf('function createForecastPdfViewer(', begin);
if (begin < 0 || end < begin) throw Error('Source bounds');
const block = raw.slice(begin, end);
const referenceJS =
  '(()=>{const createForecastPdfViewer=()=>()=>{};' +
  block +
  ';window.drawForecast=()=>{const F=window.FinalUI;F.role=window.fixtureRole;RBAC.activate(F.role);RBAC.setManufacturerPublished(true);F.state.view="forecast";document.getElementById("view-final").innerHTML=renderForecast(F);I18N.localize(document.body);};})();';
const scripts = ['js/rbac.js', 'js/i18n.js', 'js/ui.js', 'render-reference.js'];
const css = [...(await fs.readFile(ref + '/index.html', 'utf8')).matchAll(/<link\b[^>]*rel="stylesheet"[^>]*>/g)]
  .map((m) => m[0])
  .join('\n');
const mime = {
  js: 'application/javascript',
  css: 'text/css',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  svg: 'image/svg+xml',
  html: 'text/html',
  woff: 'font/woff',
};
async function send(r, p) {
  try {
    return await r.fulfill({
      contentType: mime[p.split('.').at(-1)] || 'application/octet-stream',
      body: await fs.readFile(p),
    });
  } catch {
    return r.abort();
  }
}
const edition = { id: uid(8), horizonEndYear: 2031, publishedAt: '2026-11-25T09:00:00.000Z' };
const values = Array.from({ length: 12 }, (_, i) => ({
  id: uid(20 + i),
  sourceGroup: i % 2 ? 'Beta' : 'Alpha',
  groups: [],
  commodity: { id: uid(9), name: 'Module' },
  subcommodity: { id: uid(10), name: 'Module ' + String(i + 1).padStart(2, '0') },
  unit: { id: uid(11), name: 'kg' },
  tnVedCode: '0012345600',
  kpvedName: 'Metal products',
  kpvedCode: '25.99',
  totalQuantity: String(30 - i),
  hasApprovedManufacturerClassification: false,
  description: 'Reference reading ' + String(i + 1),
}));
const rr = values.map((x, i) => ({
  uploaded: true,
  sourceRow: i + 1,
  Commodity_group: x.sourceGroup,
  Commodity_name: x.commodity.name,
  Sub_commodity_name: x.subcommodity.name,
  Full_Description: x.description,
  KPVED_code: x.kpvedCode,
  KPVED_name: x.kpvedName,
  TNVED_code: x.tnVedCode,
  Total_Estimated_until_2031: Number(x.totalQuantity),
  Unit_of_Measure: x.unit.name,
}));
const results = [],
  browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  for (const role of ['manufacturer', 'expert'])
    for (const locale of ['en', 'ru', 'kk'])
      for (const width of [375, 768, 1440]) {
        const ctx = await browser.newContext({
          locale,
          timezoneId: 'Asia/Almaty',
          viewport: { width, height: width > 768 ? 900 : 830 },
          deviceScaleFactor: 1,
          reducedMotion: 'reduce',
          serviceWorkers: 'block',
        });
        await ctx.addCookies([{ name: 'NEXT_LOCALE', value: locale, url: C }]);
        const referenceRole = role === 'expert' ? 'sme' : 'manufacturer',
          apiCalls = [];
        await ctx.addInitScript(
          ({ R, role, lg, rows }) => {
            if (location.origin !== R) return;
            localStorage.setItem('imbc-portal-language', lg);
            window.fixtureRole = role;
            window.IMBC_DATA = { forecast: { rows, documents: {} }, context: {}, companies: [] };
            window.AppShell = {
              get activeUI() {
                return window.FinalUI;
              },
            };
            window.IMBCAuth = { account: () => ({ name: 'QA', organization: '' }) };
            window.SmeRecords = { forecastPublishedAt: '2026-11-25' };
          },
          { R, role: referenceRole, lg: locale, rows: rr },
        );
        await ctx.route('**/*', async (r) => {
          const u = new URL(r.request().url()),
            p = u.pathname.slice(1);
          if (p.includes('..') || /^js\/data/.test(p)) return r.abort();
          if (u.origin === R) {
            if (p === 'render-reference.js')
              return r.fulfill({ contentType: 'application/javascript', body: referenceJS });
            if (p === 'index.html')
              return r.fulfill({
                contentType: 'text/html',
                body:
                  '<!doctype html><html lang="' +
                  locale +
                  '"><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta charset="utf-8">' +
                  css +
                  '</head><body><main class="shell-content flex-1 w-full max-w-[1440px] mx-auto px-4 sm:px-8 py-6" id="main-content"><section id="view-final"></section></main><div id="final-overlay"></div><div id="final-popover"></div><div id="final-toast"></div>' +
                  scripts.map((x) => '<script src="/' + x + '"></script>').join('') +
                  '</body></html>',
              });
            return scripts.includes(p) || /^(styles|assets|vendor)\/[\w./@+-]+\.(css|woff2?|ttf)$/.test(p)
              ? send(r, path.join(ref, p))
              : r.abort();
          }
          if (u.origin !== C) return r.abort();
          if (p.startsWith('api/')) {
            const method = r.request().method();
            apiCalls.push({ p, method, q: Object.fromEntries(u.searchParams) });
            const org = role === 'expert' ? 'imbc' : 'manufacturer',
              homePath = role === 'expert' ? '/imbc/overview' : '/manufacturer/overview';
            const me = {
              user: {
                id: uid(1),
                organizationId: uid(2),
                role,
                organizationType: org,
                locale,
                fullName: 'QA',
                email: 'anonymous@fixture.local',
              },
              gates: { mfa: true, responsibility: true },
              homePath,
            };
            let val;
            if (p === 'api/auth/me') val = me;
            else if (p.endsWith('workspace-values')) val = { items: ['Alpha', 'Beta'], total: 2, offset: 0, limit: 30 };
            else if (p.endsWith('/forecast')) {
              if (
                u.searchParams.get('expectedAccountId') !== uid(1) ||
                u.searchParams.get('expectedOrganizationId') !== uid(2)
              )
                throw Error('missing expected actor');
              let data = [...values].filter(
                (x) =>
                  !u.searchParams.has('sourceGroups') || u.searchParams.getAll('sourceGroups').includes(x.sourceGroup),
              );
              if (u.searchParams.get('sort') === 'quantity')
                data.sort(
                  (a, b) =>
                    (Number(a.totalQuantity) - Number(b.totalQuantity)) *
                    (u.searchParams.get('direction') === 'asc' ? 1 : -1),
                );
              const offset = Number(u.searchParams.get('offset')),
                limit = Number(u.searchParams.get('size'));
              if (offset && u.searchParams.get('editionId') !== edition.id) throw Error('unbound page');
              val = { edition, total: data.length, items: data.slice(offset, offset + limit), offset, limit };
            } else val = { items: [], total: 0, offset: 0, limit: 10 };
            return r.fulfill({ json: val });
          }
          return p.startsWith('assets/') || p.startsWith('fonts/') || /\.(woff2?|svg)$/.test(p)
            ? send(r, path.join(dist, p))
            : send(r, path.join(dist, 'index.html'));
        });
        const pair = { role, locale, width };
        for (const side of ['candidate', 'reference']) {
          const page = await ctx.newPage();
          page.on('pageerror', (e) => console.error(side, e.message));
          page.setDefaultTimeout(8000);
          await page.goto(
            side === 'reference'
              ? R + '/index.html'
              : C + (role === 'expert' ? '/imbc/forecast' : '/manufacturer/forecast'),
          );
          if (side === 'reference') await page.evaluate(() => window.drawForecast());
          const forecast = page.locator('.forecast-page');
          await forecast
            .locator(width <= 768 ? '.forecast-cards > li' : '.forecast-table tbody tr')
            .first()
            .waitFor();
          await page.evaluate(() => document.fonts.ready);
          const row = forecast.locator(width <= 768 ? '.forecast-cards > li' : '.forecast-table tbody tr').first();
          if ((await row.count()) !== 1 || !(await row.innerText()).includes('Module 01'))
            throw Error('missing first row');
          const geometry = await forecast.evaluate((f) => {
            const rect = (x) => {
              const b = x.getBoundingClientRect();
              return { width: b.width, height: b.height, x: b.x, y: b.y + scrollY };
            };
            return {
              documentWidth: document.documentElement.scrollWidth,
              page: rect(f),
              parts: Object.fromEntries(
                [
                  '.page-header',
                  '.forecast-filter-bar',
                  '.forecast-results',
                  '.forecast-table',
                  '.forecast-table tbody tr',
                  '.mfr-dev-table-head',
                  '.forecast-cards li',
                  '.forecast-cards li dl',
                  '.forecast-cards li dt',
                ]
                  .map((s) => [s, f.querySelector(s)])
                  .filter(([, x]) => x)
                  .map(([s, x]) => [s, rect(x)]),
              ),
            };
          });
          if (geometry.documentWidth > width)
            throw Error('horizontal overflow ' + role + ' ' + locale + ' ' + width + ' ' + geometry.documentWidth);
          const f = side + '-' + role + '-' + locale + '-' + width + '.png';
          await page.screenshot({ path: path.join(out, f), fullPage: true, animations: 'disabled' });
          pair[side] = { geometry, file: f };
          if (side === 'candidate') {
            if (width > 768) {
              await forecast.locator('thead th[data-column="Total_Estimated_until_2031"]').getByRole('button').click();
              await forecast.locator('thead th[aria-sort="ascending"]').waitFor();
              const first = forecast.locator('tbody tr').first();
              if (!(await first.innerText()).includes('Module 12')) throw Error('full sort');
              await first.locator('.forecast-open').click();
            } else await row.locator('h3 button').click();
            const detail = page.getByRole('dialog');
            await detail.waitFor();
            if (!(await detail.innerText()).includes('0012345600') || (await detail.locator('a[download]').count()))
              throw Error('incorrect details');
            const close = detail.locator('[data-fa="close-panel"]').first();
            if (await close.count()) await close.click();
            else await page.keyboard.press('Escape');
            await detail.waitFor({ state: 'hidden' });
            await forecast.locator('[data-fa="page"][data-fv="forecast|1"]').click();
            await forecast.locator('[data-fa="page"][data-fv="forecast|1"]:disabled').waitFor();
            if (!apiCalls.some((x) => x.q.offset === '10' && x.q.editionId === edition.id))
              throw Error('next page not bound');
            await forecast.locator('[data-fa="forecast-filter"][data-fv="source"]').click();
            await page.getByRole('checkbox', { name: 'Alpha' }).check();
            await page.locator('[data-fa="close-menu"]').click();
            await forecast.locator('.selected-chip').first().waitFor();
            if (!apiCalls.some((x) => x.q.sourceGroups === 'Alpha')) throw Error('filter not applied');
            if (apiCalls.some((x) => x.method !== 'GET')) throw Error('unexpected write');
          }
          await page.close();
        }
        results.push(pair);
        await fs.writeFile(path.join(out, 'geometry.json'), JSON.stringify(results, null, 2));
        await ctx.close();
      }
} finally {
  await browser.close();
}
