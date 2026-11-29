// Render the original director audit and the real route against one synthetic event. No network outside these two intercepted origins.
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
  'js/locales/admin.js',
  'js/ui.js',
  'js/mobile.js',
  'js/mobile-cards.js',
  'audit-reference.js',
];
const body = await fs.readFile(path.join(ref, 'js/roles/director.js'), 'utf8');
const end = body.indexOf('  function directorSummary()');
if (end < 0 || !body.slice(0, end).includes('data-audit-metadata')) throw Error('Design function changed');
const internalUI = body.slice(0, end) + ';window.originalAudit={render:renderAudit,detail:details};})();';
const id = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const eventId = id(1),
  actorName = 'Fixture Director',
  companyName = 'Fixture IMBC',
  instant = '2026-11-01T09:30:00Z';
const entry = {
  id: eventId,
  at: instant,
  action: 'lps.edit',
  category: 'localization',
  result: 'success',
  actor: {
    userId: id(2),
    organizationId: id(3),
    name: actorName,
    organizationName: companyName,
    role: 'director',
    identitySource: 'event',
  },
  object: { type: 'lps_entry', id: id(4) },
};
const sourceData = {
  companies: [],
  operations: { requests: [], notes: [], visits: [], coop: {} },
  audit: [
    {
      id: eventId,
      occurredAt: instant,
      actor: { id: id(2), role: 'director', name: actorName, organization: companyName },
      action: 'lpsStatusChanged',
      result: 'success',
      target: { type: 'localization', nameKey: 'entity.localization', id: id(4) },
      diff: { before: { potential: 'low' }, after: { potential: 'high' } },
      ip: '',
      session: '',
    },
  ],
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
  const base = '/api/v1/audit/director/events';
  return {
    '/api/auth/me': {
      user: {
        id: id(2),
        email: 'audit@fixture.local',
        fullName: actorName,
        role,
        organizationType: 'imbc',
        organizationId: id(3),
        locale,
      },
      gates: { mfa: true, responsibility: true },
      homePath: '/dashboard',
    },
    [base]: {
      items: [entry],
      total: 1,
      offset: 0,
      limit: width === 375 ? 10 : 20,
      facets: { roles: ['director'], actions: ['lps.edit'], categories: ['localization'], results: ['success'] },
      summary: { entries: 1, success: 1, failed: 0, denied: 0, users: 1, organizations: 1 },
    },
    [base + '/' + eventId]: { ...entry, changes: [{ field: 'potential', before: 'low', after: 'high' }] },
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
  for (const role of ['director'])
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
          if (file === 'audit-reference.js')
            return r.fulfill({ contentType: 'application/javascript', body: internalUI });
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
                createRoleUI: () => window.UI,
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
          UI.state.view = 'audit';
          document.querySelector('#view-final').innerHTML = window.originalAudit.render();
          I18N.observe(document.body);
          I18N.localize(document.body);
        }, role);
        await candidate.goto(origin + '/admin/audit');
        await candidate.getByText(actorName, { exact: true }).last().waitFor();
        for (const [p, kind] of [
          [proto, 'reference'],
          [candidate, 'candidate'],
        ]) {
          await image(p, role, lang, width, kind, 'list', '[data-screen="GD-audit"]');
          await image(p, role, lang, width, kind, 'summary', '[data-screen="GD-audit"] .overview-kpi-grid');
          if (kind === 'reference')
            await p.evaluate((id) => {
              window.originalAudit.detail(id);
              I18N.localize(document.body);
            }, eventId);
          else await p.locator('[data-fa="director-audit-detail"],[data-card-key]').first().click();
          await p
            .locator('[data-panel-kind="director-audit-detail"] [data-audit-metadata]')
            .getByText(actorName, { exact: true })
            .waitFor();
          if (kind === 'candidate' && (await p.locator('[data-audit-json], [data-audit-metadata] pre').count()))
            throw Error('Unexpected unfiltered detail');
          await image(p, role, lang, width, kind, 'detail', '[data-panel-kind="director-audit-detail"]');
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
  '<!DOCTYPE html><meta charset=utf-8><title>B · Аудит</title><style>body{font:16px system-ui;margin:24px}article{display:flex;gap:1rem}figure{margin:0;max-width:48%}img{max-width:100%}</style><h1>Журнал генерального директора</h1><p>Одинаковые синтетические данные в исходном HTML и рабочей сборке React. Карточка показывает только проверенные изменения; IP, сессия и сырой JSON не переносятся.</p>' +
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
