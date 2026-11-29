import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, writeFileSync, mkdirSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KeycloakAdminService } from '../../src/modules/auth/keycloak-admin.service.js';
import type { Env } from '../../src/config/env.js';
import { nativeContext, assertNativeMailpit } from './native-cohort.js';

const docker = (args: string[]) => {
  try {
    return execFileSync('docker', args, { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch {
    throw new Error('Owned Keycloak Docker operation failed (details withheld)');
  }
};
const imageTag = 'imbc/keycloak:migration-test-26.8.2';
const realmPath = '/migration-local';
const adminClientId = 'imbc-admin-api';
const bffClientId = 'imbc-bff';

export async function startMigrationIdp() {
  const native = nativeContext();
  assertNativeMailpit(process.env.SURVEY_NOTICE_TEST_SMTP_URL, 'smtp');
  const mailpit = native.mailpit!;
  const network = mailpit.migrationNetwork;
  if (!network || !/^[a-f0-9]{64}$/.test(network)) throw new Error('Owned migration SMTP network required');
  const [networkInfo] = JSON.parse(docker(['network', 'inspect', network]));
  const mailpitName = networkInfo.Containers?.[mailpit.containerId]?.Name;
  if (networkInfo.Id !== network || networkInfo.Labels?.['imbc.native.owner'] !== native.label
    || networkInfo.Driver !== 'bridge' || networkInfo.Options?.['com.docker.network.bridge.enable_ip_masquerade'] !== 'false'
    || Object.keys(networkInfo.Containers ?? {}).length !== 1
    || mailpitName !== native.label + '-mail') throw new Error('Owned migration SMTP network mismatch');
  // The browser and email paths under test require the IMBC theme, built by the same Dockerfile as staging.
  const image = docker(['image', 'inspect', imageTag, '--format', '{{.Id}}']);
  const dir = mkdtempSync(join(tmpdir(), 'imbc-migration-idp-'));
  const nonce = randomBytes(32).toString('hex');
  const label = 'imbc-migration-idp-' + nonce.slice(0, 16);
  mkdirSync(join(dir, 'private'), { mode: 0o700 });
  const adminPassword = randomBytes(32).toString('hex');
  const clientSecret = randomBytes(32).toString('hex');
  const bffSecret = randomBytes(32).toString('hex');
  writeFileSync(join(dir, 'private', 'keycloak.env'),
    `KC_BOOTSTRAP_ADMIN_USERNAME=local_owner\nKC_BOOTSTRAP_ADMIN_PASSWORD=${adminPassword}\n`, { mode: 0o600 });
  let id: string | undefined;
  let token: string | undefined;
  const receipts: { version: number; nonce: string; containerId?: string; imageId: string; parentCohort: string; externalUsers: 0; externalMail: 0; cleanup?: unknown } =
    { version: 1, nonce, imageId: image, parentCohort: native.containerId, externalUsers: 0, externalMail: 0 };
  const saveReceipt = () => writeFileSync(join(native.artifactsRoot, 'local-keycloak-resources.json'), JSON.stringify(receipts, null, 2), { mode: 0o600 });
  const close = async () => {
    try {
      if (id) {
        const [inspect] = JSON.parse(docker(['inspect', id]));
        if (inspect.Id !== id || inspect.Config.Labels['imbc.native.owner'] !== native.label || inspect.Image !== image)
          throw new Error('IdP cleanup ownership mismatch');
        // Diagnostic messages must never contain credentials, browser cookies or action URLs.
        const output = docker(['logs', id]).replaceAll(adminPassword, '[secret]').replaceAll(clientSecret, '[secret]')
          .replaceAll(bffSecret, '[secret]').replaceAll(token ?? '\u0000', '[secret]')
          .replace(/https?:\/\/[^\s"'<>]*action-token[^\s"'<>]*/g, '[private action link]')
          .replace(/\b(?:Bearer|access_token=)\s*[^\s,;]+/gi, '[private token]')
          .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[private token]');
        writeFileSync(join(native.artifactsRoot, 'local-keycloak.log'), output, { mode: 0o600 });
        docker(['rm', '-f', id]);
        if (docker(['ps', '-aq', '--no-trunc']).split(/\s+/).includes(id))
          throw new Error('IdP cleanup absence unproven');
        receipts.cleanup = { absent: true };
      }
      saveReceipt();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  try {
    id = docker(['create', '--name', label, '--label', 'imbc.native.owner=' + native.label,
      '--env-file', join(dir, 'private', 'keycloak.env'), '--network', network, '-p', '127.0.0.1::8080',
      image, 'start-dev', '--http-enabled=true', '--hostname-strict=false']);
    appendFileSync(join(native.artifactsRoot, 'owned-process-containers.jsonl'), JSON.stringify({ id }) + '\n', { mode: 0o600 });
    receipts.containerId = id;
    saveReceipt();
    docker(['start', id]);
    const [inspect] = JSON.parse(docker(['inspect', id]));
    const bindings = inspect.NetworkSettings.Ports['8080/tcp'];
    const attachments = Object.values(inspect.NetworkSettings.Networks) as { NetworkID: string }[];
    if (bindings?.length !== 1 || bindings[0].HostIp !== '127.0.0.1' || inspect.Image !== image
      || attachments.length !== 1 || attachments[0]?.NetworkID !== network) throw new Error('Owned IdP network mismatch');
    const base = 'http://127.0.0.1:' + bindings[0].HostPort;
    const deadline = Date.now() + 90000;
    while (Date.now() < deadline) {
      try {
        const r = await fetch(base + '/realms/master/protocol/openid-connect/token', {
          method: 'POST',
          body: new URLSearchParams({ grant_type: 'password', client_id: 'admin-cli', username: 'local_owner', password: adminPassword }),
          signal: AbortSignal.timeout(3000),
        });
        if (r.ok) {
          token = (await r.json() as { access_token: string }).access_token;
          break;
        }
      } catch { /* startup is still in progress */ }
      await new Promise(r => setTimeout(r, 500));
    }
    if (!token) throw new Error('Owned IdP startup timed out');
    const admin = async (path: string, init: RequestInit = {}) => fetch(base + '/admin/realms' + path, {
      ...init, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', ...init.headers },
      signal: AbortSignal.timeout(10000),
    });
    const request = async (path: string, operation: string, method: string, payload?: unknown) => {
      const r = await admin(path, { method, body: payload === undefined ? undefined : JSON.stringify(payload) });
      if (!r.ok) throw new Error('Owned Keycloak ' + operation + ' failed: ' + r.status);
      return r;
    };
    const get = async <T>(path: string, operation: string) => (await (await request(path, operation, 'GET')).json()) as T;
    // Import the same service client, account roles and user profile as a fresh deployment.
    // Replace credentials and locate SMTP inside the disposable bridge before creating the realm.
    const realmSource = JSON.parse(readFileSync(new URL('../../../../infrastructure/keycloak/imbc-realm.json', import.meta.url), 'utf8')) as {
      clients: { clientId: string }[];
      users: { serviceAccountClientId?: string }[];
      components: unknown;
    };
    const adminTemplate = realmSource.clients.filter(client => client.clientId === adminClientId);
    const adminAccount = realmSource.users.filter(user => user.serviceAccountClientId === adminClientId);
    if (adminTemplate.length !== 1 || adminAccount.length !== 1) throw new Error('Owned Keycloak service account template missing');
    await request('', 'realm import', 'POST', {
      realm: realmPath.slice(1), enabled: true, displayName: 'IMBC Platform', loginTheme: 'imbc', emailTheme: 'imbc',
      internationalizationEnabled: true, supportedLocales: ['kk', 'ru', 'en'], defaultLocale: 'kk',
      smtpServer: { host: 'migration-mailpit', port: '1025', from: 'sender@migration.local',
        fromDisplayName: 'IMBC Platform', ssl: 'false', starttls: 'false', auth: 'false' },
      registrationAllowed: false, verifyEmail: true, actionTokenGeneratedByAdminLifespan: 259200,
      clients: [{ ...adminTemplate[0], secret: clientSecret }, {
        clientId: bffClientId, enabled: true, protocol: 'openid-connect', publicClient: false, secret: bffSecret,
        serviceAccountsEnabled: false, standardFlowEnabled: true, directAccessGrantsEnabled: false,
        redirectUris: ['http://imbc.local/api/auth/login'], attributes: { 'pkce.code.challenge.method': 'S256' },
      }],
      users: adminAccount, components: realmSource.components,
    });
    const clientPath = async (clientId: string) => {
      const matches = await get<{ id: string; clientId: string }[]>(realmPath + '/clients?clientId=' + clientId, 'client lookup');
      if (matches.length !== 1 || matches[0]?.clientId !== clientId || !matches[0].id)
        throw new Error('Owned Keycloak client missing');
      return realmPath + '/clients/' + matches[0].id;
    };
    const serviceClient = await clientPath(adminClientId);
    const browserClient = await clientPath(bffClientId);
    const scopes = (path: string, kind: 'default' | 'optional') =>
      get<{ name: string }[]>(path + '/' + kind + '-client-scopes', 'client scope lookup');
    const serviceScopes = await scopes(serviceClient, 'default');
    const browserScopes = [...await scopes(browserClient, 'default'), ...await scopes(browserClient, 'optional')];
    if (!serviceScopes.some(scope => scope.name === 'kc-admin-api') || browserScopes.some(scope => scope.name === 'kc-admin-api'))
      throw new Error('Owned Keycloak admin API scope was not isolated to the service client');
    const env = { PUBLIC_URL: 'http://imbc.local', OIDC_ISSUER: base + '/realms' + realmPath, OIDC_INTERNAL_URL: base,
      KEYCLOAK_REALM: realmPath.slice(1), KEYCLOAK_ADMIN_CLIENT_ID: adminClientId, KEYCLOAK_ADMIN_CLIENT_SECRET: clientSecret,
      OIDC_CLIENT_ID: bffClientId } as Env;
    return { keycloak: new KeycloakAdminService(env), env, base, admin, close };
  } catch (error) {
    await close();
    throw error;
  }
}
