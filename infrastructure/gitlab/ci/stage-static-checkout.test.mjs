import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const stage = fileURLToPath(new URL('./stage-static-checkout.sh', import.meta.url));
function invoke(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}
const git = (directory, ...args) => invoke('git', ['-C', directory, ...args]);
function sample(root) {
  const source = join(root, 'ci');
  invoke('git', ['init', '--quiet', source]);
  writeFileSync(join(source, 'requirements.txt'), 'original\n');
  git(source, 'add', 'requirements.txt');
  git(source, '-c', 'user.name=Test Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'original');
  const previous = git(source, 'rev-parse', 'HEAD');
  writeFileSync(join(source, 'requirements.txt'), 'current\n');
  git(source, 'add', 'requirements.txt');
  git(source, '-c', 'user.name=Test Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'current');
  const head = git(source, 'rev-parse', 'HEAD');
  git(source, 'checkout', '-q', '--detach', head);
  return { source, previous, head };
}
test('stages a clean, writable, exact detached checkout with original Git history and no origin', () => {
  const root = mkdtempSync(join(tmpdir(), 'imbc-static-checkout-'));
  try {
    const { source, previous, head } = sample(root);
    const staged = join(root, 'staged');
    writeFileSync(join(source, 'requirements.txt'), 'dirty original checkout\n');
    writeFileSync(join(source, 'job-local.tmp'), 'not staged\n');
    invoke('bash', [stage, source, head, staged]);
    assert.equal(git(staged, 'rev-parse', 'HEAD'), head);
    assert.equal(git(staged, 'show', previous + ':requirements.txt'), 'original');
    assert.equal(git(staged, 'remote'), '');
    assert.equal(git(staged, 'status', '--porcelain'), '');
    assert.equal(readFileSync(join(staged, 'requirements.txt'), 'utf8'), 'current\n');
    assert.equal(existsSync(join(staged, 'job-local.tmp')), false);
    writeFileSync(join(staged, 'writable.test'), '');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test('refuses shallow sources and an incorrect expected commit before staging', () => {
  const root = mkdtempSync(join(tmpdir(), 'imbc-static-depth-'));
  try {
    const { source, previous, head } = sample(root);
    const shallow = join(root, 'shallow'), staged = join(root, 'staged');
    invoke('git', ['clone', '--quiet', '--no-local', '--depth', '1', source, shallow]);
    for (const [input, sha, expected] of [[source, previous, 'match'], [shallow, head, 'full history']]) {
      const run = spawnSync('bash', [stage, input, sha, staged], { encoding: 'utf8' });
      assert.equal(run.status, 1);
      assert.match(run.stderr, new RegExp(expected, 'u'));
      assert.equal(existsSync(staged), false);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
