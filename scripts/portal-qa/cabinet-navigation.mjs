import assert from 'node:assert/strict';

// Expected public navigation for the six configured test roles. Never derive this list from rendered links.
const links = {
  operator: ['/dashboard', '/catalog', '/lps/operator', '/operator/requests', '/catalog/subscriptions'],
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
