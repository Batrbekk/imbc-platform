// Uses only the optional synthetic catalogue populated by vitest.local-catalog.config.ts.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { base, browser, signIn, signOut } from './browser.mjs';

process.umask(0o077);
assert.equal(base, 'http://localhost:8786', 'Use the local verification Compose only');
const capture = process.env.PORTAL_CAPTURE;
if (capture) mkdirSync(capture, { recursive: true, mode: 0o700 });
const receipt = { roles: [], started: new Date().toISOString() };
const shot = (p, name) =>
  capture ? p.screenshot({ path: join(capture, name + '.png'), animations: 'disabled', fullPage: true }) : null;
const labelCount = (p, selector, num) =>
  p.waitForFunction(([sel, n]) => document.querySelector(sel)?.textContent?.trim() === n, [selector, String(num)]);
const bins = (items) => items.map((i) => i.bin).sort();
const north = '991129990001',
  west = '991129990002',
  sleeping = '991129990003';
const read = (page, path) =>
  page.evaluate(async (target) => {
    const me = await (await fetch('/api/auth/me')).json();
    const u = me.user;
    const r = await fetch(target, {
      cache: 'no-store',
      headers: { 'x-imbc-catalog-context': [u.id, u.organizationId, u.role, u.organizationType].join(':') },
    });
    return { status: r.status, body: await r.json() };
  }, path);
const search = (page, query = '') => read(page, '/api/v1/catalog/search' + (query ? '?' + query : ''));
const dashboard = (page, query = '') => read(page, '/api/v1/dashboard/overview?lang=en' + (query ? '&' + query : ''));
const waitAPI = (page, path) =>
  page.waitForResponse(
    (r) => new URL(r.url()).origin === base && new URL(r.url()).pathname === path && r.request().method() === 'GET',
  );
const waitSearch = (page) => waitAPI(page, '/api/v1/catalog/search');

let northId;
async function operator({ page, context }, record) {
  let step = 'verified_overview';
  try {
    const year = Number(new Intl.DateTimeFormat('en', { year: 'numeric', timeZone: 'Asia/Almaty' }).format(new Date()));
    const o = await dashboard(page);
    assert.equal(o.status, 200);
    const { total, production, siteSurveyed, tier3Manufacturers, byRegion, agar } = o.body;
    assert.equal(total, 3);
    assert.equal(production.products, 6);
    assert.equal(siteSurveyed, 1);
    assert.equal(tier3Manufacturers, 1);
    assert.deepEqual(byRegion, [
      { region: 'KZ-ALA', count: 1 },
      { region: 'KZ-ATY', count: 2 },
      { region: 'KZ-PAV', count: 1 },
    ]);
    assert.deepEqual(agar, {
      year,
      total: 2,
      counts: { under_assessment: 1, recommendations_issued: 0, in_implementation: 1, ceased: 0 },
    });
    assert.deepEqual(production.groups, [
      { group: 'A', count: 3 },
      { group: 'B', count: 3 },
    ]);
    assert.deepEqual(
      production.types.map(({ code, count }) => [code, count]),
      [
        ['qa_fasteners', 2],
        ['qa_motors', 2],
      ],
    );
    record.overview = { total, production, siteSurveyed, tier3Manufacturers, byRegion, agar };
    const identity = await search(page, 'q=' + north);
    assert.equal(identity.status, 200);
    assert.deepEqual(bins(identity.body.items), [north]);
    northId = identity.body.items[0].profileId;
    await labelCount(page, '#kpi-manufacturers', 3);
    const group = page.locator('[data-overview-group="A"]');
    assert.equal(await group.getAttribute('aria-pressed'), 'false');
    await group.getByText('50%', { exact: true }).waitFor();
    const city = page.locator('[data-map-id="almaty-city"]');
    await city.focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    await page.getByRole('tooltip').getByText('1 manufacturer (33.3% of Kazakhstan)', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await shot(page, 'dashboard-desktop');
    step = 'regional_multiselect';
    await page.locator('[data-map-id="almaty-city"]').focus();
    await page.keyboard.press('Enter');
    await labelCount(page, '#kpi-manufacturers', 1);
    await labelCount(page, '[data-bar-region="KZ-ATY"] > span:last-child', 2);
    await page.locator('[data-bar-region="KZ-ATY"]').click();
    await labelCount(page, '#kpi-manufacturers', 2);
    const selected = page.locator('#op01-catalogue-btn');
    const to = await selected.getAttribute('href');
    record.regionalSelection = new URL(to, base).searchParams.get('region').split(',').sort();
    assert.deepEqual(record.regionalSelection, ['KZ-ALA', 'KZ-ATY']);
    await shot(page, 'dashboard-regional-multiselect');
    const catalogResponse = waitSearch(page);
    await selected.click();
    const received = await catalogResponse;
    assert.equal(received.status(), 200);
    const results = await received.json();
    assert.deepEqual(bins(results.items), [north, west]);
    assert.equal(results.items.find((i) => i.bin === north).profileId, northId);
    step = 'verified_profile';
    const link = page.locator('a[href="/companies/' + northId + '"]').first();
    const companyPromise = waitAPI(page, '/api/v1/catalog/companies/' + northId);
    await link.click();
    const companyResponse = await companyPromise;
    assert.equal(companyResponse.status(), 200);
    const company = await companyResponse.json();
    assert.deepEqual(company.regions, ['KZ-ALA', 'KZ-ATY']);
    assert.equal(company.verifiedSections.products.lines.length, 3);
    assert.equal(company.tier3Products.length, 1);
    record.company = { products: 3, regions: company.regions, tier3: 1, view: company.view };
    await page
      .getByRole('heading', { name: /Portal QA synthetic North/ })
      .first()
      .waitFor();
    await shot(page, 'company-profile');
    step = 'agar_and_tier3';
    const all = await search(page, 'agarYear=' + year);
    assert.equal(all.status, 200);
    assert.deepEqual(bins(all.body.items), [north, west]);
    const archived = await search(page, 'agarYear=' + (year - 1) + '&agarStatus=recommendations_issued');
    assert.equal(archived.status, 200);
    assert.deepEqual(bins(archived.body.items), [north]);
    const hidden = await search(page, 'agarYear=' + year + '&agarStatus=ceased');
    assert.equal(hidden.status, 200);
    assert.equal(hidden.body.total, 0);
    const noTier3 = await search(page, 'productTier3=false');
    assert.equal(noTier3.status, 200);
    assert.deepEqual(bins(noTier3.body.items), [west, sleeping]);
    await page.goto(base + '/dashboard');
    await labelCount(page, '#kpi-manufacturers', 3);
    const agarPromise = waitSearch(page);
    await page.getByRole('link', { name: 'In implementation', exact: true }).click();
    const agarResponse = await agarPromise;
    assert.equal(agarResponse.status(), 200);
    assert.deepEqual(bins((await agarResponse.json()).items), [west]);
    assert.equal(new URL(page.url()).searchParams.get('agarStatus'), 'in_implementation');
    await page.getByRole('button', { name: /AGAR · .* · In implementation/ }).waitFor();
    await shot(page, 'catalogue-agar-filter');
    await page.goto(base + '/dashboard');
    await labelCount(page, '#kpi-manufacturers', 3);
    const tierPromise = waitSearch(page);
    await page.locator('#kpi-tier3-badge').click();
    const tier = await tierPromise;
    assert.equal(tier.status(), 200);
    assert.deepEqual(bins((await tier.json()).items), [north]);
    record.agarTier3 = {
      currentMembers: all.body.total,
      eligibleHistorical: archived.body.total,
      tier3: 1,
      withoutTier3: noTier3.body.total,
    };
    step = 'filters_and_activity';
    await page.goto(base + '/dashboard');
    await labelCount(page, '#kpi-manufacturers', 3);
    await page.getByRole('switch', { name: 'Show inactive', exact: true }).click();
    await labelCount(page, '#kpi-manufacturers', 2);
    await labelCount(page, '#kpi-catalogue-share', '100%');
    await page.locator('[data-bar-region="KZ-ALA"]').click();
    await labelCount(page, '#kpi-manufacturers', 1);
    await labelCount(page, '#kpi-catalogue-share', '50%');
    const activityPromise = waitSearch(page);
    await page.locator('#op01-catalogue-btn').click();
    const activityResult = await activityPromise;
    assert.equal(activityResult.status(), 200);
    assert.deepEqual(bins((await activityResult.json()).items), [north]);
    assert.equal(new URL(page.url()).searchParams.get('updateStatus'), 'active,outdated');
    for (const [filters, wanted, positions] of [
      ['group=A&type=qa_motors', [], 0],
      ['group=B&type=qa_motors', [north, west], 3],
      ['group=A&type=qa_fasteners', [north, sleeping], 3],
    ]) {
      const r = await search(page, filters),
        d = await dashboard(page, filters);
      assert.equal(r.status, 200);
      assert.equal(d.status, 200);
      assert.deepEqual(bins(r.body.items), wanted);
      assert.equal(d.body.total, wanted.length);
      assert.equal(d.body.production.products, positions);
    }
    record.filterConsistency = true;
    step = 'locale_and_mobile';
    for (const [locale, label] of [
      ['ru', 'QA Крепёж'],
      ['kk', 'QA Бекіткіштер'],
      ['en', 'QA Fasteners'],
    ]) {
      await context.addCookies([{ name: 'NEXT_LOCALE', value: locale, url: base }]);
      await page.goto(base + '/dashboard');
      await page.locator('[data-type-bar="qa_fasteners"]').getByText(label, { exact: true }).waitFor();
      assert.equal(await page.locator('html').getAttribute('lang'), locale);
      if (locale === 'ru') await shot(page, 'dashboard-desktop-ru');
    }
    await page.setViewportSize({ width: 375, height: 810 });
    await page.locator('[data-screen="OP-01"][data-mobile-dashboard]').waitFor();
    const [catalogue, filters] = await Promise.all([
      page.locator('#op01-catalogue-btn').boundingBox(),
      page.getByRole('button', { name: 'Filters', exact: true }).boundingBox(),
    ]);
    assert(catalogue && filters && Math.abs(catalogue.y - filters.y) < 1 && catalogue.x + catalogue.width <= filters.x);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    await shot(page, 'dashboard-mobile');
    await page.goto(base + '/catalog');
    await page.locator('[data-mobile-cards-viewport]').waitFor();
    await page
      .locator('a[href="/companies/' + northId + '"]')
      .first()
      .waitFor();
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    await shot(page, 'catalogue-mobile');
    await page.setViewportSize({ width: 1440, height: 900 });
    record.locales = ['ru', 'kk', 'en'];
    record.mobileWidth = 375;
  } catch (e) {
    record.failedAt = step;
    throw e;
  }
}

async function manufacturer({ page }, record) {
  assert(northId, 'The operator check must identify its verified profile first');
  const own = await read(page, '/api/v1/profiles/own');
  assert.equal(own.status, 200);
  const overview = await dashboard(page),
    catalogue = await search(page),
    company = await read(page, '/api/v1/catalog/companies/' + northId);
  record.denials = { overview: overview.status, catalogue: catalogue.status, otherCompany: company.status };
  assert.deepEqual(record.denials, { overview: 403, catalogue: 403, otherCompany: 403 });
}
try {
  for (const [role, check] of [
    ['operator', operator],
    ['manufacturer', manufacturer],
  ]) {
    let session;
    const record = { role, passed: false };
    try {
      session = await signIn(role, 'en');
      record.auth = true;
      await check(session, record);
      await signOut(session);
      session = null;
      record.passed = true;
    } catch (error) {
      record.failure = error?.code === 'ERR_ASSERTION' ? 'assertion' : error?.name || 'error';
      if (error?.code === 'ERR_ASSERTION' && [error.expected, error.actual].every(Number.isSafeInteger)) {
        record.expected = error.expected;
        record.actual = error.actual;
      }
    } finally {
      if (session) await session.context.close();
    }
    receipt.roles.push(record);
    console.log(JSON.stringify(record));
  }
} finally {
  await browser.close();
  receipt.finished = new Date().toISOString();
  if (process.env.PORTAL_RECEIPT)
    writeFileSync(process.env.PORTAL_RECEIPT, JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600 });
}
if (receipt.roles.some((r) => !r.passed)) process.exitCode = 1;
