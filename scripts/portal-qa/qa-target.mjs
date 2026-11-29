// Each browser session is tied to a specific locally owned test stack or a live SSH attestation.
// A URL, synthetic email, environment flag or old release receipt is never sufficient.
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const refuse = () => {
  throw new Error('QA scope refused');
};
const check = (ok) => {
  if (!ok) refuse();
};
const stage = 'imbc-staging-e8f1692',
  local = 'imbc-portal-verification';
const repo = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
const required = {
  nginx: '80/tcp',
  mailpit: '8025/tcp',
  postgres: null,
  keycloak: null,
  api: null,
  worker: null,
  web: null,
  rustfs: null,
  valkey: null,
};
const integration = [
  'ADATA_API_TOKEN',
  'ADATA_API_KEY',
  'E_ONDIRIS_URL',
  'EONDIRIS_URL',
  'E_ONDIRIS_API_TOKEN',
  'EONDIRIS_API_TOKEN',
  'MP_SMTP_RELAY_CONFIG',
  'MAILPIT_RELAY_CONFIG',
];
const docker = (...a) =>
  execFileSync('docker', a, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 10000,
    maxBuffer: 4 * 1024 * 1024,
  }).trim();

export function stagingTarget(value) {
  check(
    typeof value === 'string' &&
      value.length < 255 &&
      /^[a-z_][a-z0-9_-]{0,31}@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i.test(value),
  );
  return value;
}
export async function gateBrowserRoute(route, origin, checkTarget) {
  try {
    const req = route.request(),
      u = new URL(req.url());
    if (u.origin !== origin) return await route.abort();
    if (
      !['GET', 'HEAD', 'OPTIONS'].includes(req.method()) ||
      u.pathname.startsWith('/kc/') ||
      u.pathname.startsWith('/api/auth/')
    )
      await checkTarget();
    return await route.continue();
  } catch {
    return route.abort().catch(() => {});
  }
}
function validateDocker() {
  const c = JSON.parse(docker('context', 'inspect'))[0];
  check(
    !process.env.DOCKER_HOST &&
      !process.env.DOCKER_CONTEXT &&
      !process.env.DOCKER_CONFIG &&
      c.Endpoints.docker.Host.startsWith('unix://'),
  );
}
function fixedLocal(e) {
  check(
    e.PORTAL_QA_PROJECT === local &&
      e.PORTAL_BASE === 'http://localhost:8786' &&
      e.PORTAL_MAIL?.replace(/\/$/, '') === 'http://localhost:8787',
  );
  validateDocker();
  const services = Object.keys(required);
  const names = services.map((s) => local + '-' + s + '-1');
  const inspected = JSON.parse(docker('container', 'inspect', ...names));
  const expected = {};
  for (const c of inspected) {
    const labels = c.Config.Labels,
      svc = labels['com.docker.compose.service'],
      net = local + '_default';
    check(
      services.includes(svc) &&
        c.Name === '/' + local + '-' + svc + '-1' &&
        labels['com.docker.compose.project'] === local &&
        realpathSync(labels['com.docker.compose.project.working_dir']) === repo,
    );
    check(
      c.State.Running &&
        !c.State.Restarting &&
        !c.HostConfig.Privileged &&
        Object.keys(c.NetworkSettings.Networks).join(',') === net,
    );
    const b = c.HostConfig.PortBindings ?? {},
      port = svc === 'rustfs' && Object.keys(b).length ? '9001/tcp' : required[svc];
    check(
      port
        ? Object.keys(b).join(',') === port &&
            b[port].length === 1 &&
            b[port][0].HostIp === '127.0.0.1' &&
            b[port][0].HostPort === { nginx: '8786', mailpit: '8787', rustfs: '8788' }[svc]
        : !Object.keys(b).length,
    );
    for (const m of c.Mounts) check(m.Type === 'volume' ? m.Name.startsWith(local + '_') : m.Type === 'bind' && !m.RW);
    const vars = Object.fromEntries(c.Config.Env.map((v) => [v.slice(0, v.indexOf('=')), v.slice(v.indexOf('=') + 1)]));
    check(
      integration.every((k) => !vars[k]) &&
        ['', 'false'].includes(vars.ADATA_AUTOMATIC_DISPATCH_ENABLED ?? '') &&
        ['', 'false'].includes(vars.MP_SMTP_RELAY_ALL ?? ''),
    );
    if (svc === 'api' || svc === 'worker') {
      const db = new URL(vars.DATABASE_URL);
      check(
        db.hostname === 'postgres' &&
          db.pathname === '/imbc' &&
          db.username === 'imbc_app' &&
          vars.S3_ENDPOINT === 'http://rustfs:9000' &&
          vars.SMTP_URL === 'smtp://mailpit:1025' &&
          vars.PUBLIC_URL === e.PORTAL_BASE,
      );
    }
    if (svc === 'keycloak') check(vars.KEYCLOAK_SMTP_HOST === 'mailpit');
    expected[svc] = c.Id;
  }
  check(Object.keys(expected).length === services.length);
  const net = JSON.parse(docker('network', 'inspect', local + '_default'))[0];
  check(
    net.Labels['com.docker.compose.project'] === local &&
      Object.keys(net.Containers).sort().join(',') === Object.values(expected).sort().join(','),
  );
  const external = docker(
    'exec',
    expected.postgres,
    'psql',
    '-XAt',
    '-v',
    'ON_ERROR_STOP=1',
    '-U',
    'imbc',
    '-d',
    'imbc',
    '-c',
    "SELECT NOT EXISTS (SELECT FROM user_accounts WHERE email !~* '@[^@]+[.]local$') AND NOT EXISTS (SELECT FROM organizations WHERE nullif(btrim(notification_mailbox),'') is not null AND btrim(notification_mailbox) !~* '@[^@]+[.]local$')",
  );
  check(external === 't');
  return { project: local, ids: Object.values(expected), api: expected.api };
}
export function runtimeStamp(rows, networks) {
  check(rows.length > 0 && networks.length > 0 && rows.every((r) => r.running && !r.restarting));
  return JSON.stringify([
    rows.toSorted((a, b) => a.id.localeCompare(b.id)),
    networks.toSorted((a, b) => a.id.localeCompare(b.id)),
  ]);
}
function stamp(ids) {
  const fmt =
    '{"id":{{json .Id}},"started":{{json .State.StartedAt}},"running":{{.State.Running}},"restarting":{{.State.Restarting}},"networks":{{json .NetworkSettings.Networks}},"ports":{{json .NetworkSettings.Ports}},"bindings":{{json .HostConfig.PortBindings}}}';
  const rows = docker('container', 'inspect', '--format', fmt, ...ids)
    .split('\n')
    .map((line) => JSON.parse(line));
  check(rows.length === ids.length && rows.every((c) => ids.includes(c.id)));
  // The renderer uses Docker's "none" network: no interface or peers can reach it.
  const networks = [...new Set(rows.flatMap((r) => Object.keys(r.networks)))].filter((n) => n !== 'none').sort();
  check(networks.length >= 1 && networks.length <= 2);
  const netFmt = '{"id":{{json .Id}},"members":{{json .Containers}}}';
  const peers = docker('network', 'inspect', '--format', netFmt, ...networks)
    .split('\n')
    .map((line) => JSON.parse(line));
  return runtimeStamp(rows, peers);
}
async function bindLocalIdentity(p, e) {
  const inside = docker(
    'exec',
    p.api,
    'node',
    '-e',
    "fetch('http://keycloak:8080/kc/realms/imbc/protocol/openid-connect/certs',{redirect:'error'}).then(async r=>{if(!r.ok)throw Error();console.log(JSON.stringify((await r.json()).keys))}).catch(()=>process.exit(1))",
  );
  const res = await fetch(new URL('/kc/realms/imbc/protocol/openid-connect/certs', e.PORTAL_BASE), {
    redirect: 'error',
    signal: AbortSignal.timeout(6000),
  });
  check(res.ok);
  const keys = (await res.json()).keys;
  check(Array.isArray(keys) && keys.length > 0 && JSON.stringify(keys) === inside);
}
let active;
export async function browserAuthority() {
  return (active ??= createAuthority(process.env).catch(() => refuse()));
}
async function createAuthority(e) {
  check(!e.DEBUG && !e.PWDEBUG);
  if (e.PORTAL_QA_SCOPE === 'isolated-staging') {
    check(e.PORTAL_QA_PROJECT === stage);
    const { attestStage } = await import('./manufacturer-request/stage-scope.mjs');
    return attestStage();
  }
  let data;
  if (e.PORTAL_QA_SCOPE === 'local') data = fixedLocal(e);
  else if (e.PORTAL_QA_SCOPE === 'isolated-local') {
    const { attest } = await import('./manufacturer-request/scope.mjs');
    const project = attest();
    const ids = docker(
      'ps',
      '--no-trunc',
      '--filter',
      'label=com.docker.compose.project=' + project,
      '--format',
      '{{.ID}}',
    ).split('\n');
    check(ids.length >= 8 && ids.every((x) => /^[a-f0-9]{64}$/.test(x)));
    data = { project, ids, api: project + '-api-1' };
  } else refuse();
  const baseline = stamp(data.ids);
  await bindLocalIdentity(data, e);
  const ctl = new AbortController();
  let closed = false;
  const ensure = async () => {
    try {
      check(!closed && !ctl.signal.aborted && stamp(data.ids) === baseline);
    } catch {
      ctl.abort();
      refuse();
    }
  };
  await ensure();
  return {
    signal: ctl.signal,
    ensure,
    close: async () => {
      if (!closed) await ensure();
      closed = true;
    },
  };
}
