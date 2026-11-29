import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
const dir = fileURLToPath(new URL('.', import.meta.url));
test('an ordinary loopback URL does not start Chromium or open a test session without verified scope', () => {
  const root = mkdtempSync(join(tmpdir(), 'imbc-qa-boundary-'));
  try {
    writeFileSync(join(root, 'fixture.env'), 'KEYCLOAK_DEV_USER_PASSWORD=synthetic-local-only\n', { mode: 0o600 });
    const launched = join(root, 'chromium-started');
    writeFileSync(
      join(root, 'fake.mjs'),
      "import {writeFileSync} from 'node:fs'; export const chromium={launch(){writeFileSync(" +
        JSON.stringify(launched) +
        ",'1');throw Error('CHROME_REACHED')}};",
    );
    const baseEnv = {
      PATH: process.env.PATH,
      HOME: root,
      PORTAL_ENV_FILE: join(root, 'fixture.env'),
      PORTAL_BASE: 'http://127.0.0.1:18080',
      PORTAL_MAIL: 'http://127.0.0.1:18025/dev-mail',
      PORTAL_PLAYWRIGHT_MODULE: pathToFileURL(join(root, 'fake.mjs')).href,
    };
    for (const [entry, optIn] of [
      ['cabinets.mjs', null],
      ['request-round-trip.mjs', 'synthetic-request'],
      ['lps-director.mjs', 'lps-director-operator'],
    ]) {
      for (const extra of [{}, { PORTAL_QA_SCOPE: 'isolated-staging', PORTAL_QA_PROJECT: 'imbc-staging-e8f1692' }]) {
        const run = spawnSync(process.execPath, [join(dir, entry)], {
          encoding: 'utf8',
          timeout: 8000,
          env: { ...baseEnv, ...extra, ...(optIn ? { PORTAL_WRITE_CASE: optIn } : {}) },
        });
        assert.notEqual(run.status, 0, entry);
        assert.equal(existsSync(launched), false, entry);
        if (entry === 'cabinets.mjs') assert.match(run.stderr, /scope refused/i);
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test('staging SSH requires an explicit validated target and has no DNS/login default', async () => {
  const { stagingTarget } = await import('./qa-target.mjs');
  for (const value of [
    undefined,
    '',
    '-option',
    'tester@',
    'space @example.invalid',
    'tester@host.invalid:22',
    'bad\nrole@host.invalid',
    'tester@host.invalid/dir',
  ])
    assert.throws(() => stagingTarget(value), /scope refused/i);
  assert.equal(stagingTarget('qa-reader@synthetic.invalid'), 'qa-reader@synthetic.invalid');
});
test('the per-request boundary runs before auth GET and browser mutation; loss cancels the request', async () => {
  const { gateBrowserRoute } = await import('./qa-target.mjs');
  const origin = 'http://localhost:8786',
    events = [];
  const make = (path, method = 'GET') => ({
    request: () => ({ url: () => new URL(path, origin).href, method: () => method }),
    abort: async () => events.push('abort'),
    continue: async () => events.push('send'),
  });
  const guard = async () => {
    events.push('check');
  };
  await gateBrowserRoute(make('/api/auth/login'), origin, guard);
  await gateBrowserRoute(make('/api/v1/requests', 'POST'), origin, guard);
  await gateBrowserRoute(make('/api/v1/requests', 'POST'), origin, async () => {
    events.push('lost');
    throw Error();
  });
  await gateBrowserRoute(make('http://other.invalid/'), origin, guard);
  assert.deepEqual(events, ['check', 'send', 'check', 'send', 'lost', 'abort', 'abort']);
});
test('a live Docker proof changes when the same container restarts, gains a peer or changes its network', async () => {
  const { runtimeStamp } = await import('./qa-target.mjs');
  const row = {
    id: 'a'.repeat(64),
    started: '2026-01-01T01:23:45Z',
    running: true,
    restarting: false,
    networks: ['private'],
    ports: {},
    bindings: {},
  };
  const network = { id: 'b'.repeat(64), members: [row.id] };
  const stamp = runtimeStamp([row], [network]);
  assert.notEqual(stamp, runtimeStamp([{ ...row, started: '2026-01-01T02:23:45Z' }], [network]));
  assert.notEqual(stamp, runtimeStamp([{ ...row, networks: ['other'] }], [network]));
  assert.notEqual(stamp, runtimeStamp([row], [{ ...network, members: [row.id, 'c'.repeat(64)] }]));
  assert.throws(() => runtimeStamp([{ ...row, running: false }], [network]));
});
test('the no-forwarding QA broker and the loopback tunnel are pinned independently, to the same host', async () => {
  const { bindStageTransports } = await import('./manufacturer-request/stage-scope.mjs');
  const env = { PORTAL_STAGE_SSH_TARGET:'collector@qa.invalid',PORTAL_STAGE_SSH_SOCKET_FILE:'/private/collector',
    PORTAL_STAGE_TUNNEL_TARGET:'forwarder@qa.invalid',PORTAL_STAGE_TUNNEL_SOCKET_FILE:'/private/forwarder' };
  const map = new Map([[env.PORTAL_STAGE_SSH_SOCKET_FILE,{pid:'101',socket:'/s/a',stamp:'inodeA'}],
    [env.PORTAL_STAGE_TUNNEL_SOCKET_FILE,{pid:'102',socket:'/s/b',stamp:'inodeB'}]]);
  const probes=[];
  const probe=(ptr,host)=>{probes.push(host); const m=map.get(ptr);assert.ok(m,'socket missing');return {...m,host,opts:['-S',m.socket]};};
  const ports=(pid)=>assert.equal(pid,'102');
  const transport=bindStageTransports(env,probe,ports);
  assert.equal(transport.broker.host,env.PORTAL_STAGE_SSH_TARGET);
  assert.deepEqual(transport.broker.opts,['-S','/s/a']);
  transport.ensure();
  assert.deepEqual(probes,[env.PORTAL_STAGE_SSH_TARGET,env.PORTAL_STAGE_TUNNEL_TARGET,env.PORTAL_STAGE_SSH_TARGET,env.PORTAL_STAGE_TUNNEL_TARGET]);
  for(const bad of [{PORTAL_STAGE_TUNNEL_TARGET:'forwarder@different.invalid'},{PORTAL_STAGE_TUNNEL_TARGET:env.PORTAL_STAGE_SSH_TARGET},
    {PORTAL_STAGE_TUNNEL_SOCKET_FILE:env.PORTAL_STAGE_SSH_SOCKET_FILE},{PORTAL_STAGE_TUNNEL_TARGET:undefined}]){
    assert.throws(()=>bindStageTransports({...env,...bad},probe,ports));
  }
  for(const ptr of Object.keys(env).filter(k=>k.endsWith('_FILE')).map(k=>env[k])){
    const old=map.get(ptr);map.delete(ptr);assert.throws(()=>transport.ensure());map.set(ptr,old);
    map.set(ptr,{...old,stamp:old.stamp+'changed'});assert.throws(()=>transport.ensure());map.set(ptr,old);
  }
  const single={PORTAL_STAGE_SSH_TARGET:env.PORTAL_STAGE_SSH_TARGET,PORTAL_STAGE_SSH_SOCKET_FILE:env.PORTAL_STAGE_SSH_SOCKET_FILE};
  const singleProof=bindStageTransports(single,probe,pid=>assert.equal(pid,'101'));singleProof.ensure();
});
