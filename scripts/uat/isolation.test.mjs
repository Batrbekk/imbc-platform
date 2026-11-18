import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink, realpath, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { runInNewContext } from 'node:vm';
import { gitRead } from './git-read.mjs';
import { verifyCheckout } from './source-proof.mjs';
import { OBSERVATION_KEYS, checkedObservation, pageObservation, visibleLink } from './webdriver.mjs';
import { withReceipt } from './receipt-output.mjs';

const temporary = async () => mkdtemp(join(await realpath(tmpdir()), 'imbc-uat-isolation-'));
// Test-only writes to fresh private synthetic repositories; production reads all use gitRead.
const git = (root, ...args) => execFileSync('/usr/bin/git', ['-C', root, ...args], {
  env: { PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' },
  encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000,
});
async function repository(root) {
  await mkdir(root); git(root, 'init', '-q'); await writeFile(join(root, 'source.txt'), 'original\n');
  git(root, 'add', '.'); git(root, '-c', 'user.name=Synthetic control', '-c', 'user.email=fixture@uat-control.local', 'commit', '-qm', 'original');
  return git(root, 'rev-parse', 'HEAD').trim();
}

test('all source Git reads ignore hostile inherited repo/config/trace environment and require the exact root', async () => {
  const dir = await temporary(), source = join(dir, 'source'), foreign = join(dir, 'foreign');
  const old = {};
  try {
    const sha = await repository(source); await repository(foreign);
    await writeFile(join(foreign, 'source.txt'), 'foreign bytes\n');
    const hostile = { GIT_DIR: join(foreign, '.git'), GIT_WORK_TREE: foreign, GIT_INDEX_FILE: join(foreign, '.git/index'),
      GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.bare', GIT_CONFIG_VALUE_0: 'true',
      GIT_CONFIG_PARAMETERS: "'core.bare=true'", GIT_TRACE: join(dir, 'trace'), GIT_TRACE_SETUP: join(dir, 'trace'),
      GIT_OBJECT_DIRECTORY: join(foreign, '.git/objects'), GIT_CONFIG_SYSTEM: join(dir, 'absent-config') };
    for (const [key, value] of Object.entries(hostile)) { old[key] = process.env[key]; process.env[key] = value; }
    assert.equal(gitRead(source, 'rev-parse', 'HEAD').trim(), sha);
    assert.equal(gitRead(source, 'show', `${sha}:source.txt`), 'original\n');
    await verifyCheckout(source, sha);
    await assert.rejects(stat(join(dir, 'trace')), { code: 'ENOENT' });
    await mkdir(join(source, 'nested'));
    assert.throws(() => gitRead(join(source, 'nested'), 'rev-parse', 'HEAD'), { message: 'source-git-toplevel' });
  } finally {
    for (const [key, value] of Object.entries(old)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    await rm(dir, { recursive: true, force: true });
  }
});

test('replacement commits cannot change the original tree or locale/blob reads', async () => {
  const dir = await temporary(), source = join(dir, 'source');
  try {
    const original = await repository(source);
    await writeFile(join(source, 'source.txt'), 'replacement\n'); git(source, 'add', '.');
    git(source, '-c', 'user.name=Synthetic control', '-c', 'user.email=fixture@uat-control.local', 'commit', '-qm', 'replacement');
    const replacement = git(source, 'rev-parse', 'HEAD').trim(); git(source, 'reset', '--hard', original); git(source, 'replace', original, replacement);
    assert.equal(git(source, 'show', `${original}:source.txt`), 'replacement\n');
    assert.equal(gitRead(source, 'show', `${original}:source.txt`), 'original\n');
    await verifyCheckout(source, original);
    await writeFile(join(source, 'source.txt'), 'replacement\n');
    await assert.rejects(verifyCheckout(source, original), { message: 'source-dirty' });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('a missing promisor blob cannot lazy-fetch even from a local allowed-by-repository transport', async () => {
  const dir = await temporary(), origin = join(dir, 'origin'), source = join(dir, 'source');
  try {
    const sha = await repository(origin); git(dir, 'clone', '-q', '--no-hardlinks', origin, source);
    const blob = git(source, 'rev-parse', `${sha}:source.txt`).trim();
    await rm(join(source, '.git/objects', blob.slice(0, 2), blob.slice(2)));
    git(source, 'config', 'remote.origin.promisor', 'true'); git(source, 'config', 'remote.origin.partialclonefilter', 'blob:none');
    git(source, 'config', 'protocol.file.allow', 'always');
    assert.throws(() => gitRead(source, 'show', `${sha}:source.txt`), { message: 'source-git-read' });
    await assert.rejects(stat(join(source, '.git/objects', blob.slice(0, 2), blob.slice(2))), { code: 'ENOENT' });
    // Positive control: the same repository CAN fetch the omitted blob locally when isolation is absent.
    // No sockets, remote URLs or production repository is involved.
    assert.equal(git(source, 'show', `${sha}:source.txt`), 'original\n');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('observations permit exactly eight known boolean predicates and never retain extra values', () => {
  const all = Object.fromEntries(OBSERVATION_KEYS.map(key => [key, true]));
  assert.equal(OBSERVATION_KEYS.length, 8); assert.deepEqual(checkedObservation(all), all);
  for (const key of OBSERVATION_KEYS) {
    const missing = { ...all }; delete missing[key];
    assert.throws(() => checkedObservation(missing), { message: 'page-observation-shape' });
    assert.throws(() => checkedObservation({ ...all, [key]: 'true' }), { message: 'page-observation-shape' });
    assert.equal(checkedObservation({ ...all, [key]: false })[key], false);
  }
  for (const extra of [true, 'synthetic-private-value']) assert.throws(() => checkedObservation({ ...all, extra }), { message: 'page-observation-shape' });
  const copied = checkedObservation(all); all.ready = false; assert.equal(copied.ready, true);
  assert.equal(JSON.stringify(copied).includes('synthetic-private-value'), false);
});

test('ready, heading and denied navigation require a DOMRect with positive width AND height', () => {
  const state = { ready: { width: 10, height: 10 }, heading: { width: 10, height: 10 }, link: { width: 10, height: 10 } };
  const node = kind => ({ textContent: 'Page', getClientRects: () => [state[kind]], getAttribute: () => '/denied', parentElement: null });
  const main = { querySelectorAll: selector => selector === 'table' ? [node('ready')] : [] };
  const context = { document: { title: 'Page · IMBC', documentElement: { lang: 'en' }, visibilityState: 'visible', hasFocus: () => true, scripts: [],
    querySelector: () => main, querySelectorAll: selector => selector === 'h1' ? [node('heading')] : selector === 'a' ? [node('link')] : selector === 'title' ? [{}] : [] },
    location: { pathname: '/catalog', search: '', hash: '', origin: 'http://127.0.0.1:18080', href: 'http://127.0.0.1:18080/catalog' },
    performance: { getEntriesByType: () => [] }, getComputedStyle: () => ({ visibility: 'visible', opacity: '1' }), URL };
  const read = () => runInNewContext(`(${pageObservation.toString()})('/catalog','en','Page','IMBC','table',[],[],[])`, context);
  const link = () => runInNewContext(`(${visibleLink.toString()})('/denied')`, context);
  assert.equal(read().ready, true); assert.equal(read().headingMatches, true); assert.equal(link(), true);
  for (const kind of ['ready', 'heading', 'link']) for (const rect of [{ width: 0, height: 10 }, { width: 10, height: 0 }, { width: 0, height: 0 }]) {
    state[kind] = rect;
    assert.equal(kind === 'link' ? link() : read()[kind === 'ready' ? 'ready' : 'headingMatches'], false);
    state[kind] = { width: 10, height: 10 };
  }
});

const completed = () => ({ channel: 'chrome', outcome: 'passed-readonly-smoke', rows: [], errorCode: null,
  cleanup: { confirmed: true, ownerAction: null } });

test('a new private receipt and durable interruption checkpoint exist before work is called', async () => {
  const dir = await temporary(), path = join(dir, 'receipt.json');
  try {
    const result = await withReceipt(path, 'chrome', async () => {
      assert.equal((await stat(path)).mode & 0o777, 0o600);
      const checkpoint = JSON.parse(await readFile(path, 'utf8'));
      assert.equal(checkpoint.attempted, true); assert.equal(checkpoint.outcome, 'incomplete');
      assert.equal(checkpoint.cleanup.confirmed, false); assert.equal(checkpoint.cleanup.ownerAction, 'destroy-dedicated-webdriver-and-owned-automation-windows');
      return completed();
    }, () => { throw Error('must not teardown twice'); });
    assert.equal(result.persisted, true); assert.equal(result.report.attempted, true);
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), result.report);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('existing, symlink, nonprivate and missing-directory outputs refuse all live work', async () => {
  const dir = await temporary(); let called = 0;
  try {
    await writeFile(join(dir, 'existing.json'), 'preserved', { mode: 0o600 });
    await symlink(join(dir, 'existing.json'), join(dir, 'link.json'));
    await mkdir(join(dir, 'shared'), { mode: 0o755 });
    for (const path of [join(dir, 'existing.json'), join(dir, 'link.json'), join(dir, 'shared/new.json'), join(dir, 'missing/new.json')])
      await assert.rejects(withReceipt(path, 'chrome', () => { called++; return completed(); }, () => {}));
    assert.equal(called, 0); assert.equal(await readFile(join(dir, 'existing.json'), 'utf8'), 'preserved');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('unwritable checkpoint prevents work; a late disk failure stays attempted/incomplete with known cleanup', async () => {
  for (const failAt of [1, 2]) {
    let writes = 0, work = 0, teardown = 0, closed = 0;
    const result = await withReceipt('/unused-synthetic-path', 'chrome', () => { work++; return completed(); }, () => { teardown++; },
      async () => ({ write: async () => { if (++writes >= failAt) throw Error('synthetic disk full'); }, close: async () => { closed++; } }));
    assert.equal(work, failAt - 1); assert.equal(result.report.attempted, failAt === 2); assert.equal(closed, 1);
    assert.equal(result.report.outcome, failAt === 2 ? 'incomplete' : 'not-run'); assert.equal(result.persisted, false);
    assert.equal(result.report.cleanup.confirmed, true); assert.equal(teardown, 0);
  }
});

test('an unexpected attempted-run exception tears down once and sanitizes unknown custody', async () => {
  const dir = await temporary(); let teardown = 0;
  try {
    const result = await withReceipt(join(dir, 'receipt.json'), 'chrome', () => { throw Error('synthetic-private-session'); },
      () => { teardown++; throw Error('synthetic-private-driver-id'); });
    assert.equal(result.report.attempted, true); assert.equal(result.report.outcome, 'incomplete'); assert.equal(teardown, 1);
    assert.equal(result.report.cleanup.confirmed, false); assert.equal(result.report.cleanup.ownerAction, 'destroy-dedicated-webdriver-and-owned-automation-windows');
    assert.equal(JSON.stringify(result).includes('synthetic-private'), false); assert.equal(result.persisted, true);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('late output replacement cannot write the replacement or claim an unattempted run', async () => {
  const dir = await temporary(), path = join(dir, 'receipt.json');
  try {
    const result = await withReceipt(path, 'chrome', async () => {
      await rm(path); await writeFile(path, 'replacement stays intact', { mode: 0o600 }); return completed();
    }, () => { throw Error('must not repeat cleanup'); });
    assert.equal(result.report.attempted, true); assert.equal(result.report.outcome, 'incomplete'); assert.equal(result.persisted, false);
    assert.equal(result.report.errorCode, 'output-persistence'); assert.equal(await readFile(path, 'utf8'), 'replacement stays intact');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('late close failure is incomplete and cannot escape into the CLI not-run handler', async () => {
  const result = await withReceipt('/unused-synthetic-path', 'chrome', completed, () => {},
    async () => ({ write: async () => {}, close: async () => { throw Error('synthetic close failure'); } }));
  assert.equal(result.report.attempted, true); assert.equal(result.report.outcome, 'incomplete'); assert.equal(result.persisted, false);
});
