import assert from 'node:assert/strict';
import test from 'node:test';
import { preflight } from './native-preflight.mjs';

const commit = 'a'.repeat(40), exact = 'sha256:' + 'b'.repeat(64);
const env = { CI_COMMIT_SHA: commit, CI_COMMIT_REF_PROTECTED: 'true', CI_PIPELINE_SOURCE: 'push' };
const command = (tool, args) => tool === 'git' ? (args[0] === 'rev-parse' ? commit : '') :
  args[0] === 'context' ? 'unix:///run/docker.sock' : exact;

test('protected exact checkout and all preloaded immutable images pass without a pull', () => {
  const calls = [];
  preflight(env, (tool, args) => {
    calls.push([tool, args]);
    return command(tool, args);
  });
  assert.equal(calls.filter(([, args]) => args[0] === 'image' && args[1] === 'inspect').length, 4);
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
