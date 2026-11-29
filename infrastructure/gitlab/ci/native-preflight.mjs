import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const pins = JSON.parse(readFileSync(new URL('./native-images.json', import.meta.url), 'utf8'));
const migrationImage = "imbc/keycloak:migration-test-26.8.2";

export function preflight(env, invoke) {
  const source = env.CI_COMMIT_SHA ?? '';
  if (env.CI_COMMIT_REF_PROTECTED !== 'true' || env.CI_PIPELINE_SOURCE === 'merge_request_event' ||
      !/^[0-9a-f]{40}$/.test(source) || invoke('git', ['rev-parse', 'HEAD']) !== source) {
    throw new Error('Native verification requires the exact checkout of a protected GitLab ref');
  }
  if (invoke('git', ['status', '--porcelain=v1', '--untracked-files=normal']) !== '')
    throw new Error('Native verification requires a clean tracked and untracked workspace');
  if (env.DOCKER_CONTEXT || env.DOCKER_HOST) throw new Error('Native runner cannot override its local Docker context');
  const endpoint = invoke('docker', ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']);
  if (!/^unix:\/\/\/[^\s]+$/.test(endpoint)) throw new Error('Native runner requires a local Unix Docker endpoint');
  for (const [alias, pin] of Object.entries(pins)) {
    const pinned = invoke('docker', ['image', 'inspect', '--format', '{{.Id}}', pin]);
    if (!/^sha256:[0-9a-f]{64}$/.test(pinned) || invoke('docker', ['image', 'inspect', '--format', '{{.Id}}', alias]) !== pinned)
      throw new Error('Preloaded native image alias does not match its recorded digest');
  }
  const identitySource = invoke('docker', ['image', 'inspect', '--format',
    '{{index .Config.Labels "org.opencontainers.image.revision"}}', migrationImage]);
  if (identitySource !== source) throw new Error('The prebuilt IMBC migration identity image must match the protected checkout');
}

function invoke(tool, args) {
  const result = spawnSync(tool, args, { cwd: root, encoding: 'utf8' });
  if (result.status !== 0) throw new Error('Runner prerequisite unavailable; inspect on the protected runner');
  return result.stdout.trim();
}

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
function requireReceipt(condition) {
  if (!condition) throw new Error('Native phase coverage, counts, or cleanup receipt is incomplete');
}

export function summarizeNative(run, groups, sourceSha) {
  const result = readJson(join(run, 'RESULT.json'));
  const names = Object.keys(groups);
  requireReceipt(result.success === true && result.sourceDrift === 0 &&
    result.failed === 0 && result.pending === 0 && result.todo === 0 &&
    Array.isArray(result.phases) && result.phases.length === names.length &&
    /^[0-9a-f]{40}$/.test(sourceSha));
  const phases = names.map((name) => {
    requireReceipt(/^[a-z0-9_]+$/.test(name));
    const matches = result.phases.filter((phase) => phase.name === name);
    requireReceipt(matches.length === 1);
    const [phase] = matches;
    requireReceipt(Array.isArray(phase.files) && JSON.stringify([...phase.files].sort()) === JSON.stringify([...groups[name]].sort()) &&
      Number.isSafeInteger(phase.passed) && phase.passed > 0 && phase.failed === 0 && phase.pending === 0 && phase.todo === 0 &&
      readJson(join(run, name, name + '-unhandled.json')).count === 0);
    const cleanup = name === 'unit_only' ? [] : readJson(join(run, name, 'cleanup.json'));
    const minimum = name === 'unit_only' ? 0 : phase.mode === 'smtp' ? 2 : 1;
    requireReceipt(Array.isArray(cleanup) &&
      cleanup.every((entry) => entry && /^[0-9a-f]{64}$/.test(entry.capturedId) &&
        (entry.kind === undefined || entry.kind === 'network') &&
        (entry.removed === true || entry.alreadyRemoved === true)) &&
      new Set(cleanup.map((entry) => entry.capturedId)).size === cleanup.length);
    const networks = cleanup.filter((entry) => entry.kind === 'network');
    const containers = cleanup.length - networks.length;
    requireReceipt(name === 'migration_invites'
      ? phase.mode === 'smtp' && networks.length === 1 && networks[0].removed === true && containers >= 3
      : networks.length === 0 && containers >= minimum);
    return { name, files: phase.files.length, passed: phase.passed, cleanupCompleted: cleanup.length };
  });
  requireReceipt(result.testFiles === phases.reduce((sum, phase) => sum + phase.files, 0) &&
    result.passed === phases.reduce((sum, phase) => sum + phase.passed, 0));
  return { version: 1, status: 'passed', sourceSha, files: result.testFiles, passed: result.passed,
    failed: 0, pending: 0, todo: 0, unhandled: 0, sourceDrift: 0, phases };
}

async function runOwned(sourceSha) {
  const scratch = mkdtempSync(join(tmpdir(), 'imbc-gitlab-native-'));
  let receipt;
  try {
    const proc = spawn(process.execPath, ['scripts/run-api-native.mjs'], {
      cwd: root, env: { ...process.env, TMPDIR: scratch }, stdio: 'ignore',
    });
    let interrupted = false;
    const stop = () => {
      interrupted = true;
      proc.kill('SIGTERM');
    };
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
    let succeeded;
    try {
      succeeded = await new Promise((resolve, reject) => {
        proc.once('error', reject);
        proc.once('close', (code, signal) => resolve(code === 0 && signal === null));
      });
    } finally {
      process.removeListener('SIGTERM', stop);
      process.removeListener('SIGINT', stop);
    }
    if (succeeded && !interrupted) {
      const dirs = readdirSync(scratch, { withFileTypes: true }).filter((entry) =>
        entry.isDirectory() && /^imbc-api-native-[a-zA-Z0-9]+$/.test(entry.name));
      requireReceipt(dirs.length === 1);
      const groups = readJson(join(root, 'apps/api/test/native-suite-manifest.json')).groups;
      receipt = summarizeNative(join(scratch, dirs[0].name), groups, sourceSha);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  if (!receipt) throw new Error('Native verification failed; owned temporary files were removed');
  const report = join(root, 'infrastructure/gitlab/.results/native-receipt.json');
  mkdirSync(dirname(report), { recursive: true, mode: 0o700 });
  writeFileSync(report, JSON.stringify({ ...receipt, scratchCleanup: true }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(`Native verification: ${receipt.passed} tests in ${receipt.files} files; owned cleanup recorded`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (!/^v26\./.test(process.version)) throw new Error('Protected native runner requires Node 26');
    preflight(process.env, invoke);
    const args = process.argv.slice(2);
    if (args.length > 1 || (args.length === 1 && args[0] !== '--check-only'))
      throw new Error('Use --check-only or no arguments');
    if (args.length === 0) await runOwned(process.env.CI_COMMIT_SHA);
  } catch (error) {
    // Filesystem and parser exceptions could include private paths or content.
    console.error(error?.constructor === Error && !error.code ? error.message : 'Native prerequisite or sanitized receipt unavailable');
    process.exitCode = 1;
  }
}
