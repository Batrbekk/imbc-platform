// FORMS-01: shared field/filter on actual reader routes (roles without edit access to the LPS form).
import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
const [out, dist, version = 'after'] = process.argv.slice(2),
  origin = 'http://127.0.0.1:43963';
if (!path.isAbsolute(dist ?? '') || !path.isAbsolute(out ?? '') || (await fs.readdir(out)).length)
  throw Error('Empty output and build required');
const uid = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0'),
  mime = {
    html: 'text/html',
    js: 'application/javascript',
    css: 'text/css',
    woff2: 'font/woff2',
    svg: 'image/svg+xml',
  },
  metrics = [];
const b = await chromium.launch({ channel: 'chrome', headless: true });
try {
  for (const [role, lang, width] of [
    ['operator', 'ru', 1152],
    ['operator', 'ru', 1440],
    ['observer', 'en', 1152],
    ['director', 'kk', 1440],
  ]) {
    const ctx = await b.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
    await ctx.addCookies([{ name: 'NEXT_LOCALE', value: lang, url: origin }]);
    const pg = await ctx.newPage();
    pg.setDefaultTimeout(6500);
    await ctx.route('**/*', async (r) => {
      const u = new URL(r.request().url());
      if (u.origin !== origin || r.request().method() !== 'GET') return r.abort();
      const f = u.pathname.slice(1);
      if (f.startsWith('api/'))
        return r.fulfill({
          json:
            f === 'api/auth/me'
              ? {
                  user: {
                    id: uid(1),
                    organizationId: uid(2),
                    organizationType: ['director', 'administrator'].includes(role) ? 'imbc' : role,
                    role,
                    locale: lang,
                    email: 'fixture@forms.local',
                    fullName: 'QA',
                  },
                  gates: { mfa: true, responsibility: true },
                  homePath: '/dashboard',
                }
              : f.includes('/dictionaries/')
                ? {
                    dictionary: {
                      code: 'country',
                      active: 0,
                      retired: 0,
                      closed: false,
                      mandatoryApplicable: false,
                      parentDictionary: null,
                    },
                    items: [],
                    total: 0,
                    page: 1,
                    pageSize: 50,
                  }
                : f.includes('org-chart')
                  ? { id: null }
                  : f === 'api/v1/help'
                    ? { items: [], supportEmail: null }
                    : f === 'api/v1/news'
                      ? {
                          items: [],
                          total: 0,
                          limit: 20,
                          offset: 0,
                          nextCursor: null,
                          companies: [],
                          categories: ['products'],
                          triggers: ['manual'],
                        }
                      : { items: [], total: 0, unread: 0 },
        });
      const file = f.startsWith('assets/') ? f : 'index.html';
      return r.fulfill({ contentType: mime[file.split('.').at(-1)], body: await fs.readFile(path.join(dist, file)) });
    });
    await pg.goto(origin + '/news');
    const box = pg.locator('.news-filter-toolbar input[type=search]');
    await box.fill('QA');
    await pg.waitForURL('**/*q=QA*');
    await box.fill('');
    await pg.waitForURL((u) => !u.searchParams.has('q'));
    const trigger = pg.locator('button[data-fv=news-category]').first();
    await trigger.click();
    const pop = pg.locator('.faceted-popover:visible').last(),
      search = pop.getByRole('searchbox');
    await pop.getByRole('checkbox').first().waitFor();
    const m = await pop.evaluate((el) => {
      const r = el.getBoundingClientRect(),
        f = document.querySelector('button[data-fv=news-category]').getBoundingClientRect();
      return {
        side: el.dataset.side,
        top: r.top,
        triggerBottom: f.bottom,
        overflow: document.documentElement.scrollWidth - innerWidth,
        reachable: el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + 15)),
      };
    });
    assert.equal(m.side, 'bottom');
    assert.ok(m.top >= m.triggerBottom && m.reachable && m.overflow <= 0);
    await search.fill('!');
    assert.equal(await pop.getByRole('checkbox').count(), 0);
    await search.fill('');
    await pop.getByRole('checkbox').first().waitFor();
    await pg.screenshot({ path: path.join(out, role + '-' + lang + '-' + width + '.png'), animations: 'disabled' });
    await search.press('Escape');
    await pop.waitFor({ state: 'hidden' });
    assert.ok(await trigger.evaluate((e) => e === document.activeElement));
    metrics.push({ role, lang, width, ...m });
    if (role === 'director') {
      await pg.goto(origin + '/references');
      const sel = pg.locator('[data-slot=select-trigger]').first();
      await sel.click();
      const menu = pg.locator('[data-slot=select-content]');
      await menu.getByRole('option').first().waitFor();
      await pg.waitForFunction(() => {
        const e = document.querySelector('[data-slot=select-content]');
        if (!e) return false;
        const r = e.getBoundingClientRect();
        return e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + Math.min(r.height / 2, 12)));
      });
      const sm = await menu.evaluate((el) => {
        const s = document.querySelector('[data-slot=select-trigger]').getBoundingClientRect(),
          r = el.getBoundingClientRect();
        return { side: el.dataset.side, width: r.width, triggerWidth: s.width, top: r.top, bottom: s.bottom };
      });
      assert.equal(sm.side, 'bottom');
      if (version !== 'before') assert.ok(sm.top >= sm.bottom - 1 && sm.width >= sm.triggerWidth - 2);
      await pg.screenshot({ path: path.join(out, 'reference-select-' + lang + '-' + width + '.png') });
      await pg.keyboard.press('Escape');
      await menu.waitFor({ state: 'hidden' });
      assert.ok(await sel.evaluate((e) => e === document.activeElement));
      metrics.push({ role, lang, width, select: sm });
    }
    if (role === 'observer') {
      await pg.goto(origin + '/help');
      const h = pg.locator('#help-search-input');
      await h.fill('Fixture');
      await pg.locator('#help-search-clear').click();
      assert.equal(await h.inputValue(), '');
      assert.ok(await h.evaluate((e) => e === document.activeElement));
      await pg.screenshot({ path: path.join(out, 'help-' + lang + '-' + width + '.png') });
      metrics.push({ role, lang, width, helpHeight: (await h.boundingBox()).height });
    }
    await ctx.close();
  }
} finally {
  await b.close();
}
await fs.writeFile(path.join(out, 'geometry.json'), JSON.stringify(metrics, null, 2));
