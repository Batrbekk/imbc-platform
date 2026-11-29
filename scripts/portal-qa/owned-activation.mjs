import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { browserAuthority } from './qa-target.mjs';
import { fileURLToPath } from 'node:url';

const uuidSource = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
const uuid = new RegExp('^' + uuidSource + '$');
const observerPrefix = new RegExp('^qa-observer-(' + uuidSource + ')@auth-qa\\.local$');
const manufacturerPrefix = new RegExp('^qa-manufacturer-(' + uuidSource + ')@cabinet-qa\\.local$');
const localOrigin = 'http://localhost:8786';
const stagingOrigin = 'http://127.0.0.1:18080';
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

export async function attestObserverQaScope({base,revision}) {
  const scope=await browserAuthority();
  assert([localOrigin,stagingOrigin].includes(base)&&scope.revision===revision);
  await scope.ensure();
}

export async function verifyOwnedObserverActivation(url, { base, revision, accountId, organizationId, email }) {
  assert(typeof accountId === 'string' && typeof organizationId === 'string' && uuid.test(accountId) && uuid.test(organizationId));
  const synthetic = observerPrefix.exec(email);
  assert(synthetic);
  const subject = ownedActionSubject(url, { base, email, role: 'observer' });
  const digest = createHash('sha256').update(subject).digest('hex');
  const authority=await browserAuthority();
  assert(authority.revision===revision);
  await authority.ensure();
  if(base===stagingOrigin) {
    assert(await authority.checkObserver({account:accountId,organization:organizationId,run:synthetic[1],hash:digest}),
      'Activation must match the exact invited synthetic account');
    return;
  }
  assert(base===localOrigin&&!revision);
  // All interpolated fields are fixed-domain strings validated above. Only the boolean leaves PG.
  const query = `begin read only;
    select count(*) = 1 from user_accounts u join organizations o on o.id = u.organization_id
    where u.id = '${accountId}'::uuid and o.id = '${organizationId}'::uuid and u.email = '${email}'
      and u.full_name = 'Portal QA SYNTHETIC Observer ${synthetic[1]}' and u.role = 'observer'
      and o.type = 'observer' and o.name = 'Наблюдатель (демо)' and u.state = 'invited' and u.last_sign_in_at is null
      and encode(sha256(convert_to(u.idp_subject, 'UTF8')), 'hex') = '${digest}';
    commit;`;
  assert(localRead(query) === 't', 'Activation must match the exact invited synthetic account');
}
