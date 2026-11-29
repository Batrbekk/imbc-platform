import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { matchesLpsGet, projectDateLabel } from './lps-director.mjs';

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

const cli = new URL('./lps-director.mjs', import.meta.url);
test('NFR-11: importing the checked director scenario exposes only the UI contract and does not open a session', () => {
  const source = `
    import { isBuiltin, registerHooks } from 'node:module';
    registerHooks({ resolve(specifier, context, nextResolve) {
      if (context.parentURL === ${JSON.stringify(cli.href)} && !isBuiltin(specifier)) {
        throw new Error('imported a project executable outside the checked scenario');
      }
      return nextResolve(specifier, context);
    } });
    process.env = new Proxy(process.env, {get: (e, k) => {
      if (typeof k === 'string' && k.startsWith('PORTAL_')) throw new Error('unexpected QA runtime initialization');
      return e[k];
    }});
    globalThis.fetch = () => { throw new Error('unexpected network'); };
    const api = await import(${JSON.stringify(cli.href)});
    if (Object.keys(api).sort().join(',') !== 'checkOperatorPanel,matchesLpsGet,projectDateLabel,searchAndSortProject') process.exitCode=2;
  `;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', source], {
    env: {},
    encoding: 'utf8',
    timeout: 4000,
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '');
});

test('NFR-11: direct invocation still refuses without opt-in; opt-in alone cannot authenticate', () => {
  const direct = (env) =>
    spawnSync(process.execPath, [fileURLToPath(cli)], { env, encoding: 'utf8', timeout: 4000 });
  const absent = direct({});
  assert.equal(absent.status, 1);
  assert.equal(absent.stdout, '');
  assert.match(absent.stderr, /Set PORTAL_WRITE_CASE=lps-director-operator/);
  for (const name of ['lps-director-operator', 'lps-director']) {
    const isolated = direct({ PORTAL_WRITE_CASE: name });
    assert.equal(isolated.status, 1);
    assert.doesNotMatch(isolated.stderr, /Set PORTAL_WRITE_CASE/);
    const receipt = JSON.parse(isolated.stdout);
    assert.deepEqual(
      [receipt.failedStep, receipt.passed, receipt.login, receipt.operatorLogin, receipt.createCompany],
      [1, 0, 0, 0, 0],
    );
  }
});
