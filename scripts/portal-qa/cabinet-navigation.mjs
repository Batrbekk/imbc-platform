import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

// Expected public navigation for the six configured test roles. Never derive this list from rendered links.
const links = {
  operator: ['/dashboard', '/catalog', '/lps/operator', '/operator/requests', '/catalog/subscriptions', '/news'],
  observer: ['/dashboard', '/catalog', '/lps'],
  director: ['/dashboard', '/catalog', '/lps', '/admin/audit'],
  expert: ['/imbc/overview','/reviews', '/catalog','/imbc/due-diligence', '/lps', '/imbc/forecast', '/imbc/requests'],
  administrator: ['/admin/overview','/admin/accounts','/admin/catalog','/admin/content/news','/admin/system','/admin/audit'],
};
export function expectedRoleMenu(role, published) {
  if (role === 'manufacturer') {
    assert.equal(typeof published, 'boolean');
    return [
      '/manufacturer/overview',
      '/profile',
      ...(published ? ['/manufacturer/development', '/manufacturer/forecast', '/technical-requirements'] : []),
      '/manufacturer/requests',
    ];
  }
  assert(Object.hasOwn(links, role));
  return [...links[role]];
}
export function currentMenuItem(nav, pathname) {
  assert(nav.length > 0);
  if(pathname.startsWith('/imbc/forecast/') && nav.includes('/imbc/forecast')) return '/imbc/forecast';
  if (pathname === '/account' || pathname === '/lps/audit') return null;
  if (pathname === '/admin/content/news' || pathname === '/admin/content/help')
    return nav.includes('/admin/content/news') ? '/admin/content/news' : null;
  if(nav.includes('/admin/system')){if(pathname==='/references')return '/admin/system';if(pathname.startsWith('/lps'))return '/admin/catalog';if(pathname==='/admin/nda')return '/admin/content/news';if(pathname==='/admin/migration-invitations'||pathname.startsWith('/admin/reviews'))return '/admin/accounts';}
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
  const updates = entries(d.updateStatus);
  assert.deepEqual(updates.map(([k]) => k).sort(), ['active', 'outdated', 'unresponsive']);
  for (const [updateStatus, count] of updates) add({ updateStatus }, count);
  // The SQL partitions the published population by effective company tier. Only Tier 1 and 2
  // have separate register tiles. The director's Tier 3 badge counts a different population.
  const tiers = entries(d.tier);
  assert.deepEqual(tiers.map(([k]) => k).sort(), ['tier_1', 'tier_2', 'tier_3']);
  assert(tiers.every(([, n]) => Number.isSafeInteger(n) && n >= 0), 'Invalid company tier counts');
  assert.equal(tiers.reduce((sum, [, n]) => sum + n, 0), d.total, 'Company tiers must partition the published register');
  for (const tier of ['tier_1', 'tier_2']) add({ tier }, d.tier[tier]);
  assert(Array.isArray(d.byRegion) && Array.isArray(d.byCommodityGroup));
  for (const v of d.byRegion) add({ region: v.region }, v.count);
  for (const v of d.byCommodityGroup) {
    assert(['A', 'B', 'C', 'D', 'E'].includes(v.group));
    add({ group: v.group }, v.count);
  }
  if (role === 'observer')
    assert.equal(d.tier3Manufacturers, undefined, 'Observer response includes restricted product qualification');
  if (role === 'director') {
    assert(d.tier3Manufacturers >= d.tier.tier_3 && d.tier3Manufacturers <= d.total, 'Tier 3 population must include every Tier 3 company');
    add({ tier: 'tier_3', productTier3: 'true' }, d.tier3Manufacturers);
  }
  if (d.agar?.total > 0) {
    assert(Number.isInteger(d.agar.year) && d.agar.year >= 2000 && d.agar.year <= 9999);
    const year = String(d.agar.year);
    add({ agarYear: year }, d.agar.total);
    for (const status of ['under_assessment', 'recommendations_issued', 'in_implementation', 'ceased']) {
      const count = d.agar.counts[status];
      assert(Number.isSafeInteger(count) && count >= 0);
      if (count) add({ agarYear: year, agarStatus: status }, count);
    }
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
  const { page, role } = s,
    url = '/api/v1/dashboard/overview',
    context = 'x-imbc-catalog-context';
  const matches = (r, path) =>
    r.request().method() === 'GET' && new URL(r.url()).origin === base && new URL(r.url()).pathname === path;
  const normal = (p) => {
    const u = new URLSearchParams(p);
    u.sort();
    return u.toString();
  };
  const open = async () => {
    const [r] = await Promise.all([
      page.waitForResponse(
        (r) => matches(r, url) && ![...new URL(r.url()).searchParams.keys()].some((k) => k !== 'lang'),
      ),
      page.goto(base + '/dashboard'),
    ]);
    assert.equal(r.status(), 200);
    return r;
  };
  const first = await open(),
    proof = await first.request().headerValue(context);
  assert(typeof proof === 'string' && proof.length > 0, 'A scoped dashboard request is required');
  const source = new URL(first.url()),
    data = await first.json(),
    m = dashboardManifest(role, data);
  const cases = group ? dashboardSlice(m, group.index, group.digest) : m.records,
    checked = [];
  const pageRoot = page.locator('#view-op01');
  if (group) await assertRoleMenu(page, nav, '/dashboard');
  const norm = (x) => x.trim().replaceAll(/[\u00a0\u202f]/gu, ' ');
  const formatted = (n) =>
    page.evaluate((v) => new Intl.NumberFormat(document.documentElement.lang || navigator.language).format(v), n);
  for (const { key, query, count } of cases) {
    if (checked.length) {
      const current = await open();
      assert((await current.request().headerValue(context)) === proof, 'Dashboard scope changed');
      assert.equal(
        dashboardManifest(role, await current.json()).digest,
        m.digest,
        'Dashboard data changed during a run',
      );
    }
    await pageRoot.locator('#kpi-manufacturers a').waitFor();
    const wanted = new URLSearchParams(query);
    const field = ['region', 'group'].find((k) => wanted.has(k));
    // The register is collapsed in the source design. Its actual links still cover every live register population.
    const register = pageRoot.locator('details').filter({ has: page.locator('a[href*="unifiedRegister="]') });
    await register.locator('summary').click();
    const destinations = await pageRoot
      .locator('a[href^="/catalog"]')
      .evaluateAll((els) => els.map((e) => e.getAttribute('href')));
    const observed = new Set(
      destinations.map((h) => {
        const u = new URL(h, base);
        assert.equal(u.origin, base);
        assert.equal(u.pathname, '/catalog');
        return normal(u.searchParams);
      }),
    );
    const direct = m.records.filter((v) => {
      const q = new URLSearchParams(v.query);
      return !q.has('region') && !q.has('group');
    });
    assert.deepEqual(
      [...observed].sort(),
      direct.map((x) => x.query).sort(),
      'Rendered dashboard destinations differ from the complete snapshot',
    );
    let link, label;
    if (field) {
      const value = wanted.get(field),
        css = field === 'region' ? 'data-bar-region' : 'data-overview-group';
      const control = pageRoot.locator('button[' + css + '=' + JSON.stringify(value) + ']');
      if (field === 'region' && !(await control.isVisible()))
        await pageRoot.locator('[aria-controls="region-bars-list"]').click();
      const [filtered] = await Promise.all([
        page.waitForResponse(
          (r) =>
            matches(r, url) &&
            normal([...new URL(r.url()).searchParams].filter(([k]) => k !== 'lang')) === normal([[field, value]]),
        ),
        control.click(),
      ]);
      assert((await filtered.request().headerValue(context)) === proof, 'Dashboard filter scope changed');
      assert.equal(filtered.status(), 200);
      assert.equal((await filtered.json()).total, count, 'Filtered dashboard population differs');
      await page.waitForFunction((expected) => {
        const href = document.querySelector('#kpi-manufacturers a')?.getAttribute('href');
        if (!href) return false;
        const params = new URL(href, location.origin).searchParams;
        params.sort();
        return params.toString() === expected;
      }, query);
      link = pageRoot.locator('#kpi-manufacturers a');
      label = link;
    } else if (wanted.has('productTier3')) {
      link = pageRoot.locator('#kpi-tier3-badge');
      label = link;
    } else if (wanted.has('agarYear')) {
      link = pageRoot.locator('a[data-agar-kpi=' + JSON.stringify(wanted.get('agarStatus') || 'all') + ']');
      label = link.locator('strong');
    } else if (wanted.has('surveyed')) {
      link = pageRoot.locator('#op01-audited-card');
      label = link;
    } else if (['tier', 'unifiedRegister', 'updateStatus'].some((k) => wanted.has(k))) {
      const exact = destinations.find((h) => normal(new URL(h, base).searchParams) === query);
      link = register.locator('a[href=' + JSON.stringify(exact) + ']');
      label = link.locator('strong');
    } else {
      link = pageRoot.locator('#kpi-manufacturers a');
      label = link;
    }
    await link.waitFor();
    const allowedHref = await link.getAttribute('href');
    assert.equal(
      normal(new URL(allowedHref, base).searchParams),
      query,
      'Dashboard figure destination has different filters',
    );
    const actual = norm(await label.innerText()),
      target = norm(await formatted(count));
    assert.equal(
      wanted.has('productTier3') ? actual.split(':').at(-1).trim() : actual,
      target,
      'Rendered figure differs from its snapshot',
    );
    const [search] = await Promise.all([
      page.waitForResponse((r) => {
        if (!matches(r, '/api/v1/catalog/search')) return false;
        const p = new URL(r.url()).searchParams;
        p.delete('pageSize');
        return normal(p) === query;
      }),
      link.click(),
    ]);
    assert((await search.request().headerValue(context)) === proof, 'Catalogue scope changed');
    assert.equal(search.status(), 200);
    const catalog = await search.json();
    assert.equal(catalog.total, count, 'Catalogue query differs from the dashboard');
    const where = new URL(page.url());
    assert.equal(where.pathname, '/catalog');
    assert.equal(normal(where.searchParams), query);
    const subtitle = page.locator('[data-screen="OP-02"] .page-header .section-subtitle');
    await subtitle.waitFor();
    const shown = norm(await subtitle.innerText()).match(/^[\d]+(?:[ ,.][\d]{3})*/u)?.[0];
    assert.equal(shown, target, 'Rendered catalogue total differs from its API response');
    checked.push(key);
  }
  if (group) {
    const last = await page.evaluate(
      async ({ url, context, proof }) => {
        const r = await fetch(url, {
          cache: 'no-store',
          redirect: 'error',
          credentials: 'same-origin',
          headers: { [context]: proof },
        });
        return { status: r.status, data: await r.json() };
      },
      { url: source.pathname + source.search, context, proof },
    );
    assert.equal(last.status, 200);
    assert.equal(dashboardManifest(role, last.data).digest, m.digest, 'Dashboard data changed during the group');
  }
  return {
    verified: checked.length,
    published: data.total,
    ...(group ? { digest: m.digest, manifest: m.records.map(({ key, count }) => ({ key, count })), checked } : {}),
  };
}
