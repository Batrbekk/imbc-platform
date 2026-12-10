// ABAY-OP-03..09. Only generated records and locally intercepted requests.
import assert from 'node:assert/strict';
import path from 'node:path';
import { companyCards } from './diligence-visual-fixtures.mjs';

export function makeNotesFixtures(id, company, item, data) {
  const ref = (n, code, ru, kk, en) => ({ id: id(n), code, names: { ru, kk, en } });
  const planning = ref(21, 'planning', 'Планирование', 'Жоспарлау', 'Planning'),
    active = ref(22, 'in_process', 'В работе', 'Жұмыс үстінде', 'In progress');
  const cable = ref(23, 'cables', 'Кабели', 'Кабельдер', 'Cables'),
    valve = ref(24, 'valves', 'Клапаны', 'Клапандар', 'Valves');
  const rows = [planning, active].map((stage, i) => ({
    id: id(31 + i),
    scopeDescription: i ? 'Cable QA' : 'Valve QA',
    status: stage,
    regions: [],
    commodityTypes: [i ? cable : valve],
    potential: i ? 'low' : 'high',
    plannedLaunch: '2028',
    manufacturerProfileId: null,
    company: { id: id(3), name: company.name },
    commodityGroups: [],
    lastUpdatedOn: '2026-11-01',
  }));
  for (const g of data.reference.COMMODITY_GROUPS) {
    g.count = g.id === 'A' ? 1 : 0;
  }
  data.lps = rows.map((r) => ({
    id: r.id,
    company: r.company.name,
    scope: r.scopeDescription,
    stage: r.status.code,
    potential: r.potential,
    regions: [],
    productTypes: [r.commodityTypes[0].names.ru],
    plannedLaunch: '2028',
    classification: '',
    lastUpdatedOn: r.lastUpdatedOn,
    attachments: [],
  }));
  const phone = '+77000000023',
    person = 'QA Contact',
    email = 'contact@fixture.local';
  // The old prototype has one displayed card per contact and no merged-number model.
  company.contacts = [
    { name: person, role: 'Техническая', phone, email },
    { name: 'QA Supply', role: 'Lead · Коммерческая', phone: '+77000000024' },
    { name: 'QA Custom', role: 'QA Custom Area' },
    { name: 'QA One; QA Two', role: 'Коммерческая', phone: '+77000000025' },
  ];
  company.products = [];
  const { certificateTypes, productSummary, ...base } = item;
  const card = companyCards(
    {
      ...base,
      region: 'KZ-ATY',
      commodityGroups: ['A'],
      tnvedCodes: [],
      headcountTotal: null,
      certificates: [],
      unifiedRegister: false,
      companyPhone: null,
      companyEmail: null,
    },
    id,
  ).operator;
  card.verifiedSections.contacts.contacts = [
    {
      fullName: person,
      position: null,
      phone,
      email,
      roleId: id(33),
      role: { ...ref(33, 'technical', 'Техническая', 'Техникалық', 'Technical'), retired: false },
    },
  ];
  card.region = '';
  card.regions = [];
  const extra = (fullName, position, phone, role) => ({
    fullName,
    position,
    phone,
    email: null,
    roleId: role.id,
    role: { ...role, retired: false },
  });
  const com = ref(34, 'commercial', 'Коммерческая', 'Коммерциялық', 'Commercial');
  card.verifiedSections.contacts.contacts.push(
    extra('QA Supply', 'Lead', '+77000000024', com),
    extra('QA Custom', null, null, {
      ...com,
      names: { ru: 'QA Custom Area', kk: 'QA Custom Area', en: 'QA Custom Area' },
    }),
    extra('QA One; QA Two', null, '+77000000025', com),
    extra('QA One; QA Two', null, '+77000000026', com),
  );
  return { phone, person, card, planning, cable, valve, rows };
}
export function notesPayload(u, fx) {
  const p = u.pathname,
    q = u.searchParams,
    root = '/api/v1/lps/operator/projects';
  if (p === '/api/v1/catalog/companies/' + fx.card.profileId) return fx.card;
  if (p === '/api/v1/inquiries')
    return {
      items: [],
      total: 0,
      offset: 0,
      limit: 20,
      tabs: { all: 0, incoming: 0, outgoing: 0 },
      kpis: { all: 0, waiting: 0, replied: 0, private: 0 },
      unreadCount: 0,
      unreadRepliedCount: 0,
      authors: [],
      asOf: '2026-12-01T00:00:00Z',
    };
  if (p === '/api/v1/catalog/subscriptions/workspace' || p === '/api/v1/catalog/subscriptions/history')
    return { items: [], total: 0, unfilteredTotal: 0, asOf: '2026-12-01T00:00:00Z' };
  if (p === '/api/v1/news')
    return { items: [], total: 0, offset: 0, limit: 20, nextCursor: null, companies: [], categories: [] };
  if (p === root || p === root + '/overview') {
    const within = (key, value) => !q.has(key) || q.getAll(key).includes(value);
    const rows = fx.rows.filter(
      (r) =>
        within('statusIds', r.status.id) &&
        within('commodityTypeIds', r.commodityTypes[0].id) &&
        within('potentials', r.potential) &&
        (!q.get('q') || r.scopeDescription.toLowerCase().includes(q.get('q').toLowerCase())),
    );
    const buckets = (values) =>
      Array.from(new Map(values.map((r) => [r.id, r])).values()).map((reference) => ({
        reference,
        count: values.filter((v) => v.id === reference.id).length,
      }));
    if (p === root) return { items: rows, total: rows.length, offset: 0, limit: 20 };
    return {
      totalEntries: rows.length,
      totalCompanies: rows.length ? 1 : 0,
      statuses: buckets(rows.map((r) => r.status)),
      commodityGroups: [],
      regions: [],
      commodityTypes: buckets(rows.map((r) => r.commodityTypes[0])),
      potentialByStatus: rows.map((r) => ({ statusId: r.status.id, potential: r.potential, count: 1 })),
    };
  }
  return null;
}
export async function reviewNotes({ proto, page, ctx, C, R, out, fx, width, lang, pairs, delay, before = false }) {
  const got = [],
    snap = async (p, sel, id, version) => {
      const loc = p.locator(sel).first();
      await loc.waitFor();
      await loc.scrollIntoViewIfNeeded();
      await p.evaluate(() => document.fonts.ready);
      const file = [id, lang, width, version].join('-') + '.png';
      await loc.screenshot({ path: path.join(out, file), animations: 'disabled' });
      return file;
    };
  const pair = async (id, selector, other = selector) =>
    pairs.push([await snap(proto, selector, id, 'reference'), await snap(page, other, id, 'candidate')]);
  const visit = async (url, api, id, sel) => {
    const remove = delay.hold(api);
    try {
      await page.goto(C + url);
      await page.locator(sel).first().waitFor();
      got.push({ loading: id });
      if (lang === 'ru') await snap(page, sel, 'loading-' + id, 'candidate');
    } finally {
      remove();
    }
  };
  // Separate the list and summary answers: rendering both a table and its skeleton is a real loading defect.
  if (before) {
    const release = delay.hold('/lps/operator/projects/overview');
    try {
      await page.goto(C + '/lps/operator');
      await page.locator('[data-open-lps]').first().waitFor();
      assert.ok(await page.locator('#op04-data-container .skeleton-state').count());
      await snap(page, '#op04-data-container', 'duplicate-loading', 'before');
    } finally {
      release();
    }
    return { width, lang, before: true };
  }
  await visit('/dashboard', 'dashboard/overview', 'overview', '[data-overview-skeleton]');
  await page.locator('#donut-slices-layer [data-group-click=A]').waitFor();
  await page.locator('#donut-slices-layer').scrollIntoViewIfNeeded();
  const rect = await page.locator('#donut-slices-layer [data-group-click=A]').evaluate((el) => {
    const pt = el.getPointAtLength(el.getTotalLength() / 8).matrixTransform(el.getScreenCTM());
    return { x: pt.x, y: pt.y };
  });
  await page.mouse.move(rect.x, rect.y);
  await page.getByRole('tooltip').waitFor();
  const tip = await page.getByRole('tooltip').innerText();
  assert.ok(tip.length > 2);
  const chart = '#donut-group-rows';
  await pair(
    'groups',
    chart + ' >> xpath=ancestor::*[contains(concat(" ",normalize-space(@class)," ")," imbc-card ")][1]',
  );
  await page.locator('[data-overview-group-remainder]').click();
  await page.waitForURL((u) => u.searchParams.get('group') === 'none');
  await page.locator('[data-overview-group-remainder][aria-pressed=true]').waitFor();
  await snap(page, '[data-overview-group-remainder]', 'ungrouped-selected', 'candidate');
  await page.locator('#kpi-manufacturers a').click();
  await page.waitForURL('**/catalog?**');
  assert.equal(new URL(page.url()).searchParams.get('group'), 'none');
  await page.locator('[data-fa=filter][data-fv="catalogue|group"]').filter({ hasText: 'A–E' }).first().waitFor();
  await visit('/catalog', 'catalog/search', 'catalog', '.skeleton-state');
  await page.getByText('Synthetic Mashzavod', { exact: true }).first().waitFor();
  await visit(
    '/companies/' + fx.card.profileId,
    'catalog/companies/' + fx.card.profileId,
    'profile',
    '.profile-page .skeleton-card',
  );
  const contacts = page.locator('[data-profile-contacts]');
  await contacts.waitFor();
  await proto.evaluate(
    ({ id }) => {
      window.abayWorkspace.renderCompanyProfile(id, RBAC.capabilities('operator'), new URLSearchParams());
      I18N.localize(document.body);
    },
    { id: fx.card.profileId },
  );
  const card = contacts.locator('article').filter({ hasText: fx.person });
  await card.waitFor();
  const labels = {
    ru: ['Техническая часть', 'Скопировать номер'],
    kk: ['Техникалық бағыт', 'Телефон нөмірін көшіру'],
    en: ['Technical matters', 'Copy phone number'],
  }[lang];
  await card.getByText(labels[0], { exact: true }).waitFor();
  const copy = card.getByRole('button', { name: labels[1], exact: true });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: C });
  await copy.click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), fx.phone);
  await card.getByRole('button', { name: labels[1] }).blur();
  await page.mouse.move(1, 1);
  await pair('contacts', '.profile-contact-card');
  await contacts
    .getByText('Lead · ' + { ru: 'Коммерческая часть', kk: 'Коммерциялық бағыт', en: 'Commercial matters' }[lang], {
      exact: true,
    })
    .waitFor();
  await contacts.getByText('QA Custom Area', { exact: true }).waitFor();
  const multi = contacts.locator('[data-contact-merged]').first();
  await multi.waitFor();
  for (const number of ['+77000000025', '+77000000026']) {
    const action = multi.getByRole('button', { name: labels[1] + ': ' + number });
    await action.getByText(labels[1], { exact: true }).waitFor();
    await action.click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), number);
  }
  const pdf = page.locator('[data-fa=profile-pdf-download]:visible').first();
  await pdf.scrollIntoViewIfNeeded();
  assert.ok(await pdf.isVisible());
  assert.match(await pdf.innerText(), /PDF/i);
  await pair('profile-actions', '.profile-header');
  got.push({ pdfAction: true, phoneCopied: true, multipleNumbers: 2, customRolePreserved: true, tip });
  const release = delay.hold('/lps/operator/projects/overview');
  try {
    await page.goto(C + '/lps/operator');
    await page.locator('[data-open-lps]').first().waitFor();
    assert.equal(await page.locator('#op04-data-container .skeleton-state').count(), 0);
    await page.locator('[data-project-summary-loading]').waitFor();
    if (lang === 'ru') {
      await snap(page, '#view-op04', 'independent-loading', 'candidate');
      await snap(page, '#op04-data-container', 'independent-table', 'candidate');
    }
  } finally {
    release();
  }
  await page.locator('#op04-kpi-strip').waitFor();
  await proto.evaluate(() => {
    window.abayWorkspace.renderLps(RBAC.capabilities('operator'));
    I18N.localize(document.body);
  });
  await pair('project-summary', '#op04-lps-summary');
  const total = page.locator('#op04-kpi-strip button').first();
  await page.locator('#op04-kpi-strip button').nth(1).click();
  await page.waitForURL((u) => u.searchParams.get('statusIds') === fx.planning.id);
  await page.waitForFunction(() => document.querySelector('#op04-kpi-strip button .kpi-number')?.textContent === '1');
  const type = page.locator('[data-fa=filter][data-fv=op04-type]');
  await type.click();
  const choice = (id) => page.locator('[data-facet-option="' + id + '"]');
  await choice(fx.cable.id).locator('input:disabled').waitFor();
  assert.equal(await choice(fx.cable.id).locator('[data-facet-count]').innerText(), '0');
  assert.equal(await choice(fx.valve.id).locator('[data-facet-count]').innerText(), '1');
  await proto.locator('#op04-kpi-strip [data-lps-dashboard-filter=stage][data-lps-value=planning]').click();
  await proto.locator('#op04-type-btn').click();
  await pair('project-choices', '#op04-type-popover', '[data-final-pop]:visible');
  await page.keyboard.press('Escape');
  await total.click();
  await page.waitForURL((u) => !u.searchParams.has('statusIds'));
  await page.waitForFunction(() => document.querySelector('#op04-kpi-strip button .kpi-number')?.textContent === '2');
  await type.click();
  await choice(fx.cable.id).locator('[data-facet-count]').waitFor();
  assert.equal(await choice(fx.cable.id).locator('[data-facet-count]').innerText(), '1');
  await page.goto(C + '/lps/operator?statusIds=' + fx.planning.id + '&commodityTypeIds=' + fx.cable.id);
  await page.locator('#op04-kpi-strip').waitFor();
  await type.click();
  const checked = choice(fx.cable.id).locator('input');
  await choice(fx.cable.id).locator('[data-facet-count]').waitFor();
  assert.equal(await choice(fx.cable.id).locator('[data-facet-count]').innerText(), '0');
  assert.ok((await checked.isChecked()) && (await checked.isEnabled()));
  await checked.click();
  await page.waitForURL(
    (u) => !u.searchParams.has('commodityTypeIds') && u.searchParams.get('statusIds') === fx.planning.id,
  );
  if (lang === 'ru' && width === 1152) {
    for (const [url, api, name, selector, ready] of [
      [
        '/operator/requests',
        '/v1/inquiries',
        'requests',
        '[data-screen=OP-05] .skeleton-state',
        '[data-screen=OP-05] .empty-state',
      ],
      [
        '/catalog/subscriptions',
        '/catalog/subscriptions/workspace',
        'subscriptions',
        'main p[role=status]',
        '[data-cabinet-result=catalog-subscriptions]',
      ],
      ['/news', '/v1/news', 'news', '[data-screen=OP-07] .skeleton-grid', '[data-cabinet-result=news-feed]'],
    ]) {
      await visit(url, api, name, selector);
      await page.locator(ready).first().waitFor();
    }
  }
  return {
    width,
    lang,
    checks: got,
    filteredTotal: 1,
    portfolioTotalAfterReset: 2,
    cablesWhilePlanning: 0,
    cablesAfterReset: 1,
    selectedZeroRemovable: true,
  };
}
