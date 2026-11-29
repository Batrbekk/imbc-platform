import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesLpsGet, projectDateLabel } from './lps-portal-ui.mjs';

test('LPS-09: the portal uses the calendar date, independent of language and timezone', () => {
  assert.equal(projectDateLabel('2026-11-01'), '01.11.2026');
  assert.equal(projectDateLabel('2028-02-29'), '29.02.2028');
  for (const invalid of ['2027-02-29', '2026-11-01T02:30:00Z', '', null]) {
    assert.throws(() => projectDateLabel(invalid));
  }
});

test('LPS-09: a background overview, stale search or a different sort cannot satisfy the browser wait', () => {
  const origin = 'http://localhost:34567',
    path = '/api/v1/lps/operator/projects';
  const query = { q: 'SYNTHETIC # +', sort: 'lastUpdatedOn', direction: 'asc', locale: 'en' };
  const url = new URL(path, origin);
  url.search = new URLSearchParams(query).toString();
  const response = (address, method = 'GET') => ({
    url: () => address,
    request: () => ({ method: () => method }),
  });
  const match = (x) => matchesLpsGet(x, origin, path, query);
  assert.equal(match(response(url.href)), true);
  for (const other of [path + '/overview', path + '/other', '/api/v1/lps/operator/entries']) {
    const x = new URL(url);
    x.pathname = other;
    assert.equal(match(response(x.href)), false);
  }
  for (const key of ['locale', 'q', 'sort', 'direction']) {
    const x = new URL(url);
    x.searchParams.set(key, 'wrong');
    assert.equal(match(response(x.href)), false);
    x.searchParams.append(key, query[key]);
    assert.equal(match(response(x.href)), false);
  }
  assert.equal(match(response(url.href.replace('localhost', '127.0.0.1'))), false);
  assert.equal(match(response(url.href, 'POST')), false);
});
