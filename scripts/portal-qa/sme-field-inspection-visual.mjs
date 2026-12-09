// Compare the allowlisted original SME renderer to the built app. Every API response is a local synthetic fixture.
import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
const [out, dist, mode = 'inspection'] = process.argv.slice(2),
  ref = path.resolve('design-reference/imbc-portal');
if (!out || !dist || !path.isAbsolute(out) || !path.isAbsolute(dist) || (await fs.readdir(out)).length)
  throw Error('Pass an empty absolute output directory and a built web directory');
if (!['inspection','planned','agar'].includes(mode)) throw Error('Select inspection, planned or agar');
const isAgar = mode === 'agar',isPlanned=mode==='planned',
  type = isAgar ? 'agar_assessment' : 'site_inspection';
const R = 'http://127.0.0.1:48331',
  C = 'http://127.0.0.1:48332',
  uid = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const referenceJS =
  'window.drawField=()=>{const F=window.FinalUI;F.role="sme";RBAC.activate("sme");F.state.view="review";document.getElementById("view-final").innerHTML=SmeFieldReview.render(F,{type:window.fixtureTask.type,companyId:"x",task:window.independentVisit?null:window.fixtureTask});I18N.localize(document.body);};';
const scripts = ['js/rbac.js', 'js/i18n.js', 'js/ui.js', 'js/sme-field-review.js', 'render-reference.js'];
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

const profileId = uid(3),
  requestId = uid(4),
  route = isPlanned?'/imbc/profiles/'+profileId+'/inspections/new':(isAgar ? '/reviews/agar-assessment/' : '/reviews/site-inspection/') + profileId + '/' + requestId;
const site = { siteId: uid(5), revisionId: uid(6), address: 'North workshop', city: null },
  company = 'Factory Z',
  bin = '000000000000',
  at = '2026-11-01T12:00:00Z';
const task = {
  id: requestId,
  profileId,
  kind: type,
  company,
  bin,
  createdAt: at,
  owner: { id: uid(1), name: 'Field expert' },
  status: 'in_progress',
  revision: '1',
  threadId: null,
  productId: isAgar ? uid(10) : null,
  closedAt: null,
};
const results = [],
  browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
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
      const apiCalls = [];
      await ctx.addInitScript(
        ({ R, locale, site, company, bin, at, type, productId,isPlanned }) => {
          if (location.origin !== R) return;
          localStorage.setItem('imbc-portal-language', locale);
          window.independentVisit=isPlanned;
          window.fixtureTask = {
            id: 't',
            type,
            productId,
            companyId: 'x',
            sourceCreatedAt: at,
            createdAt: at,
            siteId: site.siteId,
          };
          window.IMBC_DATA = {
            reference: { ALL_REGIONS: [] },
            context: {},
            companies: [],
            agarProjects: [],
            manufacturer: { standards: [{ id: productId, group: 'G', files: { STR: { name: 'Synthetic STR' } } }] },
          };
          window.AppShell = {
            get activeUI() {
              return window.FinalUI;
            },
          };
          window.IMBCAuth = { account: () => ({ id: 'sme', name: 'Field expert', organization: '' }) };
          window.ManufacturerReview = {
            get: () => ({ approved: { general: { sites: [{ id: site.siteId, address: site.address },...(isPlanned?[{id:'second',address:'South workshop'}]:[])] } } }),
          };
          window.SmeRecords = {
            company: () => ({
              id: 'x',
              name: company,
              bin,
              products: [
                { id: productId, group: 'G', name: 'Pump 15', tnved: '001230', kpved: '28.13', siteId: site.siteId },
              ],
            }),
            state: { reviewEvents: [] },
          };
          window.SmeTasks = { canWork: () => true };
        },
        { R, locale, site, company, bin, at, type, productId: task.productId,isPlanned },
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
          apiCalls.push({ p, method });
          if (
            isAgar &&
            method === 'POST' &&
            p === 'api/v1/staff/technical-requirements/' + uid(12) + '/documents/' + uid(13) + '/page'
          ) {
            const req = r.request().postDataJSON();
            if (req.expectedAccountId !== uid(1) || req.expectedOrganizationId !== uid(2) || req.page !== 1)
              throw Error('Unbound STR read');
            const bytes = Buffer.from(
              'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aKZkAAAAASUVORK5CYII=',
              'base64',
            );
            return r.fulfill({
              headers: {
                'Content-type': 'image/png',
                'Content-Length': String(bytes.length),
                'x-imbc-page-count': '1',
              },
              body: bytes,
            });
          }
          if (method !== 'GET') throw Error('Unexpected mutation');
          const role = 'expert',
            me = {
              user: {
                id: uid(1),
                organizationId: uid(2),
                role,
                organizationType: 'imbc',
                locale,
                fullName: 'Field expert',
                email: 'case@synthetic.local',
              },
              gates: { mfa: true, responsibility: true },
              homePath: '/imbc/overview',
            };
          const val =
            p === 'api/auth/me'
              ? me
              : isPlanned&&p==='api/v1/profiles/'+profileId+'/site-surveys/planned'?{profileId,companyName:company,bin,sites:[site,{...site,siteId:uid(21),address:'South workshop'}]}
              : p === 'api/v1/sme/tasks/' + type + '/' + requestId
                ? { task, history: [], surveyResults: [] }
                : isAgar && p === 'api/v1/profiles/' + profileId + '/agar-cdp/' + requestId + '/assessment'
                  ? {
                      profileId,
                      recordId: requestId,
                      expectedUpdatedAt: '2026-11-01T12:00:00.000000Z',
                      product: {
                        id: uid(10),
                        productLineId: uid(11),
                        nameEn: 'Pump 15',
                        nameRu: 'Pump 15',
                        tnVed: '001230',
                        kpved: ['28.13'],
                        site: site.address,
                        current: true,
                      },
                      str: { productId: uid(12), documentId: uid(13), label: 'Synthetic STR' },
                      decision: null,
                    }
                  : p === 'api/v1/profiles/' + profileId + '/site-surveys/requests/' + requestId + '/field'
                    ? { profileId, requestId, sites: [site], requestedSite: site, resultSite: null, result: null }
                    : { items: [], total: 0, offset: 0, limit: 10 };
          return r.fulfill({ json: val });
        }
        return p.startsWith('assets/') || p.startsWith('fonts/') || /\.(woff2?|svg)$/.test(p)
          ? send(r, path.join(dist, p))
          : send(r, path.join(dist, 'index.html'));
      });

      const pair = { role: 'expert', locale, width };
      for (const side of ['candidate', 'reference']) {
        const page = await ctx.newPage();
        page.on('pageerror', (e) => console.error(side, e.message));
        page.setDefaultTimeout(8000);
        await page.goto(side === 'reference' ? R + '/index.html' : C + route);
        if (side === 'reference') await page.evaluate(() => window.drawField());
        const root = page.locator(
          isAgar ? '[data-screen="SME-AGAR-ASSESSMENT"]' : '[data-screen="SME-SITE-INSPECTION"]',
        );
        if(isPlanned)await root.locator('.field-review-card-head').first().waitFor();else await root.getByText(site.address, { exact: true }).first().waitFor();
        await page.evaluate(() => document.fonts.ready);
        const geometry = await root.evaluate((f) => {
          const rect = (x) => {
            const b = x.getBoundingClientRect();
            return { width: b.width, height: b.height, x: b.x, y: b.y + scrollY };
          };
          return {
            documentWidth: document.documentElement.scrollWidth,
            page: rect(f),
            parts: Object.fromEntries(
              [
                '.field-review-nav',
                '.field-review-str',
                '.page-header',
                '.field-review-card-head',
                '.field-review-request',
                '.field-review-validity',
                '.field-review-pair',
                '.field-review-upload-box',
                '.field-review-callout',
                '.field-review-form footer',
                '.field-review-properties',
              ]
                .map((s) => [s, f.querySelector(s)])
                .filter(([, x]) => x)
                .map(([s, x]) => [s, rect(x)]),
            ),
          };
        });
        if (geometry.documentWidth > width)
          throw Error('horizontal overflow ' + locale + ' ' + width + ' ' + geometry.documentWidth);
        const file = side + '-expert-' + locale + '-' + width + '.png';
        await page.screenshot({ path: path.join(out, file), fullPage: true, animations: 'disabled' });
        pair[side] = { geometry, file };
        if (side === 'candidate') {
          const form = root.locator('form'),
            fileInput = root.locator('input[type=file]');
          if (width <= 768) {
            if ((await form.count()) || (await fileInput.count())) throw Error('Mobile editing exposed');
            await page.setViewportSize({ width: 1024, height: 768 });
          }
          await form.waitFor();
          if(isPlanned){
            if(await root.locator('.field-review-request').count())throw Error('An unrequested visit received a request');
            await root.locator('#inspection-site').click();await page.getByRole('option',{name:'South workshop'}).click();
          }
          if ((await fileInput.getAttribute('accept')) !== '.pdf,application/pdf')
            throw Error('wrong attachment types');
          if (isAgar) {
            await root.locator('#fr-plan').fill('Synthetic action plan');
            await root.locator('#fr-status').click();
            await page.locator('[role=option][data-fv*="recommendations_issued"]').click();
            await root.locator('footer [type=submit]').click();
            await root.getByRole('alert').waitFor();
            await root.locator('.field-review-str button').click();
            await page.getByRole('dialog').waitFor();
            await page.getByRole('dialog').locator('img').first().waitFor();
            if (
              !apiCalls.some(
                (x) => x.p === 'api/v1/staff/technical-requirements/' + uid(12) + '/documents/' + uid(13) + '/page',
              )
            )
              throw Error('Wrong STR document');
            await page.keyboard.press('Escape');
            await page.getByRole('dialog').waitFor({ state: 'hidden' });
          } else {
            await root.locator('#fr-visit').fill('2026-11-22');
            await root.locator('#fr-result').click();
            await page.locator('[role=option][data-fv*="no"]').click();
            const submit = root.getByRole('button', { name: await root.locator('footer [type=submit]').innerText() });
            if (!(await submit.isEnabled())) throw Error('No negative result without PDF');
            await root.locator('#fr-result').click();
            await page.locator('[role=option][data-fv*="yes"]').click();
            await submit.click();
            await root.getByRole('alert').waitFor();
            if (apiCalls.some((x) => x.method !== 'GET')) throw Error('Unsigned result was sent');
          }
          await page.setViewportSize({ width: 375, height: 830 });
          await form.waitFor({ state: 'detached' });
          if (await fileInput.count()) throw Error('rotation left upload mounted');
          await page.setViewportSize({ width: 1200, height: 850 });
          await form.waitFor();
          if (
            (await root.locator(isAgar ? '#fr-plan' : '#fr-visit').inputValue()) !==
            // DatePicker renders the persisted ISO date as dd.MM.yyyy after blur/remount.
            (isAgar ? 'Synthetic action plan' : '22.11.2026')
          )
            throw Error('rotation lost draft');
          const back = root.locator('.field-review-nav a');
          if ((await back.getAttribute('href')) !== (isPlanned?'/companies/'+profileId+'?tab=history':'/reviews?tab=mine')) throw Error('Return scope lost');
          if(isPlanned&&!((await root.locator('#inspection-site').innerText()).includes('South workshop')))throw Error('Selected site changed on rotation');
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
