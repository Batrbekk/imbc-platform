import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createFullLease,
  bindFullResult,
  bindEngineIdentity,
  assertCgroup,
  assertPgTmpfs,
  hash,
  privateBytes,
  verifyConditions,
} from './native-full.mjs';
import { matchesSeededCompany } from './seed-plan.mjs';
const nonce = 'b'.repeat(64),
  id = 'a'.repeat(64),
  other = 'c'.repeat(64),
  image = 'sha256:' + 'd'.repeat(64),
  label = 'imbc-native-' + nonce.slice(0, 16);
const binding = {
  cohort: 'ab'.repeat(6),
  buildSha: '1'.repeat(40),
  runnerSha: '2'.repeat(40),
  configSha256: '3'.repeat(64),
  planSha256: '4'.repeat(64),
  nativeAttemptSha256: hash(nonce),
};
const healthy = '200000 100000\n2147483648\n0\n256\n',
  baseImage = 'sha256:' + '7'.repeat(64) + '|test:tag';
const row = (running = false) => ({
  Id: id,
  Name: '/' + label + '-pg',
  Image: image,
  Config: { Labels: { 'imbc.native.owner': label, 'imbc.native.nonce': nonce } },
  State: {
    Status: running ? 'running' : 'created',
    Running: running,
    Restarting: false,
    StartedAt: '2026-11-19T00:00:00Z',
  },
  RestartCount: 0,
  Mounts: [{ Type: 'tmpfs', Destination: '/var/lib/postgresql' }],
  HostConfig: {
    Memory: 2147483648,
    MemorySwap: 2147483648,
    NanoCpus: 2000000000,
    PidsLimit: 256,
    CgroupnsMode: 'private',
    Privileged: false,
    PortBindings: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '' }] },
    Mounts: [{ Type: 'tmpfs', Target: '/var/lib/postgresql', TmpfsOptions: { SizeBytes: 1073741824 } }],
  },
});
function lab(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'imbc-nfr07-offline-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const run = join(base, 'run'),
    root = join(base, 'owner'),
    artifacts = join(run, 'artifacts');
  mkdirSync(run, { mode: 0o700 });
  mkdirSync(artifacts, { mode: 0o700 });
  mkdirSync(join(run, 'private'), { mode: 0o700 });
  writeFileSync(join(run, 'private', 'postgres.env'), 'SYNTHETIC=1\n', { mode: 0o600 });
  const state = { r: null, neighbor: false, tags: false, removeCount: 0 },
    log = [];
  function command(args) {
    const key = args.slice(0, 2).join(' ');
    log.push(args.join(' '));
    if (state.unreachable) throw Error('offline pinned-engine unavailable');
    if (key === 'container ls') {
      if (args.includes('--filter')) {
        if (!state.r) return '';
        return state.tags && args.some((x) => x.startsWith('label=imbc.native.nonce=')) ? '' : state.r.Id + '\n';
      }
      return [state.r && state.r.Id + '|' + state.r.Name.slice(1), state.neighbor && other + '|neighbor']
        .filter(Boolean)
        .sort()
        .join('\n');
    }
    if (key === 'volume ls') return '';
    if (key === 'image ls') return baseImage;
    if (key === 'inspect --type') return other + '|running|2026-11-19T00:00:00Z|0';
    if (key === 'container inspect') return JSON.stringify(state.r ? [state.r] : []);
    if (args[0] === 'create') {
      assert(
        args.includes('imbc.native.nonce=' + nonce) &&
          args.includes('imbc.native.owner=' + label) &&
          args.at(-1) === image,
      );
      assert(existsSync(join(run, 'full-create-intent.json')) && existsSync(join(root, 'active.json')));
      if (!state.absent) state.r = row();
      if (state.createThrow) throw Error('lost create acknowledgment');
      if (state.wrongShape) state.r.HostConfig.MemorySwap = -1;
      return state.wrongReply ? other : id;
    }
    if (args[0] === 'start') {
      assert(existsSync(join(run, 'full-start-intent.json')));
      state.r.State = row(true).State;
      if (state.startThrow) throw Error('lost start acknowledgment');
      return id;
    }
    if (args[0] === 'exec' && args[2] === 'stat') return '4096 262144\n';
    if (args[0] === 'exec' && args[3] === '/proc/self/mountinfo')
      return '90 10 0:55 / /var/lib/postgresql rw - tmpfs tmpfs rw,size=1048576k\n';
    if (args[0] === 'exec') return state.badCgroup ? 'max 100000\nmax\nmax\nmax\n' : healthy;
    if (args[0] === 'rm') {
      assert.deepEqual(args, ['rm', '--force', id]);
      assert(existsSync(join(run, 'full-remove-intent.json')));
      state.removeCount++;
      state.r = null;
      if (state.removeThrow) throw Error('lost remove acknowledgment');
      return id;
    }
    throw Error('unexpected offline command');
  }
  const options = { run, root, pinned: { pin: hash('offline-engine'), command }, label, nonce, image, binding };
  const lease = createFullLease(options);
  return { run, root, state, log, artifacts, options, lease };
}
function success(l) {
  l.lease.admit();
  assert.equal(l.lease.create(), id);
  l.lease.start();
  l.lease.measure();
}
function seedBody() {
  return {
    version: 2,
    kind: 'nfr07-native-seed-full',
    ...binding,
    plannedProfiles: 2000,
    verifiedPublicProfiles: 2000,
    seedMs: 12,
    publicPagesChecked: 20,
    detailedCardsChecked: 2000,
    operatorDatabaseAccounts: 196,
    makerDocumentsChecked: 4,
    acceptanceMeasured: false,
    snapshotEmitted: false,
  };
}
function proof(l, v) {
  const fn = join(l.artifacts, 'nfr07-seed-full.json');
  writeFileSync(fn, JSON.stringify(v) + '\n', { mode: 0o600 });
  return privateBytes(fn);
}
test('durable intent, exact start/remove ACK, two vacancies and immutable final receipt, independent of a Vitest green', (t) => {
  const l = lab(t);
  success(l);
  const cleanup = l.lease.cleanup();
  assert.equal(cleanup.events.length, 8);
  l.lease.check(cleanup);
  const receipt = proof(l, seedBody()),
    options = { ...l, binding, receipt, cleanup, files: ['test/nfr07-seed-pilot.native.ts'], passed: 2 };
  const actual = bindFullResult(options);
  assert.equal(actual.seedReceiptSha256, hash(receipt));
  assert.equal(actual.cleanupSha256, hash(readFileSync(join(l.run, 'full-cleanup.json'))));
  assert.equal(actual.snapshotEmitted, false);
  assert.throws(() => bindFullResult({ ...options, passed: 1 }));
  assert.throws(() => bindFullResult({ ...options, files: ['another.ts'] }));
  for (const [k, x] of Object.entries({
    kind: 'pilot',
    cohort: 'a',
    nativeAttemptSha256: hash('wrong'),
    buildSha: '1',
    runnerSha: '2',
    configSha256: '3',
    planSha256: '4',
    plannedProfiles: 10,
    verifiedPublicProfiles: 1999,
    publicPagesChecked: 19,
    detailedCardsChecked: 1999,
    operatorDatabaseAccounts: 195,
    makerDocumentsChecked: 3,
    acceptanceMeasured: true,
    snapshotEmitted: true,
  })) {
    const changed = proof(l, { ...seedBody(), [k]: x });
    assert.throws(() => bindFullResult({ ...options, receipt: changed }));
  }
  proof(l, seedBody());
  assert.throws(() => bindFullResult({ ...options, cleanup: { ...cleanup, baselineRestoredTwice: false } }));
  const event = join(l.run, 'full-remove-ack.json'),
    orig = readFileSync(event);
  writeFileSync(event, '{}\n');
  assert.throws(() => l.lease.check(cleanup));
  writeFileSync(event, orig);
  l.lease.release(cleanup);
  assert(!existsSync(join(l.root, 'active.json')));
  assert.equal(l.state.removeCount, 1);
});
for (const mode of [
  'create-lost-present',
  'create-lost-absent',
  'wrong-reply',
  'wrong-shape',
  'label-conflict',
  'disappeared',
  'start-lost',
  'remove-lost',
  'baseline-changed',
  'engine-offline',
  'wrong-cgroup',
  'restarted',
]) {
  test('refuses and retains exclusive reservation: ' + mode, (t) => {
    const l = lab(t);
    l.lease.admit();
    const local = l.state;
    if (mode.startsWith('create-lost') || ['wrong-reply', 'wrong-shape'].includes(mode)) {
      local.createThrow = mode.startsWith('create-lost');
      local.absent = mode.endsWith('-absent');
      local.wrongReply = mode === 'wrong-reply';
      local.wrongShape = mode === 'wrong-shape';
      assert.throws(() => l.lease.create());
    } else {
      l.lease.create();
      if (mode === 'start-lost') {
        local.startThrow = true;
        assert.throws(() => l.lease.start());
      } else {
        l.lease.start();
        if (mode === 'wrong-cgroup') {
          local.badCgroup = true;
          assert.throws(() => l.lease.measure());
        } else l.lease.measure();
      }
      if (mode === 'restarted') local.r.RestartCount = 1;
      if (mode === 'label-conflict') local.tags = true;
      if (mode === 'disappeared') local.r = null;
      if (mode === 'remove-lost') local.removeThrow = true;
      if (mode === 'baseline-changed') local.neighbor = true;
      if (mode === 'engine-offline') local.unreachable = true;
    }
    assert.throws(() => l.lease.cleanup());
    const held = JSON.parse(privateBytes(join(l.run, 'full-held.json')));
    assert(
      held.reservationRetained &&
        existsSync(join(l.root, 'active.json')) &&
        !existsSync(join(l.run, 'full-cleanup.json')),
    );
    assert.throws(() => createFullLease(l.options));
    assert.throws(() => l.lease.release({}));
    if (['create-lost-present', 'wrong-reply', 'start-lost', 'remove-lost'].includes(mode))
      assert(held.absentTwice && local.removeCount === 1);
    if (mode === 'create-lost-absent') assert(held.absentTwice && local.removeCount === 0 && !held.createAcknowledged);
    if (['wrong-shape', 'label-conflict', 'engine-offline', 'disappeared'].includes(mode))
      assert.equal(local.removeCount, 0);
  });
}
test('resource admission requires real two-CPU, zero-swap, bounded-memory and PID cgroup readings', () => {
  assertCgroup(healthy);
  for (const val of ['100000 100000', 'max 100000', '2147483647', '\n1\n', '\n512\n']) {
    const bad = val.includes(' ')
      ? healthy.replace('200000 100000', val)
      : val === '2147483647'
        ? healthy.replace('2147483648', val)
        : val === '\n1\n'
          ? healthy.replace('\n0\n', val)
          : healthy.replace('\n256\n', val);
    assert.throws(() => assertCgroup(bad));
  }
});
test('a correctly shaped public detail cannot substitute another company or another seeded site/product', () => {
  const id = 'fixture-id',
    profile = { legalName: 'Synthetic One', syntheticBin: '299900001234' },
    links = { siteId: 'site-A', lineId: 'line-A' };
  const card = {
    contractVersion: 2,
    view: 'public',
    profileId: id,
    nameRu: profile.legalName,
    legalName: profile.legalName,
    bin: profile.syntheticBin,
    verifiedSections: {
      main_information: {
        legalInformation: { legalName: profile.legalName },
        sites: [{ identityId: 'site-A', address: 'Factory street', city: 'Almaty' }],
      },
      products: { lines: [{ identityId: 'line-A', nameEn: 'Widget', nameRu: 'Изделие', tnVedCode: '0012345678' }] },
    },
  };
  assert(matchesSeededCompany(card, id, profile, links));
  for (const edit of [
    (x) => (x.nameRu = 'other'),
    (x) => (x.legalName = 'other'),
    (x) => (x.bin = 'other'),
    (x) => (x.verifiedSections.main_information.legalInformation.legalName = 'other'),
    (x) => (x.verifiedSections.main_information.sites[0].identityId = 'replacement'),
    (x) => (x.verifiedSections.products.lines[0].identityId = 'replacement'),
    (x) => (x.verifiedSections.products.lines[0].tnVedCode = 'other'),
  ]) {
    const changed = structuredClone(card);
    edit(changed);
    assert(!matchesSeededCompany(changed, id, profile, links));
  }
});

test('mount admission rejects directory aliases, extra/replaced mounts and the wrong measured size', () => {
  const v = '90 10 0:55 / /var/lib/postgresql rw - tmpfs tmpfs rw,size=1048576k\n';
  assertPgTmpfs(v, '4096 262144\n');
  for (const [m, n] of [
    [v + v, '4096 262144'],
    [v.replace('/var/lib/postgresql', '/'), '4096 262144'],
    [v.replace(' - tmpfs', ' - ext4'), '4096 262144'],
    [v, '4096 524288'],
  ])
    assert.throws(() => assertPgTmpfs(m, n));
});

test('full requires the actual neighboring conditions bytes in protected files, not only the digest asserted by the plan', (t) => {
  const l = lab(t),
    plan = join(l.run, 'seed-plan.json'),
    file = join(l.run, 'conditions.json');
  const val = Buffer.from('{"isolated":true}\n');
  assert.throws(() => verifyConditions(plan, hash(val)));
  writeFileSync(file, val, { mode: 0o600 });
  verifyConditions(plan, hash(val));
  writeFileSync(file, Buffer.from('{"isolated":false}\n'));
  assert.throws(() => verifyConditions(plan, hash(val)));
});

test('engine identity is checked on the same explicit socket before and after every owned command', () => {
  const host = 'unix:///synthetic/test.sock',
    original = '01234567-engine|linux|aarch64|28.3.2',
    switched = 'deadbeef-engine|linux|aarch64|28.3.2';
  for (const timing of ['before', 'after', 'never']) {
    let calls = 0,
      reads = 0;
    const binding = bindEngineIdentity(host, (args) => {
      assert.deepEqual(args.slice(0, 2), ['--host', host]);
      if (args[2] === 'info') {
        reads++;
        return (timing === 'before' && reads >= 2) || (timing === 'after' && calls > 0) ? switched : original;
      }
      calls++;
      return 'acknowledged';
    });
    if (timing === 'never') assert.equal(binding.command(['test']), 'acknowledged');
    else assert.throws(() => binding.command(['test']), /engine changed/);
    assert.equal(calls, timing === 'before' ? 0 : 1);
  }
});

test('cannot use the full lease as a generic shared-engine command dispatcher', (t) => {
  const l = lab(t);
  l.lease.admit();
  assert.throws(() => l.lease.create(['rm', '--force', other]), /fixed create/);
  assert(!existsSync(join(l.run, 'full-create-intent.json')) && !l.log.some((x) => x.startsWith('rm')));
});

test('future export receives the verified source only after all business checks and expires before cleanup', async (t) => {
  const l = lab(t);
  success(l);
  let calls = 0,
    saved;
  const e = {
    artifacts: l.artifacts,
    receipt: proof(l, seedBody()),
    files: ['test/nfr07-seed-pilot.native.ts'],
    passed: 2,
  };
  await assert.rejects(
    l.lease.withVerifiedExportWindow({ ...e, passed: 1 }, async () => {
      calls++;
    }),
  );
  await l.lease.withVerifiedExportWindow(e, async (g) => {
    g.assertLive();
    calls++;
    saved = g;
    assert.equal(g.containerId, id);
    assert.equal(g.seedReceiptSha256, hash(e.receipt));
    assert.deepEqual(g.binding, binding);
  });
  assert.equal(calls, 1);
  assert.throws(saved.assertLive);
  await assert.rejects(l.lease.withVerifiedExportWindow(e, async () => {}));
  const c = l.lease.cleanup();
  l.lease.release(c);
});
