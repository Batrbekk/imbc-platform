import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const uuidSource = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
const uuid = new RegExp('^' + uuidSource + '$');
const observerPrefix = new RegExp('^qa-observer-(' + uuidSource + ')@auth-qa\\.local$');
const manufacturerPrefix = new RegExp('^qa-manufacturer-(' + uuidSource + ')@cabinet-qa\\.local$');
const localOrigin = 'http://localhost:8786';
const stagingOrigin = 'http://127.0.0.1:18080';
const stageProject = 'imbc-staging-e8f1692';
const stageHost = 'imbc@imbc-dev-e1cde8dd.polandcentral.cloudapp.azure.com';
const localProject = 'imbc-portal-verification';
const actions = ['VERIFY_EMAIL', 'UPDATE_PASSWORD'];
const options = { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 20000, maxBuffer: 1024 * 1024 };

const allowedOrigin = (base, role) => {
  if ([localOrigin, stagingOrigin].includes(base)) return true;
  if (role !== 'manufacturer' || typeof base !== 'string') return false;
  // The disposable manufacturer suite separately attests its dynamically assigned local port.
  const url = new URL(base);
  return url.origin === base && url.protocol === 'http:' && url.hostname === 'localhost' && Number(url.port) > 1024;
};

/** Checks intended use and recipient before navigation. Keycloak itself verifies the HMAC on use. */
export function ownedActionSubject(url, { base, email, role, now = Date.now() / 1000 }) {
  assert(typeof email === 'string' &&
    ((role === 'observer' && observerPrefix.test(email)) || (role === 'manufacturer' && manufacturerPrefix.test(email))));
  assert(allowedOrigin(base, role));
  assert(url instanceof URL && url.origin === base && !url.username && !url.password && !url.hash &&
    url.pathname === '/kc/realms/imbc/login-actions/action-token');
  const keys = url.searchParams.getAll('key');
  assert(keys.length === 1 && keys[0].length < 8192);
  const segments = keys[0].split('.');
  assert(segments.length === 3 && segments.every(segment => /^[A-Za-z0-9_-]+$/.test(segment)));
  const decode = index => JSON.parse(Buffer.from(segments[index], 'base64url'));
  const header = decode(0), claims = decode(1);
  const issuer = base + '/kc/realms/imbc';
  assert(header.alg === 'HS512' && header.typ === 'JWT' && typeof header.kid === 'string' && header.kid.length > 0);
  assert(claims.iss === issuer && claims.aud === issuer && claims.azp === 'imbc-bff' && claims.typ === 'execute-actions' &&
    claims.eml === email && typeof claims.sub === 'string' && uuid.test(claims.sub) && claims.reduri === base + '/api/auth/login' &&
    Number.isSafeInteger(claims.iat) && Number.isSafeInteger(claims.exp) && claims.iat <= now + 60 && claims.exp > now &&
    claims.exp > claims.iat && claims.exp - claims.iat <= 259200 &&
    Array.isArray(claims.rqac) && claims.rqac.length === actions.length && actions.every(a => claims.rqac.includes(a)));
  return claims.sub;
}

const inspected = (kind, name) => JSON.parse(execFileSync('docker', [kind, 'inspect', name], options))[0];
function localRead(query) {
  const context = JSON.parse(execFileSync('docker', ['context', 'inspect'], options))[0];
  assert((process.env.DOCKER_HOST ?? context.Endpoints.docker.Host).startsWith('unix://'));
  const network = localProject + '_default';
  const workingDir = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
  const expected = { nginx: ['80/tcp', '8786'], mailpit: ['8025/tcp', '8787'], postgres: null };
  let postgres;
  for (const [service, port] of Object.entries(expected)) {
    const name = localProject + '-' + service + '-1';
    const c = inspected('container', name), labels = c.Config.Labels;
    assert(c.Name === '/' + name && c.State.Running && c.HostConfig.Privileged === false &&
      labels['com.docker.compose.project'] === localProject && labels['com.docker.compose.service'] === service &&
      realpathSync(labels['com.docker.compose.project.working_dir']) === workingDir);
    assert.deepEqual(Object.keys(c.NetworkSettings.Networks), [network]);
    assert.deepEqual(c.HostConfig.PortBindings ?? {}, port ? { [port[0]]: [{ HostIp: '127.0.0.1', HostPort: port[1] }] } : {});
    if (service === 'postgres') postgres = c.Id;
  }
  assert(/^[a-f0-9]{64}$/.test(postgres));
  return execFileSync('docker', ['exec', '-i', postgres, 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-U', 'imbc', '-d', 'imbc'],
    { ...options, input: query }).trim();
}

// Executed over the established pinned IMBC development SSH host. No relative paths, secret
// arguments, host changes, or production Compose operations. Only the existing guard and SELECT.
const stagingReadCode = String.raw`
import base64, fcntl, importlib.util, json, os, platform, re, socket, stat, subprocess, sys
from pathlib import Path

def require(ok):
    if not ok: raise ValueError()

def read(args, data=None):
    rtn = subprocess.run(args, env={"PATH":"/usr/sbin:/usr/bin:/sbin:/bin","HOME":"/root","LC_ALL":"C","DOCKER_HOST":"unix:///run/docker.sock"},
                         input=data, text=True, capture_output=True, check=True, timeout=18)
    return rtn.stdout.strip()

try:
    sys.dont_write_bytecode = True
    data = json.loads(base64.b64decode(INPUT, validate=True))
    rev = data["revision"]
    require(re.fullmatch('[a-f0-9]{40}', rev) and not rev.startswith('7db4d11'))
    require(platform.system() == 'Linux' and socket.gethostname().split('.')[0] == 'imbc-dev' and os.geteuid() == 0)
    project = 'imbc-staging-e8f1692'
    root = Path('/var/lib') / project
    run_lock = root / 'run.lock'
    active = root / 'portal-active'
    src = root / 'releases' / rev / 'src'
    git = ['/usr/bin/git', '-C', str(src)]
    relative = 'scripts/portal-qa/synthetic-catalog/staging.py'
    guard = src / relative
    sock = Path('/run/docker.sock')
    require(stat.S_ISSOCK(sock.lstat().st_mode) and sock.lstat().st_uid == 0)
    for p in (root, run_lock, active, src, guard):
        require(p.resolve() == p and p.lstat().st_uid == 0 and not (p.lstat().st_mode & 0o022))
    require(all(p.is_file() for p in (run_lock, active, guard)))
    with run_lock.open('rb') as lock:
        fcntl.flock(lock.fileno(), fcntl.LOCK_SH | fcntl.LOCK_NB)
        require(active.read_text().strip() == rev and read(git + ['rev-parse', 'HEAD']) == rev)
        require(read(git + ['ls-files', '--', relative]) == relative and not read(git + ['status', '--porcelain', '--', relative]))
        spec = importlib.util.spec_from_file_location('scoped_catalog_guard', guard)
        checker = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(checker)
        require(checker.PROJECT == project)
        pg = checker.containers(src, rev)['postgres']
        require(re.fullmatch('[a-f0-9]{64}', pg))
        require(read(['/usr/bin/docker', 'exec', '-i', pg, 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-U', 'imbc', '-d', 'imbc'], data["query"]) == 't')
    print('t')
except Exception:
    sys.exit(1)
`;

function readObserverScope({ base, revision }, query) {
  if (base === localOrigin) {
    assert(!revision);
    return localRead(query);
  }
  assert(base === stagingOrigin && /^[a-f0-9]{40}$/.test(revision ?? '') && !revision.startsWith('7db4d11'));
  assert.equal(process.env.PORTAL_STAGE_PROJECT, stageProject);
  const provided = process.env.PORTAL_STAGE_SSH_CONTROL;
  assert(typeof provided === 'string' && isAbsolute(provided));
  const own = process.getuid();
  const info = lstatSync(provided);
  const control = realpathSync(provided);
  const directory = lstatSync(dirname(control));
  assert(info.isSocket() && info.uid === own && (info.mode & 0o077) === 0 &&
    directory.isDirectory() && directory.uid === own && (directory.mode & 0o077) === 0);
  const ssh = ['-S', control, '-o', 'ControlMaster=no', '-o', 'ProxyCommand=false', '-o', 'BatchMode=yes'];
  // Require the same already authenticated, private control session as the loopback tunnel.
  // If it goes away, refuse instead of opening another connection.
  execFileSync('/usr/bin/ssh', [...ssh, '-O', 'check', stageHost], options);
  const request = Buffer.from(JSON.stringify({ revision, query })).toString('base64');
  return execFileSync('/usr/bin/ssh', [...ssh, '-T', stageHost, 'sudo -n /usr/bin/python3 -'],
    { ...options, timeout: 30000, input: 'INPUT = "' + request + '"\n' + stagingReadCode }).trim();
}

/** Confirm the actual isolated project is active before a browser can invite anyone. */
export function attestObserverQaScope(scope) {
  assert(readObserverScope(scope, 'begin read only; select true; commit;') === 't', 'Unable to attest the isolated QA database');
}

export function verifyOwnedObserverActivation(url, { base, revision, accountId, organizationId, email }) {
  assert(typeof accountId === 'string' && typeof organizationId === 'string' && uuid.test(accountId) && uuid.test(organizationId));
  const synthetic = observerPrefix.exec(email);
  assert(synthetic);
  const subject = ownedActionSubject(url, { base, email, role: 'observer' });
  const digest = createHash('sha256').update(subject).digest('hex');
  // All interpolated fields are fixed-domain strings validated above. Only the boolean leaves PG.
  const query = `begin read only;
    select count(*) = 1 from user_accounts u join organizations o on o.id = u.organization_id
    where u.id = '${accountId}'::uuid and o.id = '${organizationId}'::uuid and u.email = '${email}'
      and u.full_name = 'Portal QA SYNTHETIC Observer ${synthetic[1]}' and u.role = 'observer'
      and o.type = 'observer' and o.name = 'Наблюдатель (демо)' and u.state = 'invited' and u.last_sign_in_at is null
      and encode(sha256(convert_to(u.idp_subject, 'UTF8')), 'hex') = '${digest}';
    commit;`;
  assert(readObserverScope({ base, revision }, query) === 't', 'Activation must match the exact invited synthetic account');
}
