// Owner FORMS-01: run the actual company editor against a local, persistent synthetic fixture.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
const [out, dist, side, mode] = process.argv.slice(2);
const interactive = mode === '--inspect';
if (
  !path.isAbsolute(out ?? '') ||
  !path.isAbsolute(dist ?? '') ||
  !['before', 'after'].includes(side) ||
  (await fs.readdir(out)).length
)
  throw Error('Supply empty output directory, built dist and before/after');
const origin = 'http://127.0.0.1:42877',
  uid = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0'),
  types = {
    html: 'text/html',
    js: 'application/javascript',
    css: 'text/css',
    woff2: 'font/woff2',
    woff: 'font/woff',
    svg: 'image/svg+xml',
    png: 'image/png',
  },
  metrics = [];
const countries = [
  ['KZ', 'Казахстан', 'Қазақстан', 'Kazakhstan'],
  ['RU', 'Россия', 'Ресей', 'Russia'],
  ['CN', 'Китай', 'Қытай', 'China'],
  ['TR', 'Турция', 'Түркия', 'Türkiye'],
  ['US', 'США', 'АҚШ', 'USA'],
  ['DE', 'Германия', 'Германия', 'Germany'],
  ['IT', 'Италия', 'Италия', 'Italy'],
  ['FR', 'Франция', 'Франция', 'France'],
].map(([code, ru, kk, en], i) => ({
  id: uid(20 + i),
  code,
  names: { ru, kk, en },
  retiredAt: null,
  sortOrder: i,
  parent: null,
}));
const browser = await chromium.launch({ channel: 'chrome', headless: !interactive });
try {
  for (const [role, lang, width] of [
    ['administrator', 'ru', 1152],
    ['administrator', 'ru', 1440],
    ['expert', 'ru', 1152],
    ['expert', 'ru', 1440],
    ['expert', 'kk', 1280],
    ['expert', 'en', 1152],
    ['director', 'ru', 1440],
    ['administrator', 'ru', 390],
    ['expert', 'kk', 360],
  ]) {
    if (interactive && !(role === 'expert' && lang === 'ru' && width === 1152)) continue;
    const ctx = await browser.newContext({
      viewport: { width, height: width < 768 ? 844 : 900 },
      serviceWorkers: 'block',
    });
    await ctx.addCookies([{ name: 'NEXT_LOCALE', value: lang, url: origin }]);
    const page = await ctx.newPage();
    page.setDefaultTimeout(7000);
    const errors = [],
      writes = [];
    page.on('pageerror', (e) => errors.push(e.message));
    let company = {
      id: uid(10),
      name: 'AMPO',
      countries: [countries[0]],
      createdAt: '2026-11-01T00:00:00Z',
      updatedAt: '2026-11-15T00:00:00Z',
      createdBy: uid(1),
      updatedBy: uid(1),
    };
    const t = JSON.parse(await fs.readFile('apps/web/messages/' + lang + '.json')).lps;
    await ctx.route('**/*', async (r) => {
      const u = new URL(r.request().url());
      if (u.origin !== origin) return r.abort();
      const p = u.pathname.slice(1),
        method = r.request().method();
      if (p.startsWith('api/')) {
        let a;
        if (p === 'api/auth/me')
          a = {
            user: {
              id: uid(1),
              organizationId: uid(2),
              organizationType: 'imbc',
              role,
              locale: lang,
              email: 'fixture@forms.local',
              fullName: 'QA',
            },
            homePath: '/lps',
            gates: { mfa: true, responsibility: true },
          };
        else if (p === 'api/v1/lps/companies') a = { items: [company], total: 1, limit: 20, offset: 0 };
        else if (p === 'api/v1/lps/companies/' + company.id && method === 'PUT') {
          const body = r.request().postDataJSON();
          writes.push(body);
          company = {
            ...company,
            name: body.name,
            countries: body.countryIds.map((id) => countries.find((c) => c.id === id)),
          };
          a = company;
        } else if (p === 'api/v1/lps/companies/' + company.id) a = company;
        else if (p.includes('/dictionaries/country/choices')) {
          const q = (u.searchParams.get('q') || '').toLowerCase();
          const items = countries
            .filter((c) => (c.code + ' ' + c.names[lang]).toLowerCase().includes(q))
            .map((c) => ({ id: c.id, code: c.code, name: c.names[lang], parentCode: null, customNameRequired: false }));
          a = { items, total: items.length, page: 1, pageSize: 100 };
        } else if (method !== 'GET') return r.fulfill({ status: 404, json: {} });
        else a = { items: [], total: 0, unread: 0 };
        return r.fulfill({ json: a });
      }
      const f = p.startsWith('assets/') ? p : 'index.html';
      return r.fulfill({ contentType: types[f.split('.').at(-1)], body: await fs.readFile(path.join(dist, f)) });
    });
    await page.goto(origin + '/lps/companies');
    await page.getByText('AMPO', { exact: true }).first().waitFor();
    const openEdit = async () => {
      await page.locator('[data-screen=LPS-CO] .row-menu-trigger').first().click();
      await page.getByRole('menuitem', { name: t.edit }).click();
      return page.getByRole('dialog', { name: t.editCompany });
    };
    if (role === 'director' || width <= 768) {
      assert.equal(await page.locator('[data-screen=LPS-CO] .row-menu-trigger').count(), 0);
      metrics.push({ role, lang, width, readOnly: true });
      await ctx.close();
      continue;
    }
    const dialog = await openEdit(),
      name = dialog.locator('form input').first(),
      combo = dialog.getByRole('combobox'),
      file = role + '-' + lang + '-' + width;
    await name.waitFor();
    if (interactive) {
      console.log(
        'Локальная форма открыта в Chrome. Изменения действуют в этом окне. Закройте вкладку, чтобы закончить.',
      );
      await new Promise((resolve) => page.once('close', resolve));
      continue;
    }
    await page.evaluate(() => document.fonts.ready);
    const capture = async (s) =>
      page.screenshot({ path: path.join(out, file + '-' + s + '.png'), animations: 'disabled' });
    const measure = (e) => {
      const s = getComputedStyle(e),
        r = e.getBoundingClientRect();
      return {
        width: r.width,
        height: r.height,
        padding: s.paddingInlineStart,
        radius: s.borderTopLeftRadius,
        font: s.fontSize,
        border: s.borderTopColor,
        shadow: s.boxShadow,
      };
    };
    await capture('edit');
    await name.focus();
    const dialogBox = (e) => {
      const s = getComputedStyle(e),
        r = e.getBoundingClientRect();
      return {
        top: r.top,
        height: r.height,
        styleTop: s.top,
        translate: s.translate,
        transform: s.transform,
        tx: s.getPropertyValue('--tw-translate-x'),
        ty: s.getPropertyValue('--tw-translate-y'),
        room: s.getPropertyValue('--picker-room'),
        ruleTop: s.getPropertyValue('--picker-top'),
      };
    };
    const closed = await dialog.evaluate(dialogBox),
      nameGeometry = await name.evaluate(measure);
    await page.evaluate(() => {
      window.openFrames = [];
      const start = performance.now();
      const frame = () => {
        const e = document.querySelector('[data-slot=combobox-content],[data-slot=select-content]');
        if (e) {
          const r = e.getBoundingClientRect(),
            s = getComputedStyle(e);
          if (
            r.width > 1 &&
            r.height > 1 &&
            s.visibility === 'visible' &&
            parseFloat(s.opacity) > 0.1 &&
            document
              .elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 12))
              ?.closest('[data-slot$="-content"]') === e
          )
            window.openFrames.push([Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.bottom)]);
        }
        if (performance.now() - start < 1200) requestAnimationFrame(frame);
      };
      frame();
    });
    await (side === 'before' ? combo : dialog.locator('.portal-combobox-input button').last()).click();
    const list = page.getByRole('listbox').last();
    await list.getByRole('option').first().waitFor();
    if (side === 'after')
      await page.waitForFunction(() => {
        const e = document.querySelector('[data-slot=combobox-content]');
        if (!e || !e.closest('[data-portal-placed]')) return false;
        const r = e.getBoundingClientRect();
        return e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + Math.min(r.height / 2, 12)));
      });
    await capture('open');
    const field = side === 'before' ? combo : dialog.locator('.portal-combobox-input');
    const stats = await field.evaluate(measure);
    const searchText = side === 'after' ? await combo.evaluate(measure) : null;
    const frames = await page.evaluate(async () => {
      for (let i = 0; i < 8; i++) await new Promise(requestAnimationFrame);
      return window.openFrames;
    });
    const menu = await list.evaluate((el) => {
      const p = el.closest('[data-slot$="-content"]') ?? el,
        r = p.getBoundingClientRect(),
        l = el.getBoundingClientRect(),
        hit = document.elementFromPoint(l.x + l.width / 2, l.y + Math.min(12, l.height / 2));
      return {
        top: r.top,
        bottom: r.bottom,
        height: r.height,
        width: r.width,
        side: p.getAttribute('data-side'),
        reachable: el.contains(hit),
        scrollWidth: document.documentElement.scrollWidth,
      };
    });
    assert.ok(menu.reachable, file + ' list not reachable');
    assert.ok(menu.scrollWidth <= width);
    if (side === 'after') {
      const opened = await dialog.evaluate(dialogBox);
      await fs.writeFile(
        path.join(out, 'placement-' + file + '.json'),
        JSON.stringify({ closed, opened, frames, menu }),
      );
      assert.ok(Math.abs(closed.top - opened.top) < 2, 'dialog moved on open');
      assert.equal(nameGeometry.height, 36);
      assert.equal(stats.height, 36);
      assert.equal(searchText.font, '13px');
      assert.equal(searchText.padding, '12px');
      assert.ok(frames.length > 0);
      const footer = await dialog.locator('[data-slot=dialog-footer]').boundingBox();
      assert.equal(menu.side, 'bottom');
      assert.ok(menu.bottom <= footer.y + 1);
      assert.ok(Math.abs(menu.width - stats.width) < 2, 'popup does not match entire control');
      assert.ok(new Set(frames.map((f) => f.join(','))).size <= 1, 'visible popup jumped: ' + JSON.stringify(frames));
      await combo.fill('___');
      await page.getByText(t.referenceEmpty, { exact: true }).waitFor();
      await combo.fill('');
      await list.getByRole('option').first().waitFor();
      await combo.fill('DE');
      const germany = page.getByRole('option', { name: /DE/ });
      await germany.waitFor();
      await combo.press('ArrowDown');
      await combo.press('Enter');
      await dialog
        .getByText('DE — ' + countries[5].names[lang], { exact: true })
        .first()
        .waitFor();
      await name.fill('');
      await dialog.getByRole('button', { name: t.save, exact: true }).click();
      await name.locator('xpath=self::*[@aria-invalid="true"]').waitFor();
      assert.equal(await name.evaluate((e) => e === document.activeElement), true);
      assert.equal(writes.length, 0);
      await dialog.getByText(t.companyNameMissing, { exact: true }).waitFor();
      await capture('error');
      const remove = dialog.getByRole('button', { name: t.remove + ': DE — ' + countries[5].names[lang] });
      await remove.click();
      assert.equal(await remove.count(), 0);
      await combo.click();
      await combo.fill('DE');
      if ((await combo.getAttribute('aria-expanded')) !== 'true') await combo.press('ArrowDown');
      await page.getByRole('option', { name: /DE/ }).click();
      await remove.waitFor();
      await name.fill('AMPO QA');
      await dialog.getByRole('button', { name: t.save, exact: true }).click();
      await dialog.waitFor({ state: 'detached' });
      assert.deepEqual(writes, [{ name: 'AMPO QA', countryIds: [countries[0].id, countries[5].id] }]);
      await page.reload();
      await page.getByText('AMPO QA', { exact: true }).first().waitFor();
      const saved = await openEdit();
      await saved
        .getByText('DE — ' + countries[5].names[lang], { exact: true })
        .first()
        .waitFor();
    }
    if (side === 'after' && role === 'expert' && lang === 'ru' && width === 1152) {
      await page.setViewportSize({ width, height: 430 });
      const c = page.getByRole('dialog').getByRole('combobox');
      await c.scrollIntoViewIfNeeded();
      await page.getByRole('dialog').locator('.portal-combobox-input button').last().click();
      const l = page.getByRole('listbox').last();
      await l.getByRole('option').first().waitFor();
      await l.evaluate(async () => {
        for (let i = 0; i < 12; i++) await new Promise(requestAnimationFrame);
      });
      const bounds = await l.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return {
          top: r.top,
          bottom: r.bottom,
          reachable: el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + Math.min(12, r.height / 2))),
        };
      });
      assert.ok(bounds.reachable && bounds.top >= 0 && bounds.bottom <= 431, JSON.stringify(bounds));
      await c.press('Escape');
      await l.waitFor({ state: 'hidden' });
      metrics.push({ role, lang, width, height: 430, shortViewport: bounds });
    }
    assert.deepEqual(errors, []);
    metrics.push({
      role,
      lang,
      width,
      name: nameGeometry,
      field: stats,
      searchText,
      frames,
      menu,
      writes: writes.length,
    });
    await fs.writeFile(path.join(out, 'geometry.json'), JSON.stringify(metrics, null, 2));
    await ctx.close();
  }
} finally {
  await browser.close();
}
await fs.writeFile(path.join(out, 'geometry.json'), JSON.stringify(metrics, null, 2));
