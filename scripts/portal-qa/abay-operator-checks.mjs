// ABAY-OP-01/02. Browser hit testing (including real navigation), not programmatic .click() on the link.
import assert from 'node:assert/strict';
import path from 'node:path';

export async function captureAbayPanel(page, id, file) {
  const card = page
    .locator(id)
    .locator('xpath=ancestor::*[contains(concat(" ",normalize-space(@class)," ")," imbc-card ")][1]');
  await card.evaluate((el) => window.scrollBy({ top: el.getBoundingClientRect().top - 120, behavior: 'instant' }));
  await page.mouse.move(1, 1);
  await page.evaluate(async () => {
    document.activeElement?.blur?.();
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
  });
  await card.screenshot({ path: file, animations: 'disabled' });
}
export async function checkAbayCards(page, base, out, width, lang) {
  const query = 'region=KZ-ATY&group=A&type=A1';
  const cover = async () => {
    await page.goto(base + '/dashboard?' + query);
    await page.locator('#kpi-manufacturers a').waitFor();
    await page.evaluate(() => document.fonts.ready);
  };
  const results = [];
  for (const id of ['manufacturers', 'audited'])
    for (const part of ['title', 'empty', 'number', 'keyboard']) {
      await cover();
      const link = page.locator('#kpi-' + id + ' > a'),
        card = link.locator('xpath=ancestor::*[@data-kpi-drilldown][1]');
      const href = await link.getAttribute('href');
      const params = new URL(href, base).searchParams;
      for (const [k, v] of Object.entries({
        region: 'KZ-ATY',
        group: 'A',
        type: 'A1',
        updateStatus: 'active,outdated',
      }))
        assert.equal(params.get(k), v);
      assert.equal(params.get('surveyed'), id === 'audited' ? 'true' : null);
      if (part === 'keyboard') {
        await link.focus();
        await page.keyboard.press('Shift+Tab');
        await page.keyboard.press('Tab');
        assert.ok(await link.evaluate((e) => e === document.activeElement));
        assert.ok(await card.evaluate((e) => parseFloat(getComputedStyle(e).outlineWidth) >= 2));
        if (id === 'audited' && lang === 'ru')
          await card.screenshot({ path: path.join(out, 'focus-' + id + '-' + width + '.png') });
        await page.keyboard.press('Enter');
      } else {
        await card.scrollIntoViewIfNeeded();
        const p = await card.evaluate((el, p) => {
          const r = el.getBoundingClientRect(),
            s = el.querySelector(p === 'title' ? '.overview-kpi-label' : '.kpi-number > a').getBoundingClientRect();
          const x = p === 'empty' ? r.right - 8 : p === 'title' ? s.left + 4 : s.left + s.width / 2,
            y = p === 'empty' ? r.bottom - 8 : s.top + s.height / 2;
          return { x, y, hit: document.elementFromPoint(x, y)?.closest('a')?.getAttribute('href') };
        }, part);
        assert.equal(p.hit, href, id + ' ' + part + ' ' + width);
        await page.mouse.click(p.x, p.y);
      }
      await page.waitForURL(new URL(href, base).href);
      results.push({ id, part, href });
    }
  for (const part of ['badge', 'keyboard']) {
    await cover();
    const audited = page.locator('#op01-audited-card'),
      tier = page.locator('#kpi-tier3-badge'),
      href = await tier.getAttribute('href');
    assert.ok(!(await tier.evaluate((e) => e.parentElement.closest('a'))));
    const params = new URL(href, base).searchParams;
    assert.equal(params.get('productTier3'), 'true');
    assert.equal(params.get('tier'), 'tier_3');
    assert.equal(params.get('surveyed'), null);
    assert.equal(params.get('region'), 'KZ-ATY');
    if (part === 'keyboard') {
      await audited.focus();
      await page.keyboard.press('Tab');
      assert.ok(await tier.evaluate((e) => e === document.activeElement));
      await page.keyboard.press('Enter');
    } else await tier.click();
    await page.waitForURL(new URL(href, base).href);
    results.push({ id: 'tier3', part, href });
  }
  return { width, lang, results };
}

export async function checkAbayRegions(page, base, out, width, proof) {
  await page.goto(base + '/dashboard');
  const shape = page.locator('[data-map-id=atyrau]'),
    bar = page.locator('[data-bar-region="KZ-ATY"]').first();
  await bar.waitFor();
  await page.evaluate(() => document.fonts.ready);
  const sample = proof.samples['KZ-ATY'];
  assert.equal(sample.overview.total, 1);
  const readCount = async () => assert.match(await bar.innerText(), /\b1\b/);
  await readCount();
  await shape.focus();
  const tooltip = page.locator('#map-tooltip');
  await tooltip.waitFor();
  assert.match(await tooltip.innerText(), /\b1\b/);
  await shape.press('Enter');
  await page.waitForURL((u) => u.searchParams.get('region') === 'KZ-ATY');
  await page.waitForFunction(() => document.querySelector('#kpi-manufacturers a')?.innerText.trim() === '1');
  assert.equal(await bar.getAttribute('aria-pressed'), 'true');
  await shape.evaluate((e) => e.blur());
  await page.mouse.move(0, 0);
  for (const [id, kind] of [
    ['#region-bars-list', 'ranking'],
    ['#kz-map-container', 'map'],
  ]) {
    await captureAbayPanel(page, id, path.join(out, 'candidate-' + kind + '-operator-ru-' + width + '.png'));
  }
  await page.screenshot({
    path: path.join(out, 'dashboard-region-operator-ru-' + width + '.png'),
    fullPage: true,
    animations: 'disabled',
  });
  const drill = page.locator('#kpi-manufacturers a');
  await drill.click();
  await page.waitForURL('**/catalog?**');
  assert.equal(new URL(page.url()).searchParams.get('region'), 'KZ-ATY');
  const producer = sample.list.items.find((x) => x.profileId === proof.producer);
  assert.ok(producer);
  await page.getByText(producer.nameRu, { exact: true }).first().waitFor();
  await page.screenshot({
    path: path.join(out, 'catalog-region-operator-ru-' + width + '.png'),
    animations: 'disabled',
  });
  await page.goto(base + '/dashboard');
  await bar.click();
  await page.waitForURL((u) => u.searchParams.get('region') === 'KZ-ATY');
  assert.equal(await shape.getAttribute('aria-pressed'), 'true');
  await page.goto(base + '/dashboard?region=KZ-MAN');
  await page.waitForFunction(() => document.querySelector('#kpi-manufacturers a')?.innerText.trim() === '0');
  await page.locator('#kpi-manufacturers a').click();
  await page.waitForURL('**/catalog?**');
  assert.equal(new URL(page.url()).searchParams.get('region'), 'KZ-MAN');
  await page.locator('.empty-state:visible').first().waitFor();
  assert.equal(await page.getByText(producer.nameRu, { exact: true }).count(), 0);
  return {
    width,
    productionRegion: proof.productionRegion,
    legalRegion: proof.legalRegion,
    totalInProductionRegion: sample.list.total,
    totalInLegalRegion: proof.samples['KZ-MAN'].list.total,
    selectedProfile: producer.profileId,
  };
}
