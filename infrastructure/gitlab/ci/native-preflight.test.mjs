import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { preflight, summarizeNative } from './native-preflight.mjs';

const commit = 'a'.repeat(40), exact = 'sha256:' + 'b'.repeat(64);
const env = { CI_COMMIT_SHA: commit, CI_COMMIT_REF_PROTECTED: 'true', CI_PIPELINE_SOURCE: 'push' };
const command = (tool, args) => tool === 'git' ? (args[0] === 'rev-parse' ? commit : '') :
  args[0] === 'context' ? 'unix:///run/docker.sock' : args.some((arg) => arg.includes('org.opencontainers.image.revision')) ? commit : exact;

test('protected exact checkout and all preloaded immutable images pass without a pull', () => {
  const calls = [];
  preflight(env, (tool, args) => {
    calls.push([tool, args]);
    return command(tool, args);
  });
  assert.equal(calls.filter(([, args]) => args[0] === 'image' && args[1] === 'inspect').length, 5);
  assert.equal(calls.some(([, args]) => args.includes('pull')), false);
});

test('refuses unprotected checkout, wrong commit, and an overridden or remote daemon', () => {
  for (const patch of [{ CI_COMMIT_REF_PROTECTED: 'false' }, { CI_PIPELINE_SOURCE: 'merge_request_event' }, { CI_COMMIT_SHA: 'c'.repeat(40) },
    { DOCKER_HOST: 'unix:///elsewhere.sock' }, { DOCKER_CONTEXT: 'elsewhere' }])
    assert.throws(() => preflight({ ...env, ...patch }, command));
  assert.throws(() => preflight(env, (tool, args) => args[0] === 'context' ? 'tcp://test.invalid:2375' : command(tool, args)));
  assert.throws(() => preflight(env, (tool, args) => args[0] === 'status' ? '?? extra.test.ts' : command(tool, args)),
    /clean tracked and untracked/u);
});

test('refuses a retagged or absent native dependency before tests', () => {
  assert.throws(() => preflight(env, (tool, args) => args.at(-1) === 'axllent/mailpit:latest' ? 'sha256:' + 'd'.repeat(64) : command(tool, args)),
    /recorded digest/u);
  assert.throws(() => preflight(env, (tool, args) => args.includes('inspect') && args[0] === 'image' ? '' : command(tool, args)),
    /recorded digest/u);
});

test('refuses a migration fixture image from a different protected checkout', () => {
  assert.throws(() => preflight(env, (tool, args) => args.at(-1) === 'imbc/keycloak:migration-test-26.8.2'
    ? 'e'.repeat(40) : command(tool, args)), /must match the protected checkout/u);
});

test('exports only exact aggregate/phase counts and accepts no incomplete native cleanup', () => {
  const root = mkdtempSync(join(tmpdir(), 'imbc-native-receipt-fixture-'));
  const json = (name, value) => {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(value));
  };
  try {
    const groups = { unit_only: ['test/product.test.ts'], local_smtp: ['test/inbox.integration.test.ts'],
      migration_invites: ['test/migration-invites.integration.test.ts'] };
    const zero = { failed: 0, pending: 0, todo: 0 };
    json('RESULT.json', { success: true, sourceDrift: 0, ...zero, runDirectory: root, passed: 48, testFiles: 3, phases: [
      { name: 'unit_only', files: groups.unit_only, passed: 3, ...zero },
      { name: 'local_smtp', mode: 'smtp', files: groups.local_smtp, passed: 2, ...zero },
      { name: 'migration_invites', mode: 'smtp', files: groups.migration_invites, passed: 43, ...zero },
    ] });
    json('unit_only/unit_only-unhandled.json', { count: 0, errors: [] });
    json('local_smtp/local_smtp-unhandled.json', { count: 0, errors: [] });
    json('local_smtp/cleanup.json', [{ capturedId: 'a'.repeat(64), removed: true },
      { capturedId: 'b'.repeat(64), alreadyRemoved: true }]);
    json('migration_invites/migration_invites-unhandled.json', { count: 0, errors: [] });
    const migrationContainers = [
      { capturedId: 'c'.repeat(64), removed: true },
      { capturedId: 'd'.repeat(64), alreadyRemoved: true },
      { capturedId: 'e'.repeat(64), removed: true },
    ];
    const migrationNetwork = { capturedId: 'f'.repeat(64), removed: true, kind: 'network' };
    json('migration_invites/cleanup.json', [...migrationContainers, migrationNetwork]);
    json('local_smtp/private/must-not-export.json', { internal: 'fixture-only' });
    const receipt = summarizeNative(root, groups, commit);
    assert.deepEqual(receipt, { version: 1, status: 'passed', sourceSha: commit, files: 3, passed: 48,
      ...zero, unhandled: 0, sourceDrift: 0, phases: [
        { name: 'unit_only', files: 1, passed: 3, cleanupCompleted: 0 },
        { name: 'local_smtp', files: 1, passed: 2, cleanupCompleted: 2 },
        { name: 'migration_invites', files: 1, passed: 43, cleanupCompleted: 4 },
      ] });
    json('migration_invites/cleanup.json', migrationContainers);
    assert.throws(() => summarizeNative(root, groups, commit), /receipt is incomplete/u);
    json('migration_invites/cleanup.json', [...migrationContainers, migrationNetwork]);
    json('local_smtp/cleanup.json', [{ capturedId: 'a'.repeat(64), removed: true }]);
    assert.throws(() => summarizeNative(root, groups, commit), /receipt is incomplete/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
