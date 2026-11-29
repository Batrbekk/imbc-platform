// B4: read-only observations attached to the uniquely named project from the isolated LPS round trip.
import assert from 'node:assert/strict';
const audit = '/api/v1/audit/director/events';
const publicKeys =
  'id companyName scopeDescription status regions commodityTypes potential plannedLaunch manufacturerProfileId'
    .split(' ')
    .sort();
const header = 'x-imbc-catalog-context';
const match = (r, base, path) =>
  r.request().method() === 'GET' && new URL(r.url()).origin === base && new URL(r.url()).pathname === path;
const caseUrl = (base, path, criteria) => base + path + '?' + new URLSearchParams(criteria);

export function csvRows(bytes) {
  const s = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const rows = [];
  let row = [],
    cell = '',
    quoted = false,
    closed = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          quoted = false;
          closed = true;
        }
      } else cell += c;
      continue;
    }
    if (c === '"') {
      assert(!closed && cell.length === 0);
      quoted = true;
      continue;
    }
    if (c === ',' || c === '\r' || c === '\n') {
      row.push(cell);
      cell = '';
      closed = false;
      if (c !== ',') {
        if (c === '\r' && s[i + 1] === '\n') i++;
        rows.push(row);
        row = [];
      }
      continue;
    }
    assert(!closed);
    cell += c;
  }
  assert(!quoted);
  if (cell !== '' || closed || row.length) rows.push([...row, cell]);
  return rows;
}
export async function observeProject({ base, page, marker, id, expected, privateMarker }) {
  const project = '/api/v1/lps/observer/projects';
  const [res] = await Promise.all([
    page.waitForResponse((r) => match(r, base, project) && new URL(r.url()).searchParams.get('q') === marker),
    page.goto(caseUrl(base, '/lps', { q: marker })),
  ]);
  assert.equal(res.status(), 200);
  const list = await res.json();
  assert.equal(list.total, expected ? 1 : 0);
  assert.equal(list.items.length, list.total);
  assert(!JSON.stringify(list).includes(privateMarker));
  assert(await res.request().headerValue(header));
  if (!expected) {
    await page.locator('#view-op04 .empty-state').waitFor();
    return;
  }
  const row = list.items[0];
  assert.deepEqual(Object.keys(row).sort(), publicKeys);
  assert.equal(row.id, id);
  assert.equal(row.scopeDescription, expected.scopeDescription);
  assert.equal(row.companyName, expected.company.name);
  assert.equal(row.manufacturerProfileId, null);
  const [detail] = await Promise.all([
    page.waitForResponse((r) => match(r, base, project + '/' + id)),
    page.locator('#project-open-' + id).click(),
  ]);
  assert.equal(detail.status(), 200);
  assert.deepEqual(await detail.json(), row);
  const panel = page.locator('[data-panel-kind="lps-detail"]');
  await panel.getByText(row.scopeDescription, { exact: true }).waitFor();
  assert.equal(await panel.locator('a,[data-director-lps-details],#lps-attachments-title').count(), 0);
  assert(!(await panel.innerText()).includes(privateMarker));
}
export async function checkProjectAudit({ base, page, id, actorId, privateMarker }) {
  const filter = {
    categories: 'localization',
    actions: 'lps.edit',
    roles: 'director',
    results: 'success',
    objectType: 'lps_entry',
    objectId: id,
    sort: 'oldest',
  };
  const same = (p) => Object.entries(filter).every(([k, v]) => p.get(k) === v);
  const [list] = await Promise.all([
    page.waitForResponse((r) => match(r, base, audit) && same(new URL(r.url()).searchParams)),
    page.goto(caseUrl(base, '/admin/audit', filter)),
  ]);
  assert.equal(list.status(), 200);
  const proof = await list.request().headerValue(header);
  assert(proof);
  const data = await list.json();
  assert(
    data.total >= 3 &&
      data.total === data.items.length &&
      data.total === data.summary.success &&
      data.total === data.summary.entries,
  );
  assert(
    data.items.every(
      (v) =>
        v.action === 'lps.edit' &&
        v.actor.userId === actorId &&
        v.actor.role === 'director' &&
        v.actor.identitySource === 'event' &&
        v.category === 'localization' &&
        v.result === 'success' &&
        v.object.id === id,
    ),
  );
  assert(!JSON.stringify(data).includes(privateMarker));
  const area = page.locator('[data-screen="GD-audit"]');
  assert.equal(await area.locator('[data-audit-kpi="entries"] .kpi-value').innerText(), String(data.total));
  const first = data.items[0];
  const [one] = await Promise.all([
    page.waitForResponse((r) => match(r, base, audit + '/' + first.id) && same(new URL(r.url()).searchParams)),
    area.locator('[data-fa="director-audit-detail"][data-fv="' + first.id + '"]').click(),
  ]);
  assert.equal(one.status(), 200);
  const { changes, ...event } = await one.json();
  assert.deepEqual(event, first);
  assert(Array.isArray(changes));
  assert((await one.request().headerValue(header)) === proof);
  const panel = page.locator('[data-panel-kind="director-audit-detail"]');
  await panel.locator('[data-audit-metadata]').waitFor();
  assert(!(await panel.innerText()).includes(privateMarker));
  assert.equal(await panel.locator('pre,[data-audit-json]').count(), 0);
  await panel.locator('[data-fa=close-panel]').last().click();
  await panel.waitFor({ state: 'hidden' });
  const [res, download] = await Promise.all([
    page.waitForResponse((r) => match(r, base, audit + '/export')),
    page.waitForEvent('download'),
    area.getByRole('button', { name: /CSV/ }).click(),
  ]);
  assert.equal(res.status(), 200);
  assert.equal(await res.request().headerValue(header), proof);
  const q = new URL(res.url()).searchParams;
  assert(same(q) && !q.has('limit') && !q.has('offset'));
  assert.match(res.headers()['content-type'], /^text\/csv\b/i);
  assert.equal(download.suggestedFilename(), 'IMBC-audit.csv');
  const stream = await download.createReadStream();
  const parts = [];
  for await (const chunk of stream) parts.push(chunk);
  const file = Buffer.concat(parts);
  assert(!file.toString('utf8').includes(privateMarker));
  const [names, ...rows] = csvRows(file);
  assert.deepEqual(
    names,
    'event_id occurred_at action category result user_id user_name actor_role organization_id organization_name identity_source object_type object_id'.split(
      ' ',
    ),
  );
  assert.deepEqual(
    rows.map((r) => r[0]),
    data.items.map((e) => e.id),
  );
  assert(
    rows.every(
      (r) =>
        r.length === names.length &&
        r[2] === 'lps.edit' &&
        r[3] === 'localization' &&
        r[4] === 'success' &&
        r[5] === actorId &&
        r[7] === 'director' &&
        r[12] === id,
    ),
  );
  return rows.length;
}
