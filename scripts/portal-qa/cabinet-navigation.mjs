import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

// Expected public navigation for the six configured test roles. Never derive this list from rendered links.
const links = {
  operator: ['/dashboard', '/catalog', '/lps/operator', '/operator/requests', '/catalog/subscriptions', '/news'],
  observer: ['/dashboard', '/catalog'],
  director: ['/dashboard', '/catalog', '/lps', '/admin/audit'],
  expert: ['/reviews', '/catalog', '/lps', '/imbc/forecast', '/imbc/requests'],
  administrator: ['/admin/accounts', '/admin/forecast', '/references', '/admin/audit'],
};
export function expectedRoleMenu(role, published) {
  if (role === 'manufacturer') {
    assert.equal(typeof published, 'boolean');
    return [
      '/profile',
      ...(published ? ['/manufacturer/forecast', '/technical-requirements'] : []),
      '/manufacturer/requests',
    ];
  }
  assert(Object.hasOwn(links, role));
  return [...links[role]];
}
export function currentMenuItem(nav, pathname) {
  assert(nav.length > 0);
  if (pathname === '/account' || pathname === '/lps/audit') return null;
  if (pathname === '/admin/content/news' || pathname === '/admin/content/help') return nav.includes('/admin/forecast') ? '/admin/forecast' : null;
  if (pathname.startsWith('/companies/')) return nav.includes('/catalog') ? '/catalog' : null;
  return (
    [...nav].sort((a, b) => b.length - a.length).find((href) => pathname === href || pathname.startsWith(href + '/')) ??
    null
  );
}
export async function assertRoleMenu(page, nav, pathname, { mobile = false, timeout } = {}) {
  const menu = page.locator(mobile ? '#mobile-role-nav' : '#desktop-role-nav');
  await menu.waitFor({ state: 'visible', timeout });
  const rows = await menu.locator('a').evaluateAll((els) =>
    els.map((el) => ({
      href: el.getAttribute('href'),
      current: el.getAttribute('aria-current'),
      visible: !!el.getClientRects().length && getComputedStyle(el).visibility === 'visible',
      labelled: !!el.innerText.trim(),
    })),
  );
  assert.deepEqual(
    rows.map((v) => v.href),
    nav,
  );
  assert(rows.every((v) => v.visible && v.labelled));
  const active = currentMenuItem(nav, pathname);
  assert.deepEqual(
    rows.map((v) => v.current),
    nav.map((v) => (v === active ? 'page' : null)),
  );
}
export async function assertMobileAccountMenu(page, nav) {
  const desktop = page.viewportSize();
  assert(desktop?.width >= 1024);
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('#desktop-role-nav').waitFor({ state: 'hidden' });
    await page.locator('#mobile-nav-trigger').click();
    await page.locator('#mobile-nav-sheet[open]').waitFor();
    await assertRoleMenu(page, nav, '/account', { mobile: true });
    await page.locator('#mobile-nav-close').click();
    await page.locator('#mobile-nav-sheet').waitFor({ state: 'hidden' });
  } finally {
    await page.setViewportSize(desktop);
  }
  await assertRoleMenu(page, nav, '/account');
}

const sha = (value) => createHash('sha256').update(value, 'utf8').digest('hex');
const proofs = ['PORTAL_CABINET_GROUP', 'PORTAL_CABINET_INVOCATION', 'PORTAL_CABINET_DIGEST'];
export function groupRequest(e) {
  if (!proofs.some((key) => Object.hasOwn(e, key))) return null;
  const role = e.PORTAL_ROLES;
  assert(['manufacturer', 'expert', 'administrator', 'director', 'operator', 'observer'].includes(role));
  assert.equal(e.PORTAL_QA_SCOPE, 'isolated-staging');
  assert.equal(e.PORTAL_QA_PROJECT, 'imbc-staging-e8f1692');
  assert(!Object.hasOwn(e, 'PORTAL_WRITE_CASE'));
  assert(/^[a-f0-9]{40}$/.test(e.PORTAL_STAGE_REVISION ?? ''));
  assert(/^checkpoint\.[A-Za-z0-9]{8}$/.test(e.PORTAL_STAGE_CHECKPOINT ?? ''));
  assert(/^[a-f0-9]{32}$/.test(e.PORTAL_CABINET_INVOCATION ?? ''));
  const m = /^(routes|dashboard)-(0|[1-9][0-9]{0,5})$/.exec(e.PORTAL_CABINET_GROUP ?? '');
  assert(m);
  const [, kind, i] = m,
    index = Number(i),
    digest = e.PORTAL_CABINET_DIGEST;
  if (kind === 'dashboard') assert(['director', 'observer'].includes(role));
  if (kind === 'dashboard' && index > 0) assert(/^[a-f0-9]{64}$/.test(digest ?? ''));
  else assert.equal(digest, undefined);
  return { role, kind, index, digest, id: m[0], invocation: e.PORTAL_CABINET_INVOCATION };
}
export function selectCabinetGroup(paths, group) {
  if (!group) return paths;
  if (group.kind === 'dashboard') return [];
  assert.equal(group.kind, 'routes');
  const start = group.index * 3;
  assert(Number.isSafeInteger(start) && start >= 0 && start < paths.length);
  return paths.slice(start, start + 3);
}
// Keys are hashes of exact, sorted catalogue parameters. Counts and scope form a stable role-specific
// snapshot; directory labels, contact details and arbitrary browser values are never copied to the receipt.
export function dashboardManifest(role, d) {
  assert(['director', 'observer'].includes(role));
  const list = [];
  function add(filter, count) {
    assert(Number.isSafeInteger(count) && count >= 0);
    for (const value of Object.values(filter)) assert(typeof value === 'string' && value.length > 0);
    const wanted = new URLSearchParams({ ...filter, ...(role === 'director' ? { register: 'published' } : {}) });
    wanted.sort();
    const query = wanted.toString();
    list.push({ key: sha(query), count, query });
  }
  add({}, d.total);
  add({ surveyed: 'true' }, d.siteSurveyed);
  add({ unifiedRegister: 'true' }, d.unifiedRegister);
  function entries(object) {
    assert(object && typeof object === 'object' && !Array.isArray(object));
    return Object.entries(object);
  }
  // These eight tiles are fixed in the web/catalog contract, even at zero. A missing tile cannot shrink the ledger.
  for (const [kind, obj, keys] of [
    ['updateStatus', d.updateStatus, ['active', 'outdated', 'unresponsive']],
    ['tier', d.tier, ['tier_1', 'tier_2']],
  ]) {
    const pairs = entries(obj);
    assert.deepEqual(pairs.map(([k]) => k).sort(), keys);
    for (const [value, n] of pairs) add({ [kind]: value }, n);
  }
  assert(Array.isArray(d.byRegion) && Array.isArray(d.byCommodityGroup));
  for (const v of d.byRegion) add({ region: v.region }, v.count);
  for (const v of d.byCommodityGroup) {
    assert(['A', 'B', 'C', 'D', 'E'].includes(v.group));
    add({ group: v.group }, v.count);
  }
  list.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  assert.equal(new Set(list.map((v) => v.key)).size, list.length, 'Repeated dashboard destination');
  const digest = sha([role, ...list.map((v) => v.key + ':' + v.count)].join('\n'));
  return { digest, records: list };
}
export function dashboardSlice(manifest, index, expectedDigest) {
  assert(Number.isSafeInteger(index) && index >= 0 && index * 2 < manifest.records.length);
  if (index === 0) assert.equal(expectedDigest, undefined);
  else assert.equal(manifest.digest, expectedDigest, 'Dashboard data changed');
  return manifest.records.slice(index * 2, index * 2 + 2);
}

export async function checkDashboardLinks(s, group, base, nav) {
  const { page, role } = s;
  const [r] = await Promise.all([
    page.waitForResponse(
      (r) =>
        r.request().method() === 'GET' &&
        new URL(r.url()).origin === base &&
        new URL(r.url()).pathname === '/api/v1/dashboard',
    ),
    page.goto(base + '/dashboard'),
  ]);
  assert.equal(r.status(), 200);
  const d = await r.json();
  if (group) await assertRoleMenu(page, nav, '/dashboard');
  const m = dashboardManifest(role, d);
  const cases = group ? dashboardSlice(m, group.index, group.digest) : m.records;
  const checked = [];
  for (const { key, query, count } of cases) {
    if (checked.length) await page.goBack();
    await page.locator("#main-content a[href^='/catalog']").first().waitFor();
    const wanted = new URLSearchParams(query);
    const hrefs = await page
      .locator("#main-content a[href^='/catalog']")
      .filter({ visible: true })
      .evaluateAll((ns) => ns.map((n) => n.getAttribute('href')));
    const observed = hrefs.map((h) => {
      const u = new URL(h, base);
      assert.equal(u.origin, base);
      assert.equal(u.pathname, '/catalog');
      u.searchParams.sort();
      return u.searchParams.toString();
    });
    assert.deepEqual(
      observed.sort(),
      m.records.map((v) => v.query).sort(),
      'Rendered dashboard links differ from the complete snapshot',
    );
    const href = hrefs.find((h) => {
      const u = new URL(h, base);
      u.searchParams.sort();
      return u.pathname === '/catalog' && u.searchParams.toString() === wanted.toString();
    });
    assert(href, 'Dashboard figure must have an exact, scoped drilldown');
    const link = page
      .locator('#main-content a')
      .filter({ visible: true })
      .and(page.locator('a[href=' + JSON.stringify(href) + ']'))
      .first();
    const label = link.locator('.tabular-nums');
    assert.equal(await label.count(), 1);
    const formatted = await page.evaluate(
      (n) => new Intl.NumberFormat(document.documentElement.lang || navigator.language).format(n),
      count,
    );
    const normalized = (x) => x.trim().replaceAll(/[\u00a0\u202f]/gu, ' ');
    assert.equal(
      normalized(await label.innerText()),
      normalized(formatted),
      'Rendered figure differs from its snapshot',
    );
    const [search] = await Promise.all([
      page.waitForResponse((r) => {
        const u = new URL(r.url());
        return (
          r.request().method() === 'GET' &&
          u.origin === base &&
          u.pathname === '/api/v1/catalog/search' &&
          ['surveyed', 'unifiedRegister', 'updateStatus', 'tier', 'region', 'group', 'register'].every(
            (k) => u.searchParams.getAll(k).length === wanted.getAll(k).length,
          ) &&
          [...wanted].every(([k, v]) => u.searchParams.get(k) === v)
        );
      }),
      link.click(),
    ]);
    assert.equal(search.status(), 200);
    assert.equal((await search.json()).total, count);
    checked.push(key);
  }
  if (group) {
    const response = await page.evaluate(async () => {
      const r = await fetch('/api/v1/dashboard', { cache: 'no-store', redirect: 'error' });
      return { status: r.status, data: await r.json() };
    });
    assert.equal(response.status, 200);
    assert.equal(dashboardManifest(role, response.data).digest, m.digest, 'Dashboard data changed during the group');
  }
  return {
    verified: checked.length,
    published: d.total,
    ...(group ? { digest: m.digest, manifest: m.records.map(({ key, count }) => ({ key, count })), checked } : {}),
  };
}
