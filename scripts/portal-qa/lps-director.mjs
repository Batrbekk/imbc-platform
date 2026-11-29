// Local Compose or an isolated staging loopback tunnel only. Sign in as two separate .local demo users.
// PORTAL_WRITE_CASE=lps-director-operator PORTAL_ENV_FILE=... PORTAL_CHROME=... node scripts/portal-qa/lps-director.mjs
// PORTAL_BASE and PORTAL_MAIL select the two loopback endpoints. The normal audit history is retained.
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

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

// Importing these assertions does not load the authenticated runner.
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { runDirectorOperator } = await import('./lps-director-flow.mjs');
  await runDirectorOperator(undefined,{matchesLpsGet, projectDateLabel, searchAndSortProject, checkOperatorPanel});
}
