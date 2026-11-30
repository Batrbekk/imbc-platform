// Runtime attestation for a disposable local Docker Desktop project.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const opts = { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 10000, maxBuffer: 1024 * 1024 };
const docker = (...args) => execFileSync('docker', args, opts).trim();
const inspect = (kind, name) => JSON.parse(docker(kind, 'inspect', name))[0];
const integration = [
  'ADATA_API_TOKEN', 'ADATA_API_KEY', 'E_ONDIRIS_URL', 'EONDIRIS_URL', 'E_ONDIRIS_API_TOKEN', 'EONDIRIS_API_TOKEN',
  'MP_SMTP_RELAY_CONFIG', 'MAILPIT_RELAY_CONFIG',
];

export function attest() {
  const e = process.env;
  assert.equal(e.PORTAL_WRITE_CASE, 'manufacturer-request');
  assert.equal(e.PORTAL_QA_SCOPE, 'isolated-local');
  const project = e.PORTAL_QA_PROJECT;
  assert(/^portalmfrqa_[0-9a-f]{12}$/.test(project ?? ''));
  assert(!e.DOCKER_HOST && !e.DOCKER_CONTEXT && !e.DOCKER_CONFIG && !e.COMPOSE_FILE);
  assert.equal(docker('context', 'show'), 'desktop-linux');
  const endpoints = JSON.parse(docker('context', 'inspect', 'desktop-linux'))[0].Endpoints;
  assert(endpoints.docker.Host.startsWith('unix://'));

  const address = (value) => {
    const url = new URL(value);
    assert.equal(url.href, 'http://localhost:' + url.port + '/');
    assert(Number(url.port) > 1024);
    return url;
  };
  const app = address(e.PORTAL_BASE), mail = address(e.PORTAL_MAIL);
  assert.notEqual(app.port, mail.port);
  const configuration = lstatSync(e.PORTAL_ENV_FILE);
  assert(configuration.isFile() && !(configuration.mode & 0o077) && configuration.nlink === 1);
  assert(e.PORTAL_CHROME && lstatSync(e.PORTAL_CHROME).isFile());
  const inner = project + '_default', ingress = project + '_ingress';
  const a = inspect('network', inner), b = inspect('network', ingress);
  assert(a.Internal && !b.Internal);
  for (const item of [a, b]) assert.equal(item.Labels['com.docker.compose.project'], project);

  const services = {
    postgres: inner, valkey: inner, rustfs: inner, keycloak: inner, mailpit: inner, worker: inner, api: inner,
    web: inner, nginx: inner, 'technical-requirements-renderer': 'none', ingress,
  };
  const live = {};
  for (const [name, network] of Object.entries(services)) {
    const c = inspect('container', project + '-' + name + '-1');
    live[name] = c.Id;
    assert.equal(c.Config.Labels['com.docker.compose.project'], project);
    assert.equal(c.Config.Labels['com.docker.compose.service'], name);
    assert(c.State.Running && !c.HostConfig.Privileged);
    if (c.State.Health) assert.equal(c.State.Health.Status, 'healthy');
    assert.deepEqual(Object.keys(c.NetworkSettings.Networks).sort(), name === 'ingress' ? [inner, ingress].sort() : [network]);
    const ports = c.HostConfig.PortBindings ?? {};
    assert.deepEqual(ports, name === 'ingress' ? {
      '8080/tcp': [{ HostIp: '127.0.0.1', HostPort: app.port }],
      '8025/tcp': [{ HostIp: '127.0.0.1', HostPort: mail.port }],
    } : {});
    const vars = Object.fromEntries(c.Config.Env.map((value) => {
      const i = value.indexOf('=');
      return [value.slice(0, i), value.slice(i + 1)];
    }));
    assert(!integration.some((key) => vars[key]));
    assert(!vars.ADATA_AUTOMATIC_DISPATCH_ENABLED || vars.ADATA_AUTOMATIC_DISPATCH_ENABLED === 'false');
    assert(!vars.ADATA_QUARTERLY_SYNC_ENABLED || vars.ADATA_QUARTERLY_SYNC_ENABLED === 'false');
    assert(!vars.MP_SMTP_RELAY_ALL || vars.MP_SMTP_RELAY_ALL === 'false');
    if (name === 'api' || name === 'worker') {
      assert.equal(vars.SMTP_URL, 'smtp://mailpit:1025');
      assert.equal(vars.DEPLOYMENT_ENV, 'development');
      assert.equal(vars.PUBLIC_URL, app.origin);
      assert.equal(vars.DEV_FIXED_OTP_ENABLED, 'false');
      assert.equal(vars.S3_ENDPOINT, 'http://rustfs:9000');
      const db = new URL(vars.DATABASE_URL);
      assert.equal(db.hostname, 'postgres');
      assert.equal(db.pathname, '/imbc');
      assert.equal(db.username, 'imbc_app');
    }
    if (name === 'ingress') {
      assert.equal(c.Config.Image, 'nginx:1.29-alpine');
      const config = join(dirname(e.PORTAL_ENV_FILE), 'proxy.conf');
      assert.deepEqual(c.Mounts.map(({ Source, Destination, Type, RW }) => ({ Source, Destination, Type, RW })), [
        { Source: config, Destination: '/etc/nginx/nginx.conf', Type: 'bind', RW: false },
      ]);
      assert.equal(readFileSync(config, 'utf8'), 'events {}\nstream {\n' +
        '  server { listen 8080; proxy_pass nginx:80; }\n  server { listen 8025; proxy_pass mailpit:8025; }\n}\n');
    }
    if (name === 'keycloak') assert.equal(vars.KEYCLOAK_SMTP_HOST, 'mailpit');
    for (const volume of c.Mounts) {
      if (volume.Type === 'volume') assert(volume.Name.startsWith(project + '_'));
      else assert(volume.Type === 'bind' && volume.RW === false);
    }
  }
  assert.deepEqual(Object.keys(a.Containers).sort(),
    Object.entries(live).filter(([name]) => services[name] !== 'none').map(([, value]) => value).sort());
  assert.deepEqual(Object.keys(b.Containers), [live.ingress]);
  // Twelve seed drafts and six seed roles. Refuse a reused database or any recipient outside .local.
  assert.equal(readSQL(project, "select concat_ws('|',(select count(*) from user_accounts),(select count(*) from manufacturer_profile),(select count(*) from user_accounts where email !~* '@[^@]+[.]local$'),(select count(*) from operator_request));"), '6|12|0|0');
  return project;
}

export function readSQL(project, sql) {
  assert(/^portalmfrqa_[0-9a-f]{12}$/.test(project));
  return execFileSync('docker', [
    'exec', '-i', project + '-postgres-1', 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-U', 'imbc', '-d', 'imbc',
  ], { ...opts, input: 'begin read only;\n' + sql + '\nrollback;\n' }).trim();
}

function rehearseStageFact(project, { runId, bin }, fact) {
  assert(/^portalmfrqa_[0-9a-f]{12}$/.test(project));
  const script = fileURLToPath(new URL('./rehearse-subject.py', import.meta.url));
  try {
    return execFileSync('python3', ['-B', script], {
      ...opts, timeout: 40000, input: JSON.stringify({ project, runId, bin, ...fact }),
    }).trim();
  } catch (error) {
    const check = error.stderr?.match(/^Local staging fact failed: ([A-Za-z0-9_]{1,72})\n$/)?.[1];
    throw Object.assign(new Error('Local staging fact verification failed'), { safeFactCheck: check });
  }
}

export function rehearseStageSubject(project, identity, subject, phase) {
  assert.equal(rehearseStageFact(project, identity, { phase, subject }), 'ok');
}

export function rehearseStageNotices(project, identity, requestId, imbcMailbox) {
  return JSON.parse(rehearseStageFact(project, identity, { phase: 'notices', requestId, imbcMailbox }));
}
