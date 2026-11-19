import { createHash } from 'node:crypto';

// Local upgrade rehearsal only. This module plans three disjoint Compose
// projects; it never starts Docker or reads the caller's environment.
const exact = {
  r1: {
    sha: 'bb967a10450162406eaddafc2361457e35237b48',
    compose: '954ac47e27e6097e8dcdf00aef895adf2f64f109ab63312f1b01b2e6f2ed8826',
    model: '0bfd4b6f5a2c7f5b13a6caab01c4ca1b86828f9b129e3f0a783b1983fc6e0108',
    browser: '070ba86ec76482090d730f096d1779402487dd2563d7cf05a639be62593ab45e',
  },
  e8: {
    sha: 'e8f16925196e149220a3f7dca6e7421767c68ff6',
    compose: '35a269f698bdc8548a5ccd08ff9a93adf1081283cc8ba1099815194c73f9f4ef',
    model: 'b0ef78a6c4f81607b7c7cdca643b9418bfd4d049f5c5de65be7ea59869eab7e5',
    browser: '90f69614b7788fd3d1a0a0e7e9eff71f45d797fdcc604416e53a30be25d57438',
  },
};
const baseServices = ['postgres', 'valkey', 'rustfs-perms', 'rustfs', 'buckets', 'mailpit'];
const application = { api: 'api', worker: 'api', web: 'web', keycloak: 'identity', 'technical-requirements-renderer': 'renderer' };
const phases = {
  base: baseServices,
  r1: ['keycloak', 'api', 'web', 'nginx'],
  e8: ['keycloak', 'technical-requirements-renderer', 'api', 'worker', 'web', 'nginx'],
};
const bindSource = {
  postgres: './infrastructure/postgres/init.sql',
  keycloak: './infrastructure/keycloak/imbc-realm.json',
  nginx: './infrastructure/nginx/nginx.conf',
};
const assetTargets = {
  postgres: '/docker-entrypoint-initdb.d/10-init.sql',
  keycloak: '/opt/keycloak/data/import/imbc-realm.json',
  nginx: '/etc/nginx/nginx.conf',
};
const qemu = '/dev/.buildkit_qemu_emulator';
const qemuSha256 = 'dddfd008b8f70ff5d8d582318620b433f070457ba42f1a1b70865ff3011aea13';
const sha = value => createHash('sha256').update(value).digest('hex');
const canonical = value => JSON.stringify(value, (_, v) => v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
function requirePlan(result, stage) { if (!result) throw new Error('owned upgrade Compose refused: ' + stage); }

function qualifiedBrowser(bytes, kind) {
  requirePlan(Buffer.isBuffer(bytes) && sha(bytes) === exact[kind].browser, 'browser-image-pins');
  const d = JSON.parse(bytes);
  requirePlan(d.sourceSha === exact[kind].sha && d.syntheticOnly === true && d.workersStarted === false &&
    d.externalBrowserRequests === 0 && d.scratchCleaned === true, 'browser-receipt-scope');
  return d;
}

function bindPath(service, m, family, work) {
  requirePlan(m.type === 'bind' && m.source === bindSource[service] && m.target === assetTargets[service] &&
    m.read_only === true, 'source-bind');
  return { ...m, source: `${work}/inputs/${family}/${m.source.slice(2)}`, bind: { create_host_path: false } };
}

function pinFor(name, receipt, previous, phase, short) {
  const role = Object.hasOwn(application, name) ? application[name] : null;
  const found = role ? receipt.applicationImages[role] : receipt.supportingImages[name];
  const platform = role && phase === 'e8' ? 'linux/amd64' : 'linux/arm64';
  requirePlan(found && found.platform === platform && /^sha256:[a-f0-9]{64}$/.test(found.manifest) &&
    /^sha256:[a-f0-9]{64}$/.test(found.config), 'image-pin');
  if (!role) {
    const earlier = previous.supportingImages[name];
    requirePlan(earlier?.manifest === found.manifest && earlier?.config === found.config &&
      earlier?.platform === found.platform, 'shared-support-pin');
  }
  const image = `imbc-upgrade/${short}-${role ? phase : 'base'}-${role ?? name}:fixture`;
  return { image, platform, manifest: found.manifest, config: found.config, archiveSha256: found.archiveSha256,
    cachedSource: found.cachedSource, defaultCommand: found.defaultCommand, source: role ? receipt.sourceSha : null };
}

// Derive template with Docker Compose 2.38.2-desktop.1: config --no-interpolate
// --no-consistency --no-normalize --no-path-resolution --format json.
export function planOwnedUpgradeCompose({ phase, nonce, origin, composeBytes, template, r1Browser, e8Browser }) {
  requirePlan(Object.hasOwn(phases, phase) && /^[a-f0-9]{32}$/.test(nonce ?? ''), 'attempt');
  const originPort = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{3,4})$/.exec(origin ?? '')?.[1];
  requirePlan(Number(originPort) >= 1024 && Number(originPort) <= 65535, 'loopback-origin');
  const family = phase === 'e8' ? 'e8' : 'r1';
  requirePlan(Buffer.isBuffer(composeBytes) && sha(composeBytes) === exact[family].compose &&
    sha(canonical(template)) === exact[family].model, 'compose-source');
  const r1 = qualifiedBrowser(r1Browser, 'r1');
  const e8 = qualifiedBrowser(e8Browser, 'e8');
  const current = family === 'e8' ? e8 : r1;
  const previous = family === 'e8' ? r1 : e8;
  const short = nonce.slice(0, 16);
  const network = 'r1upgrade_' + short;
  const work = '/tmp/r1upgrade-' + nonce;
  const name = 'imbcup' + short + phase;
  const database = phase === 'e8' ? 'imbc_r2_upgrade_' + short : 'imbc';
  const services = {}, expected = {}, volumes = {};
  const bindInputs = [];

  for (const service of phases[phase]) {
    const item = structuredClone(template.services[service]);
    const pin = expected[service] = pinFor(service, current, previous, phase, short);
    item.image = pin.image;
    item.platform = pin.platform;
    item.restart = 'no';
    item.pull_policy = 'never';
    item.labels = { 'imbc.lab.nonce': nonce, 'imbc.lab.phase': phase, 'imbc.lab.service': service };
    item.logging = service === 'nginx' ? { driver: 'none' }
      : { driver: 'local', options: { 'max-size': '2m', 'max-file': '2' } };
    delete item.build;
    delete item.ports;
    if (item.depends_on) {
      item.depends_on = Object.fromEntries(Object.entries(item.depends_on).filter(([k]) => phases[phase].includes(k)));
      if (Object.keys(item.depends_on).length === 0) delete item.depends_on;
    }
    if (item.volumes) {
      item.volumes = item.volumes.flatMap(m => {
        if (m.type === 'volume') {
          requirePlan(Object.hasOwn(template.volumes, m.source), 'private-volume');
          volumes[m.source] = { labels: { 'imbc.lab.nonce': nonce, 'imbc.lab.phase': phase } };
          return [m];
        }
        const translated = bindPath(service, m, family, work);
        // On the same retained Keycloak DB, e8 upgrades persisted identity.
        // The R1 fixture realm includes the additional synthetic Draft actor.
        if (service === 'keycloak' && phase === 'e8') return [];
        bindInputs.push({ service, source: m.source.slice(2), path: translated.source, customizedRealm: service === 'keycloak' });
        return [translated];
      });
      if (item.volumes.length === 0) delete item.volumes;
    }
    const env = item.environment ?? {};
    if (service === 'postgres') {
      Object.assign(env, { POSTGRES_DB: 'imbc', POSTGRES_USER: 'imbc', TZ: 'UTC', PGTZ: 'UTC' });
      // Health inquiries must never race TEMPLATE cloning as a source session.
      item.healthcheck.test = ['CMD', 'pg_isready', '-h', '127.0.0.1', '-U', 'imbc', '-d', 'postgres'];
    }
    if (service === 'buckets') Object.assign(env, { BUCKET_FILES: 'imbc-files', BUCKET_EXPORTS: 'imbc-exports',
      AWS_EC2_METADATA_DISABLED: 'true' });
    if (service === 'keycloak') {
      if (phase === 'e8') item.command = ['start'];
      Object.assign(env, { PUBLIC_URL: origin, KC_HOSTNAME: origin + '/kc', KEYCLOAK_SSL_REQUIRED: 'none',
        KEYCLOAK_LOGIN_THEME: 'imbc', KEYCLOAK_EMAIL_THEME: 'imbc', KEYCLOAK_SMTP_HOST: 'mailpit',
        KEYCLOAK_SMTP_PORT: '1025', KEYCLOAK_SMTP_FROM: 'no-reply@imbc.local', KEYCLOAK_SMTP_REPLY_TO: '',
        KEYCLOAK_SMTP_AUTH: 'false', KEYCLOAK_SMTP_USER: '', KEYCLOAK_SMTP_PASSWORD: '',
        KEYCLOAK_SMTP_SSL: 'false', KEYCLOAK_SMTP_STARTTLS: 'false',
        JAVA_OPTS_KC_HEAP: '-Xms256m -Xmx960m -XX:MinHeapFreeRatio=10 -XX:MaxHeapFreeRatio=25' });
    }
    if (service === 'mailpit') {
      item.environment = { MP_MAX_MESSAGES: '5000', MP_SMTP_AUTH_ACCEPT_ANY: 'true', MP_SMTP_AUTH_ALLOW_INSECURE: 'true' };
    }
    if (service === 'api' || service === 'worker') {
      Object.assign(env, { PUBLIC_URL: origin, OIDC_ISSUER: origin + '/kc/realms/imbc', DEPLOYMENT_ENV: 'development',
        DATABASE_URL: 'postgres://imbc_app:${DB_APP_PASSWORD}@postgres:5432/' + database, PGBOSS_SCHEMA: 'pgboss',
        SMTP_URL: 'smtp://mailpit:1025', MAIL_FROM: 'IMBC Platform <no-reply@imbc.local>', COOKIE_SECURE: 'false',
        DEV_FIXED_OTP_ENABLED: 'false', DEV_FIXED_OTP_USER_ID: '', DEV_FIXED_OTP_ACCOUNTS: '[]',
        VALKEY_URL: 'redis://valkey:6379', S3_ENDPOINT: 'http://rustfs:9000', S3_BUCKET_FILES: 'imbc-files', S3_BUCKET_EXPORTS: 'imbc-exports' });
      if (service === 'worker') Object.assign(env, { ADATA_API_TOKEN: '', ADATA_AUTOMATIC_DISPATCH_ENABLED: 'false' });
    }
    if (pin.platform === 'linux/amd64') {
      const ep = {
        api: ['/sbin/tini', '--'], worker: ['/sbin/tini', '--'], keycloak: ['/bin/bash', '/opt/keycloak/bin/kc.sh'],
        web: ['/bin/sh', '/docker-entrypoint.sh'], 'technical-requirements-renderer': ['/usr/bin/node', '/app/renderer.mjs'],
      }[service];
      requirePlan(ep, 'emulated-entrypoint');
      item.entrypoint = [qemu, ...ep];
      (item.volumes ??= []).push({ type: 'bind', source: work + '/qemu', target: qemu, read_only: true, bind: { create_host_path: false } });
      if (service === 'web') {
        requirePlan(canonical(pin.defaultCommand) === canonical(['nginx', '-g', 'daemon off;']), 'web-command');
        item.command = pin.defaultCommand;
      }
      if (service === 'api' || service === 'worker') {
        requirePlan(item.healthcheck.test[0] === 'CMD', 'api-or-worker-health');
        item.healthcheck.test = ['CMD', qemu, '/bin/sh', '-ec', item.healthcheck.test.slice(1).join(' ')];
      }
      if (service === 'keycloak') {
        requirePlan(item.healthcheck.test[0] === 'CMD-SHELL' && item.healthcheck.test.length === 2, 'identity-health');
        item.healthcheck.test = ['CMD', qemu, '/bin/bash', '-ec', item.healthcheck.test[1]];
        item.healthcheck.timeout = '15s';
      }
      if (service === 'technical-requirements-renderer') {
        requirePlan(item.network_mode === 'none' && item.read_only === true &&
          canonical(item.tmpfs) === canonical(['/tmp:size=64m,mode=1777,noexec,nosuid,nodev']), 'renderer-isolation');
        // Scope matches the proven e8 emulated lab. Nested cgroup limits
        // are qualified separately on the target, not relaxed in deployment.
        for (const limit of ['mem_limit', 'pids_limit', 'cpus']) delete item[limit];
      }
    }
    services[service] = item;
  }

  return { compose: { name, services, volumes, networks: { default: { name: network, external: true } } },
    phase, network, database, source: exact[family].sha, composeSourceSha256: exact[family].compose,
    requires: phase === 'base' ? ['attested-internal-network', 'empty-owned-postgres-and-rustfs']
      : phase === 'r1' ? ['owned-base-healthy', 'r1-44-and-once-only-demo-seed', 'fresh-keycloak-db']
        : ['owned-base-healthy', 'source-writers-stopped-and-detached', 'clone-61-and-replay-proven', 'retained-keycloak-db'],
    expected, bindInputs, emulator: phase === 'e8' ? { source: work + '/qemu', sha256: qemuSha256 } : null,
    rendererNativeLimitsQualified: false, azureAuthorized: false };
}
