// Local Compose or an isolated staging loopback tunnel only. Sign in as two separate .local demo users.
// PORTAL_WRITE_CASE=lps-director-operator PORTAL_ENV_FILE=... PORTAL_CHROME=... node scripts/portal-qa/lps-director.mjs
// PORTAL_BASE and PORTAL_MAIL select the two loopback endpoints. The normal audit history is retained.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import {observeProject,checkProjectAudit} from './phase-b-witness.mjs';

// OP-04 browser assertions shared by the genuine two-role staging run and an offline, synthetic UI receipt.

export function matchesLpsGet(response, origin, path, query = {}) {
  const url = new URL(response.url());
  return (
    url.origin === origin &&
    url.pathname === path &&
    response.request().method() === 'GET' &&
    Object.entries(query).every(
      ([key, value]) => url.searchParams.getAll(key).length === 1 && url.searchParams.get(key) === value,
    )
  );
}
export function projectDateLabel(iso) {
  assert.equal(typeof iso, 'string');
  assert(/^\d{4}-\d{2}-\d{2}$/.test(iso));
  const parsed = new Date(iso + 'T00:00:00Z');
  assert(Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === iso);
  return iso.split('-').reverse().join('.');
}
const listPath = '/api/v1/lps/operator/projects';
const displayRef = ({ names, code }) => names.en || names.kk || names.ru || code;
const exact = (name) => ({ name, exact: true });

export async function searchAndSortProject({ page, origin, project, locale, t }) {
  const search = page.getByRole('searchbox', exact(t.lpsProjects.search));
  const sort = page.locator('#op04-data-container button[data-op04-sort="updated"]');
  for (const [field, direction, act] of [
    ['company', 'asc', () => search.fill(project.scopeDescription)],
    ['lastUpdatedOn', 'asc', () => sort.click()],
    ['lastUpdatedOn', 'desc', () => sort.click()],
  ]) {
    const query = { q: project.scopeDescription, locale, sort: field, direction };
    const [response] = await Promise.all([
      page.waitForResponse((r) => matchesLpsGet(r, origin, listPath, query)),
      act(),
    ]);
    assert.equal(response.status(), 200);
    const address = new URL(page.url());
    assert.equal(address.origin, origin);
    assert.equal(address.pathname, '/lps/operator');
    assert.equal(address.searchParams.get('q'), project.scopeDescription);
    if (field === 'lastUpdatedOn') {
      assert.equal(address.searchParams.get('sort'), field);
      assert.equal(address.searchParams.get('direction'), direction);
    }
    const entries = await response.json();
    assert.equal(entries.total, 1);
    assert.deepEqual(entries.items, [project]);
    if (field === 'lastUpdatedOn') {
      const state = direction === 'asc' ? 'ascending' : 'descending';
      await page
        .getByRole('columnheader')
        .and(page.locator('[aria-sort="' + state + '"]'))
        .getByRole(
          'button',
          exact(t.lpsProjects.updated + ': ' + t.lpsProjects[direction === 'asc' ? 'ascNext' : 'descNext']),
        )
        .waitFor();
    }
  }
}

export async function checkOperatorPanel({ page, origin, project, privateMarker, previousScope, locale, t }) {
  const content = page.locator('#op04-data-container');
  if (!project) {
    await content.getByText(t.lpsOperator.empty, { exact: true }).waitFor();
    assert.equal(await content.getByRole('row').count(), 0);
    return;
  }
  const table = content.getByRole('table');
  const row = table
    .getByRole('row')
    .filter({ has: page.getByText(project.scopeDescription, { exact: true }) });
  await row.getByText(project.company.name, { exact: true }).waitFor();
  await row.getByText(displayRef(project.status), { exact: true }).waitFor();
  await row.getByText(t.lpsProjects.levels[project.potential], { exact: true }).waitFor();
  await row.getByRole('cell', exact(project.plannedLaunch)).waitFor();
  const date = projectDateLabel(project.lastUpdatedOn);
  await row.getByRole('cell', exact(date)).waitFor();
  for (const region of project.regions) await row.getByText(displayRef(region), { exact: true }).waitFor();
  if (previousScope) assert.equal(await content.getByText(previousScope, { exact: true }).count(), 0);
  assert(!(await content.innerText()).includes(privateMarker));

  const trigger = row.getByRole(
    'button',
    exact(t.lpsOperator.openDetails.replace('{company}', project.company.name)),
  );
  const [response] = await Promise.all([
    page.waitForResponse((r) => matchesLpsGet(r, origin, listPath + '/' + project.id, { locale })),
    trigger.click(),
  ]);
  assert.equal(response.status(), 200);
  assert.deepEqual(await response.json(), project);
  const dialog = page.getByRole('dialog', exact(project.company.name));
  assert.equal(await dialog.getAttribute('data-panel-kind'), 'lps-detail');
  for (const text of [project.scopeDescription, project.plannedLaunch, date])
    await dialog.getByText(text, { exact: true }).waitFor();
  assert(!(await dialog.innerText()).includes(privateMarker));
  // This fixture is an unlinked synthetic project: it must not offer a company profile link.
  assert.equal(project.manufacturerProfileId, null);
  assert.equal(await dialog.getByRole('link').count(), 0);
  await dialog.getByRole('button', exact(t.lpsOperator.close)).click();
  await dialog.waitFor({ state: 'hidden' });
}

// NFR-11: importing the attested UI expectations never starts the authenticated QA scenario.
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await runDirectorOperator();

async function runDirectorOperator() {
  if (!['lps-director-operator', 'lps-director'].includes(process.env.PORTAL_WRITE_CASE)) {
    console.error('Set PORTAL_WRITE_CASE=lps-director-operator to run this synthetic two-role write scenario.');
    process.exit(1);
  }

  const phaseB=process.env.PORTAL_PHASE_B_PROOF==='1';
  if(phaseB) assert.notEqual(process.env.PORTAL_QA_SCOPE,'isolated-staging','B4 is a local witness; historical staging remains unchanged');
  const apiRoot = '/api/v1/lps/';
  const locale = 'en';
  const marker = 'SYNTHETIC LPS QA ' + randomUUID();
  const privateMarker = 'SYNTHETIC INTERNAL QA ' + randomUUID();
  const updatedOn = '2026-11-01';
  const launches = { initial: 'Q1 2030', updated: 'Q3 2030' };
  const operatorApis = ['operator/projects', 'operator/entries'].map((path) => apiRoot + path);
  const company = {
    api: apiRoot + 'companies',
    page: '/lps/companies',
    initial: marker + ' Company',
    updated: marker + ' Company Updated',
    attempted: false,
  };
  const entry = {
    api: apiRoot + 'entries',
    page: '/lps',
    initial: marker + ' Project',
    updated: marker + ' Project Updated',
    attempted: false,
  };
  const filters = '?' + new URLSearchParams({ q: marker, limit: '25', locale });
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  const receipt = {
    passed: 0,
    failedStep: 0,
    login: 0,
    createCompany: 0,
    createEntry: 0,
    updateCompany: 0,
    updateEntry: 0,
    deleteEntry: 0,
    deleteCompany: 0,
    entryAfterDelete: 0,
    companyAfterDelete: 0,
    rereadChecks: 0,
    blockedWrites: 0,
    cleanupVerified: 0,
    cleanupUnverified: 0,
    logout: 0,
    operatorLogin: 0,
    operatorLogout: 0,
    operatorAfterCreate: 0,
    operatorAfterUpdate: 0,
    operatorAfterRename: 0,
    operatorAfterDelete: 0,
    operatorProjections: 0,
    operatorStaffRead: 0,
    operatorPrivateChecks: 0,
    operatorSearchAndSort: 0,
    commodityGroupExercised: 0,
  };
  let base, browser, session, operator, observer, page, actorId, permit, t, complete;
  let step = 1;

  function detail(record) {
    assert(uuid.test(record.id));
    return record.api + '/' + record.id;
  }

  function ownedCompany(row) {
    return (
      uuid.test(row?.id) &&
      (!company.id || row.id === company.id) &&
      row.createdBy === actorId &&
      [company.initial, company.updated].includes(row.name)
    );
  }

  function owned(record, row) {
    if (record === company) return ownedCompany(row);
    return (
      uuid.test(row?.id) &&
      (!entry.id || row.id === entry.id) &&
      row.createdBy === actorId &&
      [entry.initial, entry.updated].includes(row.scopeDescription) &&
      !!company.id &&
      row.company?.id === company.id &&
      ownedCompany(row.company)
    );
  }

  async function get(path, client = page) {
    return (await import('./browser.mjs')).scopedApiRequest(client,base + path, { maxRedirects: 0, timeout: 7000, headers: { 'cache-control': 'no-cache' } });
  }

  async function list(record) {
    const response = await get(record.api + filters);
    assert.equal(response.status(), 200);
    const { items, total } = await response.json();
    assert(Array.isArray(items) && total === items.length);
    return items;
  }

  async function read(record) {
    const response = await get(detail(record) + '?locale=' + locale);
    assert.equal(response.status(), 200);
    const row = await response.json();
    assert(owned(record, row));
    return row;
  }

  // A DOM action can issue only the exact pending LPS mutation, once. GETs remain real.
  async function mutate(method, path, status, key, action, checkBody, onSend, onResponse) {
    assert(!permit);
    permit = { method, path, checkBody, onSend, used: false };
    try {
      const [response] = await Promise.all([
        page.waitForResponse((r) => r.url() === base + path && r.request().method() === method),
        action(),
      ]);
      receipt[key] = response.status();
      assert.equal(receipt[key], status);
      assert(permit.used);
      if (onResponse) await onResponse(await response.json());
    } finally {
      permit = undefined;
    }
  }

  function remember(record, data) {
    assert(owned(record, data));
    record.id = data.id;
  }

  const button = (scope, name) => scope.getByRole('button', { name, exact: true });
  const dialog = (name) => page.getByRole('dialog', { name, exact: true });
  const field = (scope, name) => scope.getByRole('textbox', { name, exact: true });
  const save = (scope) => button(scope, t.lps.save).click();
  const rowWith = (label) => phaseB && [entry.initial,entry.updated].includes(label)
    ? page.locator('tr[data-open-lps]').filter({has:page.getByText(label,{exact:true})})
    : page.getByRole('row').filter({ has: page.getByRole('cell', { name: label, exact: true }) });
  const entryAction=async(label,action)=>{
    if(!phaseB)return button(rowWith(label),action).click();
    const record=rowWith(label);assert.equal(await record.getAttribute('data-open-lps'),entry.id);
    await record.locator('#project-open-'+entry.id).click();
    await button(page.locator('[data-panel-kind="lps-detail"]'),action).click();
  };

  async function gotoFiltered(record) {
    // This acceptance case proves the historical full staff table; the normal director landing is the project register.
    const url = base + record.page + '?' + new URLSearchParams({ ...(record===entry && !phaseB?{archive:'1'}:{}), q: marker });
    const [response] = await Promise.all([
      page.waitForResponse(r => matchesLpsGet(r, base, phaseB && record===entry?apiRoot+"director/projects":record.api, { q: marker, locale })),
      page.goto(url),
    ]);
    assert.equal(response.status(), 200);
    await page.waitForURL(url);
  }

  async function select(scope, label, option) {
    await scope.getByRole('combobox', { name: label, exact: true }).click();
    await page.getByRole('option', { name: option, exact: typeof option === 'string' }).click();
  }

  async function referenceChoice(kind) {
    const params = new URLSearchParams({ page: '1', pageSize: '100', lang: locale, scope: 'lps' });
    const response = await get('/api/v1/dictionaries/' + kind + '/choices?' + params);
    assert.equal(response.status(), 200);
    const { items } = await response.json();
    assert(Array.isArray(items));
    const choice = items[0];
    if (choice) assert(uuid.test(choice.id) && typeof choice.code === 'string' && typeof choice.name === 'string');
    return choice;
  }

  const publicRef = ({ id, code, names }) => ({
    id,
    code,
    names: { en: names.en ?? null, kk: names.kk ?? null, ru: names.ru ?? null },
  });

  async function checkOperator(staff, counter, previousScope) {
    const op = operator.page;
    const url = base + '/lps/operator?' + new URLSearchParams({ q: marker });
    const [listFromBrowser] = await Promise.all([
      op.waitForResponse(r => matchesLpsGet(r, base, operatorApis[0], { q: marker, locale })),
      op.goto(url),
    ]);
    assert.equal(listFromBrowser.status(),200);
    await op.waitForURL(url);
    await op.getByRole('heading', { name: t.lpsProjects.title, exact: true }).waitFor();

    // The legacy DTO is the strict seven-field contract; the OP-04 DTO has three documented additions.
    // Compare whole objects (including references and nested company fields) so new leaks will fail the test.
    const legacy = staff && {
      id: staff.id,
      company: { id: staff.company.id, name: staff.company.name },
      scopeDescription: staff.scopeDescription,
      status: publicRef(staff.status),
      commodityGroups: staff.commodityGroups.map(publicRef),
      regions: staff.locations.flatMap(({ region }) => (region ? [publicRef(region)] : [])),
      plannedLaunch: staff.plannedLaunch,
      lastUpdatedOn: staff.lastUpdatedOn,
    };
    const project = staff && {
      ...legacy,
      potential: staff.potential,
      manufacturerProfileId: null,
      commodityTypes: staff.commodityTypes.map(publicRef),
    };
    assert(staff === null || staff.comment === privateMarker);
    const legacyList = await get(operatorApis[1] + filters, op);
    assert.equal(legacyList.status(), 200);
    for (const [index, dto] of [project, legacy].entries()) {
      const path = operatorApis[index] + '/' + entry.id + '?locale=' + locale;
      const list = await (index === 0 ? listFromBrowser : legacyList).json();
      assert.deepEqual(Object.keys(list).sort(), ['items', 'limit', 'offset', 'total']);
      assert.equal(list.total, dto ? 1 : 0);
      assert.deepEqual(list.items, dto ? [dto] : []);
      const detailResponse = await get(path, op);
      assert.equal(detailResponse.status(), dto ? 200 : 404);
      if (dto) assert.deepEqual(await detailResponse.json(), dto);
      receipt.operatorProjections++;
    }

    await checkOperatorPanel({ page: op, origin: base, project, privateMarker, previousScope, locale, t });
    if (project) {
      receipt.operatorPrivateChecks++;
      if (counter === 'operatorAfterCreate') {
        await searchAndSortProject({ page: op, origin: base, project, locale, t });
        receipt.operatorSearchAndSort = 1;
      }
    }
    receipt[counter] = 1;
  }

  async function absent(record, key) {
    receipt[key] = (await get(detail(record) + '?locale=' + locale)).status();
    assert.equal(receipt[key], 404);
    assert.equal((await list(record)).length, 0);
    await gotoFiltered(record);
    if(phaseB && record===entry)await page.locator("#view-op04 .empty-state").waitFor();else await page.getByText(t.lps.noMatches, { exact: true }).waitFor();
    receipt.rereadChecks++;
  }

  // If a create response was lost, a unique marker, exact author and linkage may recover its ID.
  // A conflict, missing proof or ambiguous lookup always fails closed. Never delete by search.
  async function cleanup(record) {
    if (!record.id && !record.attempted) return;
    if (!record.id) {
      for (let attempt = 0; attempt < 6 && !record.id; attempt++) {
        const matches = await list(record);
        if (matches.length) {
          assert.equal(matches.length, 1);
          remember(record, matches[0]);
        } else if (attempt < 5) {
          await delay(475);
        }
      }
      if (!record.id) {
        receipt.cleanupVerified++;
        return;
      }
    }
    const path = detail(record);
    const response = await get(path + '?locale=' + locale);
    if (response.status() !== 404) {
      assert.equal(response.status(), 200);
      assert(owned(record, await response.json()));
      await (await import('./browser.mjs')).assertQaWrite();
      const removed = await (await import('./browser.mjs')).scopedApiRequest(page,base + path, {method:'DELETE',
        headers: { origin: base },
        maxRedirects: 0,
        timeout: 7000,
      });
      assert([204, 404].includes(removed.status()));
      assert.equal((await get(path + '?locale=' + locale)).status(), 404);
    }
    receipt.cleanupVerified++;
  }

  try {
    const runner = await import('./browser.mjs');
    ({ base, browser } = runner);
    // Don't start either user's business steps until both identities are proven, with OTP delivered only to .local.
    const logins = await Promise.allSettled([runner.signIn('director', locale), runner.signIn('operator', locale)]);
    assert(logins.every(({ status }) => status === 'fulfilled'));
    [session, operator] = logins.map(({ value }) => value);
    assert.notEqual(session.context, operator.context);
    assert.notEqual(session.page, operator.page);
    if(phaseB){observer=await runner.signIn('observer',locale);assert(observer.context!==operator.context&&observer.context!==session.context);receipt.phaseB={observerReads:0,observedCsvEvents:0,observerJournalRefused:false};}
    ({ page } = session);
    t = runner.dictionary(locale);
    const [me, opMe] = await Promise.all([get('/api/auth/me'), get('/api/auth/me', operator.page)]);
    assert.equal(me.status(), 200);
    assert.equal(opMe.status(), 200);
    const [{ user }, { user: opUser }] = await Promise.all([me.json(), opMe.json()]);
    assert(
      user?.email === 'director@imbc.local' &&
        user.role === 'director' &&
        user.organizationType === 'imbc' &&
        uuid.test(user.id),
    );
    assert(
      opUser?.email === 'operator@operator.local' &&
        opUser.role === 'operator' &&
        opUser.organizationType === 'operator' &&
        uuid.test(opUser.id) &&
        opUser.id !== user.id,
    );
    actorId = user.id;
    receipt.login = 1;
    receipt.operatorLogin = 1;

    await page.route(
      (url) => url.pathname.startsWith(apiRoot),
      (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== base) return route.abort();
        const method = request.method();
        if (method === 'GET' || method === 'HEAD') return route.fallback();
        const allowed = permit;
        if (allowed && !allowed.used && method === allowed.method && url.pathname === allowed.path && !url.search) {
          try {
            if (!allowed.checkBody || allowed.checkBody(request.postDataJSON())) {
              allowed.used = true;
              allowed.onSend?.();
              return route.fallback();
            }
          } catch {
            // Malformed or unexpected writes must never reach the test stack.
          }
        }
        receipt.blockedWrites++;
        return route.abort();
      },
    );

    // 2: Check the unique test label is unused, then create the company through the director UI.
    step = 2;
    assert.equal((await list(company)).length, 0);
    assert.equal((await list(entry)).length, 0);
    await gotoFiltered(company);
    await button(page, t.lps.newCompany).click();
    const newCompany = dialog(t.lps.newCompany);
    await field(newCompany, t.lps.companyNameRequired).fill(company.initial);
    await mutate(
      'POST',
      company.api,
      201,
      'createCompany',
      () => save(newCompany),
      (data) => data?.name === company.initial && data.countryIds?.length === 0,
      () => {
        company.attempted = true;
      },
      (data) => remember(company, data),
    );
    await newCompany.waitFor({ state: 'hidden' });
    await gotoFiltered(company);
    await rowWith(company.initial).waitFor();
    assert.equal((await read(company)).name, company.initial);
    receipt.rereadChecks++;

    // 3: Create a project linked to that exact company. No contacts or real profile are attached.
    step = 3;
    await gotoFiltered(entry);
    await button(page, t.lps.newEntry).click();
    const newEntry = dialog(t.lps.newEntry);
    const available = page.waitForResponse(r => matchesLpsGet(r, base, company.api, { q: marker, locale }));
    await field(newEntry, t.lps.companySearch).fill(marker);
    const choices = await available;
    assert.equal(choices.status(),200);
    const result = await choices.json();
    assert.equal(result.items?.length, 1);
    assert(ownedCompany(result.items[0]));
    await select(newEntry, t.lps.companyRequired, new RegExp('^' + company.initial + ' · '));
    await select(newEntry, t.lps.statusRequired, /^planning — /);
    await field(newEntry, t.lps.scopeRequired).fill(entry.initial);
    await field(newEntry, t.lps.columns.comment).fill(privateMarker);
    await field(newEntry, t.lps.columns.plannedLaunch).fill(launches.initial);
    await newEntry.locator('input[type=date]').fill(updatedOn);
    await select(newEntry, t.lpsProjects.potential, t.lpsProjects.levels.high);
    const [region, commodity] = await Promise.all([referenceChoice('region'), referenceChoice('commodity_type')]);
    assert(region);
    await button(newEntry, t.lps.addLocation).click();
    await select(newEntry, t.lps.columns.regions, region.code + ' — ' + region.name);
    if (commodity) {
      const label = t.lps.addReference.replace('{label}', t.lps.columns.commodityTypes);
      await select(newEntry, label, commodity.code + ' — ' + commodity.name);
    }
    await mutate(
      'POST',
      entry.api,
      201,
      'createEntry',
      () => save(newEntry),
      (data) =>
        data?.companyId === company.id &&
        data.scopeDescription === entry.initial &&
        data.potential === 'high' &&
        data.plannedLaunch === launches.initial &&
        data.comment === privateMarker &&
        data.contacts?.length === 0 &&
        !data.manufacturerProfileId,
      () => {
        entry.attempted = true;
      },
      (data) => remember(entry, data),
    );
    await newEntry.waitFor({ state: 'hidden' });
    await gotoFiltered(entry);
    await rowWith(entry.initial).waitFor();
    const made = await read(entry);
    assert.equal(made.scopeDescription, entry.initial);
    assert.equal(made.potential, 'high');
    assert.equal(made.plannedLaunch, launches.initial);
    assert.equal(made.lastUpdatedOn, updatedOn);
    assert.equal(made.locations[0]?.region.id, region.id);
    if (commodity) {
      assert.equal(made.commodityTypes[0]?.id, commodity.id);
      assert.equal(made.commodityGroups.length, 1);
      receipt.commodityGroupExercised = 1;
    }
    receipt.rereadChecks++;

    step = 30;
    receipt.operatorStaffRead = (await get(detail(entry) + '?locale=' + locale, operator.page)).status();
    assert.equal(receipt.operatorStaffRead, 403);
    await checkOperator(made, 'operatorAfterCreate');
    if(phaseB){await observeProject({base,page:observer.page,marker,id:entry.id,expected:made,privateMarker});receipt.phaseB.observerReads++;}

    // 4: Edit only the exact linked project and re-read it after navigation.
    step = 4;
    await entryAction(entry.initial,t.lps.edit);
    const editEntry = dialog(t.lps.editEntry);
    await field(editEntry, t.lps.scopeRequired).fill(entry.updated);
    await field(editEntry, t.lps.columns.plannedLaunch).fill(launches.updated);
    await select(editEntry, t.lpsProjects.potential, t.lpsProjects.levels.medium);
    await mutate(
      'PUT',
      detail(entry),
      200,
      'updateEntry',
      () => save(editEntry),
      (data) =>
        data?.companyId === company.id &&
        data.scopeDescription === entry.updated &&
        data.potential === 'medium' &&
        data.plannedLaunch === launches.updated &&
        data.comment === privateMarker &&
        data.contacts?.length === 0 &&
        !data.manufacturerProfileId,
      undefined,
      (data) => {
        assert(owned(entry, data));
      },
    );
    await editEntry.waitFor({ state: 'hidden' });
    await gotoFiltered(entry);
    await rowWith(entry.updated).waitFor();
    assert.equal(await rowWith(entry.initial).count(), 0);
    const changed = await read(entry);
    assert.equal(changed.scopeDescription, entry.updated);
    assert.equal(changed.potential, 'medium');
    assert.equal(changed.plannedLaunch, launches.updated);
    receipt.rereadChecks++;
    step = 40;
    await checkOperator(changed, 'operatorAfterUpdate', entry.initial);
    if(phaseB){await observeProject({base,page:observer.page,marker,id:entry.id,expected:changed,privateMarker});receipt.phaseB.observerReads++;}

    // 5: Rename the owned company and confirm the project displays the joined name after reload.
    step = 5;
    await gotoFiltered(company);
    await button(rowWith(company.initial), t.lps.edit).click();
    const editCompany = dialog(t.lps.editCompany);
    await field(editCompany, t.lps.companyNameRequired).fill(company.updated);
    await mutate(
      'PUT',
      detail(company),
      200,
      'updateCompany',
      () => save(editCompany),
      (data) => data?.name === company.updated && data.countryIds?.length === 0,
      undefined,
      (data) => {
        assert(ownedCompany(data));
      },
    );
    await editCompany.waitFor({ state: 'hidden' });
    await gotoFiltered(company);
    await rowWith(company.updated).waitFor();
    assert.equal(await rowWith(company.initial).count(), 0);
    assert.equal((await read(company)).name, company.updated);
    await gotoFiltered(entry);
    await rowWith(entry.updated).getByText(company.updated, { exact: true }).waitFor();
    const renamed = await read(entry);
    assert.equal(renamed.company.name, company.updated);
    receipt.rereadChecks++;
    step = 50;
    await checkOperator(renamed, 'operatorAfterRename');
    if(phaseB){await observeProject({base,page:observer.page,marker,id:entry.id,expected:renamed,privateMarker});receipt.phaseB.observerReads++;}

    // 6–7: Delete the verified IDs in dependency order; both lists and detail GETs must agree.
    step = 6;
    await entryAction(entry.updated,t.lps.delete);
    const deleteEntry = dialog(t.lps.deleteEntry);
    await deleteEntry.getByText(company.updated + ' — ' + entry.updated, { exact: true }).waitFor();
    await mutate('DELETE', detail(entry), 204, 'deleteEntry', () => button(deleteEntry, t.lps.delete).click());
    await deleteEntry.waitFor({ state: 'hidden' });
    await absent(entry, 'entryAfterDelete');
    step = 60;
    await checkOperator(null, 'operatorAfterDelete');
    if(phaseB){await observeProject({base,page:observer.page,marker,id:entry.id,expected:null,privateMarker});receipt.phaseB.observerReads++;}

    step = 7;
    await gotoFiltered(company);
    assert.equal((await read(company)).name, company.updated);
    await button(rowWith(company.updated), t.lps.delete).click();
    const deleteCompany = dialog(t.lps.deleteCompany);
    await deleteCompany.getByText(company.updated, { exact: true }).waitFor();
    await mutate('DELETE', detail(company), 204, 'deleteCompany', () => button(deleteCompany, t.lps.delete).click());
    await deleteCompany.waitFor({ state: 'hidden' });
    await absent(company, 'companyAfterDelete');
    complete = true;
    if(phaseB){
      step=70;receipt.phaseB.observedCsvEvents=await checkProjectAudit({base,page,id:entry.id,actorId,privateMarker});
      await Promise.all([observer.page.waitForURL(base+'/dashboard'),observer.page.goto(base+'/admin/audit')]);
      await observer.page.locator('#view-op01 #kpi-manufacturers a').waitFor();
      assert.equal(await observer.page.locator('[data-screen="GD-audit"]').count(),0);receipt.phaseB.observerJournalRefused=true;
    }

    step = 8;
    const signingOut = await Promise.allSettled([runner.signOut(session), runner.signOut(operator), ...(observer?[runner.signOut(observer)]:[])]);
    assert(signingOut.every(({ status }) => status === 'fulfilled'));
    receipt.logout = 1;
    receipt.operatorLogout = 1;
    assert.equal(receipt.blockedWrites, 0);
    assert.equal(receipt.operatorSearchAndSort, 1);
    receipt.passed = 1;
  } catch {
    receipt.failedStep = step;
    if (actorId && !complete) {
      for (const record of [entry, company]) {
        try {
          await cleanup(record);
        } catch {
          receipt.cleanupUnverified++;
          // If deletion of the potentially dependent project is uncertain, do not delete the company.
          if (record === entry && company.attempted) receipt.cleanupUnverified++;
          break;
        }
      }
    }
  } finally {
    await browser?.close().catch(() => { receipt.scopeCloseFailed = 1; receipt.passed = 0; process.exitCode = 1; });
  }

  if (process.env.PORTAL_RECEIPT) {
    try {
      writeFileSync(process.env.PORTAL_RECEIPT, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    } catch {
      console.error('The QA receipt file could not be written.');
      process.exitCode = 1;
    }
  }
  console.log(JSON.stringify(receipt));
  if (!receipt.passed) process.exitCode = 1;
}
