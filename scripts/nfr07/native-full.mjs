// Exclusive lifecycle for the opt-in local PostgreSQL rehearsal. No Docker call or FS write at import time.
import { createHash } from 'node:crypto';
import {
  openSync,
  closeSync,
  constants as C,
  fstatSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  fsyncSync,
  writeFileSync,
  unlinkSync,
  statfsSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { userInfo } from 'node:os';
export const hash = (data) => createHash('sha256').update(data).digest('hex');
const cid = /^[a-f0-9]{64}$/,
  img = /^sha256:[a-f0-9]{64}$/,
  engine = /^[A-Za-z0-9:_-]{8,128}\|linux\|[A-Za-z0-9_-]+\|[A-Za-z0-9.+_-]+$/;
const mem = 2 * 1024 ** 3,
  tmpfs = 1024 ** 3,
  pgPath = '/var/lib/postgresql';
const need = (ok, why) => {
  if (!ok) throw Error('NFR-07 full: ' + why);
};
export function fullJson(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    throw Error('NFR-07 full: invalid structured response');
  }
}
const json = (value) => Buffer.from(JSON.stringify(value) + '\n');
const dir = (path) => {
  const s = lstatSync(path);
  need(
    realpathSync(path) === path && s.isDirectory() && s.uid === process.getuid() && (s.mode & 511) === 0o700,
    'private directory',
  );
};
function syncDir(path) {
  const fd = openSync(path, C.O_RDONLY | C.O_DIRECTORY | C.O_NOFOLLOW);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
function create(path, value) {
  const fd = openSync(path, C.O_WRONLY | C.O_CREAT | C.O_EXCL | C.O_NOFOLLOW, 0o600);
  try {
    writeFileSync(fd, json(value));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  syncDir(dirname(path));
}
export function privateBytes(path) {
  dir(dirname(path));
  const fd = openSync(path, C.O_RDONLY | C.O_NOFOLLOW | C.O_NONBLOCK);
  try {
    const s = fstatSync(fd);
    need(
      s.isFile() &&
        s.uid === process.getuid() &&
        (s.mode & 511) === 0o600 &&
        s.nlink === 1 &&
        s.size > 0 &&
        s.size <= 65536,
      'regular proof',
    );
    const b = readFileSync(fd);
    need(b.length === s.size, 'stable proof');
    return b;
  } finally {
    closeSync(fd);
  }
}
const exact = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export function verifyConditions(planPath, expected) {
  need(
    cid.test(expected) && hash(privateBytes(join(dirname(planPath), 'conditions.json'))) === expected,
    'actual private conditions differ',
  );
}
export const fullRoot = () => join(realpathSync(userInfo().homedir), '.imbc-native-nfr07');
export function diskFloor(path, initial = true) {
  const s = statfsSync(path, { bigint: true });
  need(s.bavail * s.bsize >= (initial ? 12n : 3n) * 1024n ** 3n && s.ffree >= 100000n, 'host capacity');
}
export function enginePin(endpoint, raw) {
  need(typeof endpoint === 'string' && /^unix:\/\/\/[A-Za-z0-9._/@+-]+$/.test(endpoint), 'local UNIX engine');
  const path = realpathSync(endpoint.slice(7));
  need(lstatSync(path).isSocket(), 'local engine socket');
  return bindEngineIdentity('unix://' + path, raw);
}
export function bindEngineIdentity(host, raw) {
  const argv = ['--host', host],
    format = '{{.ID}}|{{.OSType}}|{{.Architecture}}|{{.ServerVersion}}';
  const identity = () => raw([...argv, 'info', '--format', format]).trim(),
    pin = identity();
  need(engine.test(pin), 'engine metadata');
  return {
    host,
    pin: hash(json([host, pin])),
    command(args, input) {
      need(identity() === pin, 'engine changed');
      const value = raw([...argv, ...args], input);
      need(identity() === pin, 'engine changed');
      return value;
    },
  };
}
function lines(text, re) {
  const rows = text.trim() ? text.trim().split('\n') : [];
  need(rows.length <= 4096 && rows.every((x) => re.test(x)) && new Set(rows).size === rows.length, 'invalid inventory');
  return rows.sort();
}
function inventory(command, label, nonce) {
  const name = label + '-pg',
    all = lines(
      command(['container', 'ls', '-a', '--no-trunc', '--format', '{{.ID}}|{{.Names}}']),
      /^[a-f0-9]{64}\|[A-Za-z0-9][A-Za-z0-9_.-]*$/,
    );
  const pairs = all.map((x) => x.split('|'));
  need(
    new Set(pairs.map((x) => x[0])).size === pairs.length && new Set(pairs.map((x) => x[1])).size === pairs.length,
    'inventory alias',
  );
  const byName = pairs.filter((x) => x[1] === name).map((x) => x[0]);
  for (const tag of ['imbc.native.owner=' + label, 'imbc.native.nonce=' + nonce]) {
    const marked = lines(
      command(['container', 'ls', '-a', '--no-trunc', '--filter', 'label=' + tag, '--format', '{{.ID}}']),
      cid,
    );
    need(exact(marked, byName), 'name/nonce/label conflict');
  }
  const others = pairs.filter((x) => x[1] !== name),
    neighborIds = others.map((x) => x[0]),
    lifecycle = [];
  for (let i = 0; i < neighborIds.length; i += 100) {
    const chunk = neighborIds.slice(i, i + 100);
    const found = lines(
      command([
        'inspect',
        '--type',
        'container',
        '--format',
        '{{.Id}}|{{.State.Status}}|{{.State.StartedAt}}|{{.RestartCount}}',
        ...chunk,
      ]),
      /^[a-f0-9]{64}\|(created|running|paused|restarting|removing|exited|dead)\|[0-9T:.+Z-]{20,45}\|[0-9]{1,15}$/,
    );
    need(
      exact(
        found.map((x) => x.split('|')[0]),
        chunk,
      ),
      'neighbor identity',
    );
    lifecycle.push(...found);
  }
  const volumes = lines(command(['volume', 'ls', '--format', '{{.Name}}']), /^[A-Za-z0-9][A-Za-z0-9_.-]*$/);
  const images = lines(
    command(['image', 'ls', '--no-trunc', '--format', '{{.ID}}|{{.Repository}}:{{.Tag}}']),
    /^sha256:[a-f0-9]{64}\|[^\s|]{1,400}$/,
  );
  return {
    id: byName[0] ?? null,
    allIds: pairs.map((x) => x[0]),
    baseline: hash(json([others, lifecycle, volumes, images])),
  };
}
export function checkFullShape(row, { id, image, label, nonce }) {
  const h = row?.HostConfig,
    m = h?.Mounts?.[0],
    b = h?.PortBindings?.['5432/tcp'];
  need(
    row?.Id === id &&
      cid.test(id) &&
      row.Name === '/' + label + '-pg' &&
      row.Image === image &&
      row.Config?.Labels?.['imbc.native.owner'] === label &&
      row.Config.Labels['imbc.native.nonce'] === nonce,
    'container identity',
  );
  need(
    h.Privileged === false &&
      h.Memory === mem &&
      h.MemorySwap === mem &&
      h.NanoCpus === 2000000000 &&
      h.PidsLimit === 256 &&
      h.CgroupnsMode === 'private' &&
      !h.Binds?.length &&
      h.Mounts.length === 1 &&
      m.Type === 'tmpfs' &&
      m.Target === pgPath &&
      m.TmpfsOptions?.SizeBytes === tmpfs &&
      Object.keys(h.PortBindings).length === 1 &&
      b?.length === 1 &&
      b[0].HostIp === '127.0.0.1' &&
      (row.Mounts == null ||
        (Array.isArray(row.Mounts) &&
          row.Mounts.length <= 1 &&
          row.Mounts.every((x) => x.Type === 'tmpfs' && x.Destination === pgPath))),
    'container limits/mounts',
  );
  return row;
}
export function assertCgroup(text) {
  const match = /^([1-9][0-9]{0,12}) ([1-9][0-9]{0,12})\n2147483648\n0\n256\n?$/.exec(text);
  need(match && BigInt(match[1]) === 2n * BigInt(match[2]), 'effective cgroup CPU, memory, swap or PIDs');
}
export function assertPgTmpfs(mountInfo, stat) {
  const matches = mountInfo
    .trim()
    .split('\n')
    .map((x) => x.split(' - '))
    .filter((parts) => parts[0].split(' ')[4] === pgPath);
  const size = /^([1-9][0-9]{0,12}) ([1-9][0-9]{0,12})\n?$/.exec(stat);
  need(
    matches.length === 1 &&
      matches[0].length === 2 &&
      matches[0][1].split(' ')[0] === 'tmpfs' &&
      size &&
      BigInt(size[1]) * BigInt(size[2]) === BigInt(tmpfs),
    'effective PostgreSQL tmpfs',
  );
}
export function createFullLease({ run, root = fullRoot(), pinned, label, nonce, image, binding }) {
  dir(run);
  need(
    cid.test(nonce) && label === 'imbc-native-' + nonce.slice(0, 16) && img.test(image) && cid.test(pinned.pin),
    'reservation identity',
  );
  try {
    mkdirSync(root, { mode: 0o700 });
    syncDir(dirname(root));
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
  }
  dir(root);
  const marker = join(root, 'active.json'),
    reservation = { version: 1, run, nonce, label, image, engineSha256: pinned.pin, binding };
  const reservationBytes = json(reservation),
    reservationHash = hash(reservationBytes);
  create(marker, reservation); // Shared across checkouts for this OS user; an incomplete or stale reservation requires review.
  const held = () => need(privateBytes(marker).equals(reservationBytes), 'active reservation');
  const record = (name, value) => {
    held();
    create(join(run, 'full-' + name + '.json'), value);
  };
  const events = [];
  const event = (name, value) => {
    record(name, value);
    events.push([name, hash(privateBytes(join(run, 'full-' + name + '.json')))]);
  };
  const cmd = pinned.command,
    view = () => {
      held();
      return inventory(cmd, label, nonce);
    };
  const inspect = (id) => {
    const rows = fullJson(cmd(['container', 'inspect', id]));
    need(rows.length === 1, 'inspect count');
    return checkFullShape(rows[0], { id, image, label, nonce });
  };
  let baseline,
    knownId = null,
    windowUsed = false,
    epoch = null,
    unknown = false,
    created = false,
    started = false,
    createIntent = false,
    removed = false,
    clean = false;
  const uncertain = (op) => {
    unknown = true;
    event(op + '-unknown', { status: 'unknown' });
  };
  return {
    admit() {
      held();
      const a = view();
      need(!a.id, 'new name unavailable');
      baseline = a.baseline;
      event('baseline', { sha256: baseline });
    },
    create(...provided) {
      held();
      need(!provided.length, 'fixed create operation');
      const privateDir = join(run, 'private'),
        envFile = join(privateDir, 'postgres.env');
      dir(privateDir);
      const f = lstatSync(envFile);
      need(
        f.isFile() && !f.isSymbolicLink() && f.uid === process.getuid() && (f.mode & 511) === 0o600 && f.nlink === 1,
        'private fixture environment',
      );
      const args = [
        'create',
        '--pull',
        'never',
        '--name',
        label + '-pg',
        '--label',
        'imbc.native.owner=' + label,
        '--label',
        'imbc.native.nonce=' + nonce,
        '--env-file',
        envFile,
        '-p',
        '127.0.0.1::5432',
        '--memory',
        '2g',
        '--memory-swap',
        '2g',
        '--cpus',
        '2',
        '--pids-limit',
        '256',
        '--cgroupns',
        'private',
        '--mount',
        'type=tmpfs,destination=' + pgPath + ',tmpfs-size=' + tmpfs,
        image,
      ];
      need(baseline && !createIntent, 'create order');
      event('create-intent', { reservationHash });
      createIntent = true;
      try {
        const id = cmd(args).trim();
        need(cid.test(id), 'create acknowledgment');
        const a = view();
        need(a.id === id && a.baseline === baseline && inspect(id).State.Status === 'created', 'created inventory');
        event('create-ack', { id });
        knownId = id;
        created = true;
        return id;
      } catch (e) {
        uncertain('create');
        throw e;
      }
    },
    start() {
      held();
      need(created && !unknown && !started, 'start order');
      event('start-intent', { id: knownId });
      try {
        need(cmd(['start', knownId]).trim() === knownId, 'start acknowledgment');
        const a = view(),
          r = inspect(knownId);
        need(
          a.id === knownId &&
            a.baseline === baseline &&
            r.State.Running === true &&
            r.State.Restarting === false &&
            r.RestartCount === 0 &&
            typeof r.State.StartedAt === 'string' &&
            /^\d{4}-\d{2}-\d{2}T[0-9:.]+Z$/.test(r.State.StartedAt),
          'started inventory',
        );
        epoch = r.State.StartedAt;
        event('start-ack', { id: knownId, startedAt: epoch, restartCount: 0 });
        started = true;
      } catch (e) {
        uncertain('start');
        throw e;
      }
    },
    measure() {
      held();
      need(started && !unknown, 'measure order');
      assertCgroup(
        cmd([
          'exec',
          knownId,
          'cat',
          '/sys/fs/cgroup/cpu.max',
          '/sys/fs/cgroup/memory.max',
          '/sys/fs/cgroup/memory.swap.max',
          '/sys/fs/cgroup/pids.max',
        ]),
      );
      assertPgTmpfs(
        cmd(['exec', knownId, 'cat', '/proc/self/mountinfo']),
        cmd(['exec', knownId, 'stat', '-f', '-c', '%S %b', pgPath]),
      );
      event('effective-limits', { cpu: 2, memoryBytes: mem, swapBytes: 0, pids: 256, tmpfsBytes: tmpfs });
    },
    // The sole compile-time export seam. No user-selected module, host path, command or database URL is accepted.
    async withVerifiedExportWindow(evidence, consume) {
      held();
      need(
        !windowUsed &&
          !clean &&
          started &&
          !unknown &&
          events.at(-1)?.[0] === 'effective-limits' &&
          typeof consume === 'function',
        'export window unavailable',
      );
      const checked = scopedSeed({ ...evidence, run, binding });
      windowUsed = true;
      let open = true;
      const assertLive = () => {
        held();
        need(
          open &&
            !clean &&
            !unknown &&
            privateBytes(join(evidence.artifacts, 'nfr07-seed-full.json')).equals(evidence.receipt),
          'export window closed/changed',
        );
        const a = view(),
          r = inspect(knownId);
        need(
          a.id === knownId &&
            a.baseline === baseline &&
            r.State.Running === true &&
            !r.State.Restarting &&
            r.State.StartedAt === epoch &&
            r.RestartCount === 0,
          'export source changed',
        );
      };
      const gate = Object.freeze({
        containerId: knownId,
        engineSha256: pinned.pin,
        image,
        binding: Object.freeze({ ...binding }),
        seedReceiptSha256: checked.seedReceiptSha256,
        assertLive,
      });
      try {
        assertLive();
        await consume(gate);
        assertLive();
      } finally {
        open = false;
      }
    },
    cleanup() {
      held();
      need(!clean, 'repeat cleanup');
      let absent = false,
        settled = false;
      try {
        // Only an exact observed ID/name/both labels/image/full shape may be removed; absence is not a removal acknowledgment.
        const before = view();
        if (createIntent && before.id) {
          need(!knownId || before.id === knownId, 'owned ID changed');
          const id = before.id;
          const actual = inspect(id);
          if (
            started &&
            (actual.RestartCount !== 0 ||
              actual.State.StartedAt !== epoch ||
              actual.State.Running !== true ||
              actual.State.Restarting !== false)
          )
            uncertain('runtime'); // Still remove our proven ID, but never accept a replaced/restarted measurement.
          event('remove-intent', { id });
          try {
            need(cmd(['rm', '--force', id]).trim() === id, 'remove acknowledgment');
            event('remove-ack', { id });
            removed = true;
          } catch (e) {
            uncertain('remove');
            throw e;
          }
        }
        const x = view(),
          y = view();
        absent =
          x.id === null && y.id === null && (!knownId || (!x.allIds.includes(knownId) && !y.allIds.includes(knownId)));
        settled = absent && baseline !== undefined && x.baseline === baseline && y.baseline === baseline;
        need(settled && created && started && removed && !unknown, 'unresolved lifecycle');
        need(
          exact(
            events.map((x) => x[0]),
            [
              'baseline',
              'create-intent',
              'create-ack',
              'start-intent',
              'start-ack',
              'effective-limits',
              'remove-intent',
              'remove-ack',
            ],
          ),
          'missing acknowledgment',
        );
        const proof = {
          version: 1,
          kind: 'nfr07-owned-full-cleanup',
          binding,
          ...{ reservationHash, engineSha256: pinned.pin, image, id: knownId, baselineSha256: baseline },
          exactCreateStartRemove: true,
          absenceObservations: 2,
          baselineRestoredTwice: true,
          events,
        };
        record('cleanup', proof);
        clean = true;
        return proof;
      } finally {
        if (!clean) {
          // An anomalous CLI reply/failed observation never authorizes release. Two new inventories distinguish observed absence from unknown.
          try {
            const x = view(),
              y = view();
            absent =
              x.id === null &&
              y.id === null &&
              (!knownId || (!x.allIds.includes(knownId) && !y.allIds.includes(knownId)));
            settled = absent && baseline !== undefined && x.baseline === baseline && y.baseline === baseline;
          } catch {
            absent = false;
            settled = false;
          }
          record('held', {
            version: 1,
            status: 'reconcile',
            createIntent,
            createAcknowledged: created,
            startAcknowledged: started,
            removeAcknowledged: removed,
            unknown,
            absentTwice: absent,
            baselineRestoredTwice: settled,
            reservationRetained: true,
          });
        }
      }
    },
    check(proof) {
      held();
      need(clean && exact(fullJson(privateBytes(join(run, 'full-cleanup.json'))), proof), 'cleanup changed');
      for (const [name, digest] of events)
        need(hash(privateBytes(join(run, 'full-' + name + '.json'))) === digest, 'event changed');
      const a = view();
      need(a.id === null && !a.allIds.includes(knownId) && a.baseline === baseline, 'terminal inventory');
    },
    release(proof) {
      this.check(proof);
      unlinkSync(marker);
      syncDir(root);
    },
  };
}
function scopedSeed({ run, artifacts, binding, receipt, files, passed }) {
  dir(run);
  dir(artifacts);
  need(
    artifacts === join(run, 'artifacts') &&
      files.length === 1 &&
      files[0] === 'test/nfr07-seed-pilot.native.ts' &&
      passed === 2,
    'expected two native assertions',
  );
  const v = fullJson(receipt);
  need(privateBytes(join(artifacts, 'nfr07-seed-full.json')).equals(receipt), 'seed changed');
  const keys = [
    'version',
    'kind',
    'cohort',
    'nativeAttemptSha256',
    'buildSha',
    'runnerSha',
    'configSha256',
    'planSha256',
    'plannedProfiles',
    'verifiedPublicProfiles',
    'seedMs',
    'publicPagesChecked',
    'detailedCardsChecked',
    'operatorDatabaseAccounts',
    'makerDocumentsChecked',
    'acceptanceMeasured',
    'snapshotEmitted',
  ];
  need(
    exact(Object.keys(v).sort(), keys.sort()) &&
      v.version === 2 &&
      v.kind === 'nfr07-native-seed-full' &&
      ['cohort', 'nativeAttemptSha256', 'buildSha', 'runnerSha', 'configSha256', 'planSha256'].every(
        (k) => v[k] === binding[k],
      ) &&
      v.plannedProfiles === 2000 &&
      v.verifiedPublicProfiles === 2000 &&
      v.publicPagesChecked === 20 &&
      v.detailedCardsChecked === 2000 &&
      v.operatorDatabaseAccounts === 196 &&
      v.makerDocumentsChecked === 4 &&
      Number.isSafeInteger(v.seedMs) &&
      v.seedMs >= 0 &&
      v.acceptanceMeasured === false &&
      v.snapshotEmitted === false,
    'scoped seed result',
  );
  return {
    ...binding,
    seedReceiptSha256: hash(receipt),
    verifiedPublicProfiles: 2000,
    publicPagesChecked: 20,
    detailedCardsChecked: 2000,
    operatorDatabaseAccounts: 196,
    makerDocumentsChecked: 4,
    acceptanceMeasured: false,
    snapshotEmitted: false,
  };
}

export function bindFullResult(input) {
  const checked = scopedSeed(input),
    { run, cleanup, binding } = input;
  const bytes = privateBytes(join(run, 'full-cleanup.json')),
    cp = fullJson(bytes);
  need(
    exact(cp, cleanup) &&
      exact(cp.binding, binding) &&
      cp.exactCreateStartRemove === true &&
      cp.absenceObservations === 2 &&
      cp.baselineRestoredTwice === true,
    'scoped cleanup',
  );
  return { ...checked, cleanupSha256: hash(bytes) };
}
