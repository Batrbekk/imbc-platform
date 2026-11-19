// Admission is deliberately independent of Playwright and does not read the account/password roster.
import { basename, dirname, resolve } from 'node:path';
import { realpath } from 'node:fs/promises';
import { BUILD, MINUTE, contextBinding, hash, keys, need, Refusal } from './core.mjs';
import { absent, atomic, directory, privateRecord, readPrivate, reserve } from './files.mjs';
import { validateFixture } from '../contract.mjs';
const markers = ['session-commit.json', 'session-state.json', 'session-intent.json', 'session-preparer.lock'];
const decode = (bytes) => {
  try {
    return JSON.parse(bytes);
  } catch {
    throw new Refusal('unreadable-prepared-handoff');
  }
};
export async function refusePreparedManual(dir) {
  need(
    (await Promise.all(markers.map((p) => absent(dir, p)))).every(Boolean),
    'manual-fixture-cannot-bypass-prepared-handoff',
  );
}
export async function commitPrepared(dir, lease) {
  await lease.held();
  const jr = await readPrivate(dir, 'session-state.json'),
    j = decode(jr);
  need(j.state === 'ready' && j.ready?.producerLock === lease.id, 'wrong-commit-reservation');
  const out = await privateRecord(dir, 'fixture.json', 128 * 1024);
  need(
    Object.keys(out.identity).every((k) => out.identity[k] === j.ready.artifact[k]),
    'changed-before-commit',
  );
  await lease.held();
  await atomic(
    dir,
    'session-commit.json',
    {
      kind: 'imbc-nfr07-bff-committed-v2',
      producerLock: lease.id,
      stateSha256: hash(jr),
      artifactSha256: out.identity.sha256,
      deadline: j.ready.deadline,
    },
    true,
  );
}
export async function preparedAdmission(path, { now = Date.now } = {}) {
  need(
    resolve(path) === path && (await realpath(path)) === path && basename(path) === 'fixture.json',
    'expected-original-prepared-fixture',
  );
  const dir = await directory(dirname(path));
  const release = await reserve(dir);
  try {
    const { bytes, identity } = await privateRecord(dir, 'fixture.json', 128 * 1024),
      fixture = validateFixture(decode(bytes));
    const intentBytes = await readPrivate(dir, 'session-intent.json'),
      journalBytes = await readPrivate(dir, 'session-state.json');
    const intent = decode(intentBytes),
      j = decode(journalBytes),
      r = j.ready,
      ctx = fixture;
    need(
      keys(j, ['version', 'state', 'binding', 'pending', 'lastClock', 'devices', 'otpDebits', 'ready']) &&
        j.version === 2 &&
        j.state === 'ready' &&
        j.pending === null &&
        Array.isArray(j.devices) &&
        !j.devices.length &&
        Array.isArray(j.otpDebits) &&
        !j.otpDebits.length &&
        j.binding === contextBinding(intent) &&
        intent.purpose === 'imbc-nfr07-bff-disposable-v1' &&
        intent.dedicatedTenant === true &&
        intent.noExternalMail === true &&
        intent.isolatedEgress === true &&
        ctx.buildSha === intent.buildSha &&
        ctx.buildSha === BUILD &&
        ctx.configSha256 === intent.configSha256 &&
        ctx.cohort === intent.cohort &&
        ctx.target === intent.target,
      'producer-commit-required',
    );
    need(
      keys(r, ['artifact', 'producerLock', 'captureStartedAt', 'verifiedFrom', 'verifiedTo', 'linkedAt', 'deadline']) &&
        /^[a-f0-9]{64}$/.test(r.producerLock) &&
        r.producerLock !== release.id &&
        keys(r.artifact, ['dev', 'ino', 'sha256']) &&
        Object.keys(identity).every((k) => r.artifact[k] === identity[k]) &&
        [
          r.captureStartedAt,
          r.verifiedFrom,
          r.verifiedTo,
          r.linkedAt,
          j.lastClock,
          r.deadline,
          intent.approvedWindowUntilUnixMs,
        ].every((t) => Number.isSafeInteger(t) && t > 0) &&
        r.captureStartedAt <= r.verifiedFrom &&
        r.verifiedFrom <= r.verifiedTo &&
        r.verifiedTo <= r.linkedAt &&
        r.linkedAt <= j.lastClock &&
        j.lastClock < r.deadline &&
        r.deadline ===
          Math.min(intent.approvedWindowUntilUnixMs, r.captureStartedAt + 15 * MINUTE, r.verifiedFrom + 2 * MINUTE),
      'invalid-prepared-artifact-or-age',
    );
    const committedBytes = await readPrivate(dir, 'session-commit.json'),
      committed = decode(committedBytes);
    need(
      keys(committed, ['kind', 'producerLock', 'stateSha256', 'artifactSha256', 'deadline']) &&
        committed.kind === 'imbc-nfr07-bff-committed-v2' &&
        committed.producerLock === r.producerLock &&
        committed.stateSha256 === hash(journalBytes) &&
        committed.artifactSha256 === identity.sha256 &&
        committed.deadline === r.deadline,
      'producer-commit-witness-mismatch',
    );
    let last = j.lastClock;
    const attestTime = () => {
      const t = now();
      need(t >= last && t < r.deadline, 'fixture-no-longer-fresh');
      last = t;
    };
    const admit = async () => {
      await release.held();
      const [file, jr, it, ack] = await Promise.all([
        privateRecord(dir, 'fixture.json', 128 * 1024),
        readPrivate(dir, 'session-state.json'),
        readPrivate(dir, 'session-intent.json'),
        readPrivate(dir, 'session-commit.json'),
      ]);
      need(
        Object.keys(identity).every((k) => file.identity[k] === identity[k]) &&
          hash(jr) === hash(journalBytes) &&
          hash(it) === hash(intentBytes) &&
          hash(ack) === hash(committedBytes),
        'prepared-handoff-changed',
      );
      await release.held();
      attestTime();
    };
    await admit();
    return { fixture, admit, attestTime, release };
  } catch (e) {
    await release();
    throw e;
  }
}
