import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as checks from './cabinet-finalization.mjs';

// NFR-11: a confirmed reply must survive as an observation when the two-role QA scope cannot close.
test('save a negative round-trip receipt without erasing the confirmed expert reply or repeating a business action', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'imbc-two-role-proof-'));
  try {
    const file = join(tmp, 'result.json'), calls = [];
    const receipt = { passed: true, answered: true, persisted: true };
    const ok = await checks.finalizeRequestRoundTrip(receipt, [
      async () => { calls.push('first'); throw Error('context closed unexpectedly'); },
      async () => { calls.push('second'); },
    ], async () => { calls.push('authority'); throw Error('unconfirmed'); }, file);
    assert.equal(ok, false);
    assert.deepEqual(calls,['first','second','authority']);
    const saved = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(saved.answered && saved.persisted, true);
    assert.equal(saved.passed, false);
    assert.equal(saved.cleanupFailed && saved.scopeCloseFailed, true);
    assert.equal(saved.finalized, false);
  } finally { await rm(tmp, { recursive: true, force: true }); }
});
