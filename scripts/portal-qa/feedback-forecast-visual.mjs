// Original read-only forecast renderer and built React routes; all API calls use local synthetic data.
import { checkDownload, fixturePdf } from './feedback-release-checks.mjs';
const release = process.argv.includes('--release');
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
// Exercise the original account-menu renderer, using the same signed-in fixture as the local header.
const shell = await fs.readFile(path.join(ref, 'js/app.js'), 'utf8');
function sliceShell(from,to) {
  const a=shell.indexOf(from), b=shell.indexOf(to,a+from.length);
  if(a<0||b<=a)throw Error('Shell renderer changed');return shell.slice(a,b);
}
const renderAccount=sliceShell("I18N.register('shell'",'  const languages =')+
  'window.drawAccount=()=>{const t=k=>I18N.t("shell."+k),byId=k=>document.getElementById(k),name="QA",role="manufacturer",user={email:"anonymous@fixture.local"},context="",label=name;'+
  sliceShell('function shellOption(','  function roleOptions(')+
  sliceShell("byId('account-menu').innerHTML =", '    document.body.dataset.role')+
  '};';
const referenceJS = renderAccount +
  '(()=>{const createForecastPdfViewer=()=>()=>{};' +
  block +
  ';window.drawForecast=()=>{const F=window.FinalUI;F.role=window.fixtureRole;RBAC.activate(F.role);RBAC.setManufacturerPublished(true);F.state.view=F.role==="admin"?"content":"forecast";document.getElementById("view-final").innerHTML=renderForecast(F);I18N.localize(document.body);};})();';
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
  for (const role of release ? ['manufacturer'] : ['manufacturer', 'expert','administrator'])
    for (const locale of release ? ['en'] : ['en', 'ru', 'kk'])
      for (const width of release ? [1152,1440] : [1152, 1440, 1280, 390, 360]) {
        const ctx = await browser.newContext({
          locale,
          timezoneId: 'Asia/Almaty',
          viewport: { width, height: width > 768 ? 900 : 830 },
          deviceScaleFactor: 1,
          reducedMotion: 'reduce',
          serviceWorkers: 'block',
        });
        await ctx.addCookies([{ name: 'NEXT_LOCALE', value: locale, url: C }]);
        const referenceRole = role === 'expert' ? 'sme' : role==='administrator'?'admin':'manufacturer',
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
            const org = role !== 'manufacturer' ? 'imbc' : 'manufacturer',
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
              gates: { mfa: true, responsibility: true },portalForecastDocuments:true,
              homePath,
            };
            let val;
            if (p === 'api/auth/me') val = me;
            else if (release && p.endsWith('/selection.pdf')) {
              const matching = values.filter(row => row.subcommodity.name.includes(u.searchParams.get('q') || ''));
              return r.fulfill({contentType:'application/pdf',body:await fixturePdf(matching.map(row => row.subcommodity.name))});
            } else if (release && p.endsWith('/commodity-documents')) val = {versionId:edition.id,releaseId:uid(20),items:[]};
            else if(p.endsWith('/editions')) val={current:null,items:[],total:0,offset:0,limit:10};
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
              if (release && u.searchParams.has('q')) data=data.filter(row=>row.subcommodity.name.includes(u.searchParams.get('q')));
              if (u.searchParams.get('sort') === 'quantity')
                data.sort(
                  (a, b) =>
                    (Number(a.totalQuantity) - Number(b.totalQuantity)) *
                    (u.searchParams.get('direction') === 'asc' ? 1 : -1),
                );
              const offset = Number(u.searchParams.get('offset')),
                limit = Number(u.searchParams.get('size'));
              if (offset && u.searchParams.get('editionId') !== edition.id) throw Error('unbound page');
              val = { edition, total: data.length, items: data.slice(offset, offset + limit).map(row=>role==='manufacturer'?row:{...row,fpalCode:'F-012'}), offset, limit };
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
              : C + (role==='administrator'?'/admin/content/forecast':role === 'expert' ? '/imbc/forecast' : '/manufacturer/forecast'),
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
          const block=forecast.locator('.forecast-results');
          await block.screenshot({path:path.join(out,f),animations:'disabled'});
          pair[side]={geometry,file:f};
          if(side==='candidate' && width>768) {
            const names=await block.locator('thead th').evaluateAll(h=>h.map(el=>el.dataset.column||'actions'));
            if(names.length!==(role==='manufacturer'?6:11))throw Error('column count '+role+': '+names);
            const scroll=block.locator('.forecast-table-scroll');
            if (role !== 'manufacturer' && width >= 1152) {
              const problems = await scroll.evaluate(el => {
                const cut = [...el.querySelectorAll('thead .sort-header-button > span')]
                  .filter(label => label.scrollWidth > label.clientWidth + 1)
                  .map(label => label.textContent);
                return { overflow: el.scrollWidth - el.clientWidth, cut };
              });
              if (problems.overflow > 1 || problems.cut.length)
                throw Error('Forecast columns do not fit: ' + [role, locale, width, JSON.stringify(problems)].join(' '));
            }
            await scroll.evaluate(el=>el.scrollLeft=el.scrollWidth);
            await block.screenshot({path:path.join(out,'right-'+f),animations:'disabled'});
          }
          if (release && side === 'candidate') pair.download=await checkDownload(page,apiCalls,out,width);
          if(width===1152) {
            if(side==='reference') {
              await page.evaluate(()=>{const ui=window.FinalUI;ui.refresh=window.drawForecast;ui.actions['forecast-filters']();});
            } else await forecast.locator('.forecast-more').click();
            const filters=forecast.locator('.forecast-filters');
            await filters.locator('.forecast-more[aria-expanded=true]').waitFor();
            await filters.screenshot({path:path.join(out,'expanded-'+f),animations:'disabled'});
          }
          if(role==='manufacturer' && width===1152) {
            if(side==='reference') await page.evaluate(()=>{
              const anchor=document.createElement('div');
              anchor.className='shell-account-control';
              anchor.style.cssText='position:fixed;right:32px;top:60px';
              anchor.innerHTML='<div id="account-menu" class="shell-menu"></div>';
              document.body.append(anchor);window.drawAccount();
            });
            else await page.locator('#shell-account-btn').click();
            const account=page.locator('#account-menu:visible');
            await account.locator('[data-shell-action=profile]').waitFor();
            if(side==='candidate'){
              const left=action=>account.locator('[data-shell-action="'+action+'"] span').last().evaluate(e=>e.getBoundingClientRect().left);
              if(Math.abs(await left('profile')-await left('settings'))>1)throw Error('Account menu labels are not aligned');
            }
            await account.screenshot({path:path.join(out,'account-'+f),animations:'disabled'});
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
