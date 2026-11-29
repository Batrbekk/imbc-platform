// Compare the shipped account view to the approved ADM-02 function, using only synthetic records and intercepted origins.
import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
const [out, dist] = process.argv.slice(2),
  ref = path.resolve('design-reference/imbc-portal');
if (!out || !dist || !path.isAbsolute(out) || !path.isAbsolute(dist) || (await fs.readdir(out)).length)
  throw Error('Provide an empty absolute output directory and existing web build');
const original = 'http://127.0.0.1:46294',
  origin = 'http://127.0.0.1:46295';
const html = await fs.readFile(path.join(ref, 'index.html'), 'utf8');
const css = [...html.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*>/g)].map((m) => m[0]).join('\n');
const admin = await fs.readFile(path.join(ref, 'js/roles/admin.js'), 'utf8'),
  access = await fs.readFile(path.join(ref, 'js/admin-access.js'), 'utf8');
const end = admin.indexOf('  const targetName ='),
  startTabs = access.indexOf('    const tabs ='),
  endTabs = access.indexOf('    function renderUsers(', startTabs);
if (end < 0 || startTabs < 0 || endTabs < 0 || !admin.slice(0, end).includes('function users(tabBar'))
  throw Error('Approved account function changed');
const shell = await fs.readFile(path.join(ref, 'js/app.js'), 'utf8'),
  shellStart = shell.indexOf("  I18N.register('shell', {"),
  shellEnd = shell.indexOf('  const languages =', shellStart);
if (shellStart < 0 || shellEnd < 0) throw Error('Approved role locale changed');
const render =
  shell.slice(shellStart, shellEnd) +
  admin.slice(0, end) +
  'window.originalUsers=()=>{const e=ui.esc,t=k=>I18N.t("access."+k),a=k=>I18N.t("admin."+k);' +
  access.slice(startTabs, endTabs) +
  'return users(tabs("users",["accounts","organizations","assignment"],"accounts",a("users")));};})();';
const scripts = [
  'js/rbac.js',
  'js/i18n.js',
  'js/locales/admin.js',
  'js/locales/admin-access.js',
  'js/ui.js',
  'js/mobile.js',
  'js/mobile-cards.js',
  'users-reference.js',
];
const id = (n) => '30000000-0000-4000-8000-' + String(n).padStart(12, '0');
const people = ['Alpha', 'Beta', 'Gamma'].map((x, i) => ({
  id: id(2 + i),
  fullName: 'Fixture ' + x,
  email: 'fixture' + i + '@example.local',
  role: 'operator',
  state: ['active', 'invited', 'blocked'][i],
  lastSignInAt: null,
}));
const data = {
  organizations: [
    { id: id(6), name: 'Fixture Operations', type: 'operator', isMajorOperator: false, accounts: people },
  ],
  imbcMailbox: null,
};
const types = {
  html: 'text/html',
  js: 'application/javascript',
  css: 'text/css',
  woff2: 'font/woff2',
  woff: 'font/woff',
  ttf: 'font/ttf',
  svg: 'image/svg+xml',
  png: 'image/png',
};
const records = [],
  errors = [];
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  for (const locale of ['kk', 'ru', 'en'])
    for (const width of [1440, 375]) {
      const ctx = await browser.newContext({
        viewport: { width, height: width === 1440 ? 900 : 812 },
        deviceScaleFactor: 1,
        locale,
        reducedMotion: 'reduce',
        serviceWorkers: 'block',
      });
      await ctx.addCookies([{ name: 'NEXT_LOCALE', value: locale, url: origin }]);
      await ctx.addInitScript(
        ({ original, locale, people }) => {
          if (location.origin !== original) return;
          localStorage.setItem('imbc-portal-language', locale);
          const users = people.map((p) => ({
            id: p.id,
            name: p.fullName,
            email: p.email,
            role: p.role,
            status: p.state,
            lastLogin: p.lastSignInAt,
            organization: 'Fixture Operations',
          }));
          window.IMBC_DATA = {
            operations: {},
            organizations: [],
            users,
            products: [],
            localizationStatuses: [],
            forecasts: [],
          };
          window.PortalStore = { roles: ['admin', 'operator', 'observer', 'sme', 'director', 'manufacturer'], users };
          window.IMBCAuth = { displayName: (u) => u.name, displayOrganization: (u) => u.organization };
          window.AppShell = {
            createRoleUI: () => window.UI,
            get activeUI() {
              return window.UI;
            },
          };
        },
        { original, locale, people },
      );
      await ctx.route('**/*', async (r) => {
        const u = new URL(r.request().url()),
          p = decodeURIComponent(u.pathname).slice(1);
        if (r.request().method() !== 'GET' || p.includes('..')) return r.abort();
        if (u.origin === origin) {
          if (u.pathname.startsWith('/api/')) {
            const payload =
              u.pathname === '/api/auth/me'
                ? {
                    user: {
                      id: id(1),
                      organizationId: id(7),
                      organizationType: 'imbc',
                      role: 'administrator',
                      email: 'admin@example.local',
                      fullName: 'Fixture Admin',
                      locale,
                    },
                    gates: { mfa: true, responsibility: true },
                    otpDelivery: 'email',
                    homePath: '/admin/accounts',
                  }
                : u.pathname === '/api/v1/admin/accounts'
                  ? data
                  : u.pathname === '/api/v1/notifications'
                    ? { items: [], total: 0, unread: 0 }
                    : undefined;
            return payload ? r.fulfill({ json: payload }) : r.fulfill({ status: 403, json: { code: 'forbidden' } });
          }
          const asset = p.startsWith('assets/') ? p : 'index.html';
          if (!/^(?:index\.html|assets\/[\w@.+-]+)$/.test(asset)) return r.abort();
          return r.fulfill({
            contentType: types[asset.split('.').pop()],
            body: await fs.readFile(path.join(dist, asset)),
          });
        }
        if (u.origin !== original) return r.abort();
        if (p === 'users-reference.js') return r.fulfill({ contentType: types.js, body: render });
        if (p === 'index.html')
          return r.fulfill({
            contentType: types.html,
            body:
              '<!doctype html><html lang="' +
              locale +
              '"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
              css +
              '</head><body><main id="main-content" class="shell-content flex-1 w-full max-w-[1440px] mx-auto px-4 sm:px-8 py-6"><div id="operator-dashboards"></div><section id="view-final"></section></main><div id="final-overlay"></div><div id="final-popover"></div><section hidden id="notifications-popover"></section><div id="final-toast"></div>' +
              scripts.map((s) => '<script src="/' + s + '"></script>').join('') +
              '</body></html>',
          });
        if (!scripts.includes(p) && !/^(?:styles|assets)\/[\w./@+-]+\.(?:css|woff2?|ttf|svg)$/.test(p))
          return r.abort();
        return r.fulfill({ contentType: types[p.split('.').pop()], body: await fs.readFile(path.join(ref, p)) });
      });
      const proto = await ctx.newPage(),
        portal = await ctx.newPage();
      for (const [p, n] of [
        [proto, 'reference'],
        [portal, 'candidate'],
      ])
        p.on('pageerror', (e) => errors.push(n + ': ' + e.message));
      await proto.goto(original + '/index.html');
      await proto.evaluate(() => {
        RBAC.activate('admin');
        UI.role = 'admin';
        UI.ops = IMBC_DATA.operations;
        UI.save = () => {};
        UI.state.view = 'users';
        document.querySelector('#view-final').innerHTML = window.originalUsers();
        I18N.observe(document.body);
        I18N.localize(document.body);
      });
      await portal.goto(origin + '/admin/accounts');
      await portal.getByText('Fixture Alpha', { exact: true }).first().waitFor();
      for (const [pg, variant] of [
        [proto, 'reference'],
        [portal, 'candidate'],
      ]) {
        const view = pg.locator('[data-screen="ADM-02"]');
        await view.locator('.admin-kpis').waitFor();
        await pg.evaluate(() => document.fonts.ready);
        const metrics = await view.evaluate((v) => {
          const k = Array.from(v.querySelectorAll('.admin-kpis .kpi-value')).map((e) => e.textContent.trim());
          const box = (s) => {
            const x = v.querySelector(s).getBoundingClientRect();
            return [Math.round(x.width), Math.round(x.height)];
          };
          return {
            title: v.querySelector('h1').textContent,
            values: k,
            kpi: box('.admin-kpi'),
            header: box('.page-header'),
            tabs: box('[role=tablist]'),
            mobileCards: v.querySelectorAll('.mobile-card-list li').length,
            overflow: document.documentElement.scrollWidth - innerWidth,
          };
        });
        if (metrics.overflow > 1 || metrics.values.join(',') !== '3,1,1,1')
          throw Error('Layout or live values ' + [variant, locale, width, JSON.stringify(metrics)].join(' '));
        const file = [locale, width, variant].join('-') + '.png';
        await view.screenshot({ path: path.join(out, file), animations: 'disabled' });
        records.push({ locale, width, variant, file, ...metrics });
      }
      await ctx.close();
    }
} finally {
  await browser.close();
}
if (errors.length) throw Error(errors.join('; '));
await fs.writeFile(path.join(out, 'geometry.json'), JSON.stringify(records, null, 2) + '\n');
console.log(
  JSON.stringify({
    captures: records.length,
    viewports: [1440, 375],
    locales: ['kk', 'ru', 'en'],
    areas: ['approved user directory', 'candidate user directory'],
    externalRequests: 0,
  }),
);
