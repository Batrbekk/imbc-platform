import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const pins = JSON.parse(readFileSync(new URL('./native-images.json', import.meta.url), 'utf8'));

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
}

function invoke(tool, args) {
  const result = spawnSync(tool, args, { cwd: root, encoding: 'utf8' });
  if (result.status !== 0) throw new Error('Runner prerequisite unavailable; inspect on the protected runner');
  return result.stdout.trim();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    if (!/^v26\./.test(process.version)) throw new Error('Protected native runner requires Node 26');
    preflight(process.env, invoke);
    const result = spawnSync(process.execPath, ['scripts/run-api-native.mjs'], { cwd: root, stdio: 'inherit' });
    process.exitCode = result.status === 0 ? 0 : 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Native preflight failed');
    process.exitCode = 1;
  }
}
