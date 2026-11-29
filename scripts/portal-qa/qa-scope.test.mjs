import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createServer, request } from 'node:http';
import { once } from 'node:events';
import { createStageRequestSupervisor, createStageBrowserTransport } from './qa-target.mjs';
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

test('NFR-11: pin/network/done exclude other protocol messages and use a fresh nonce', async () => {
  const events = [];
  let inflight;
  const entered = Promise.withResolvers(),
    finish = Promise.withResolvers();
  const lease = createStageRequestSupervisor({
    instance: 'a'.repeat(64),
    signal: new AbortController().signal,
    ensureCurrent: async () => {
      events.push('verify');
    },
    exchange: async (x) => {
      events.push(x.op);
      if (x.op === 'pin') {
        assert.equal(x.instance, 'a'.repeat(64));
        assert.match(x.nonce, /^[a-f0-9]{32}$/);
        assert.equal(inflight, undefined);
        inflight = x.nonce;
        return { pinned: x.nonce };
      }
      if (x.op === 'done') {
        assert.equal(inflight, x.nonce);
        inflight = undefined;
        return { released: true };
      }
      return { ok: true };
    },
    fail: () => {},
  });
  const first = lease.request(async ({ signal, timeout }) => {
    assert(!signal.aborted && timeout <= 4000);
    entered.resolve();
    await finish.promise;
    return 13;
  });
  await entered.promise;
  const queued = lease.ask({ op: 'other' });
  assert.deepEqual(events, ['verify', 'pin']);
  finish.resolve();
  assert.equal(await first, 13);
  await queued;
  assert.deepEqual(events, ['verify', 'pin', 'done', 'other']);
});
test('NFR-11: stale pin, mismatched receipt and lost authority never dispatch a sensitive request', async () => {
  for (const cause of ['late', 'mismatch', 'lost']) {
    let clock = 10,
      sent = 0,
      failed = 0;
    const ctl = new AbortController(),
      events = [];
    const lease = createStageRequestSupervisor({
      instance: 'b'.repeat(64),
      signal: ctl.signal,
      now: () => clock,
      ensureCurrent: async () => {},
      exchange: async (x) => {
        events.push(x.op);
        if (x.op === 'pin') {
          if (cause === 'late') clock += 6001;
          if (cause === 'lost') ctl.abort();
          return { pinned: cause === 'mismatch' ? 'wrong' : x.nonce };
        }
        return { released: true };
      },
      fail: () => {
        failed++;
      },
    });
    await assert.rejects(
      lease.request(async () => {
        sent++;
      }),
    );
    assert.equal(sent, 0);
    assert(failed > 0);
  }
});
test('NFR-11: a fixed-origin transport refuses foreign destination, forged Host, missing authorization, CONNECT and external redirects', async () => {
  const hits = [],
    events = [],
    up = createServer((req, res) => {
      hits.push(req.url);
      assert.equal(req.headers['proxy-authorization'], undefined);
      if (req.url === '/redirect') res.setHeader('location', 'http://external.invalid/forbidden');
      res.statusCode = req.url === '/redirect' ? 302 : 200;
      res.end('fixture');
    });
  up.listen(0, '127.0.0.1');
  await once(up, 'listening');
  const origin = 'http://127.0.0.1:' + up.address().port;
  const transport = await createStageBrowserTransport(origin, {
    withRequest: (work) => work(async (f) => {
      events.push('pin');
      try {
        return await f({ signal: AbortSignal.timeout(4000), timeout: 4000 });
      } finally {
        events.push('done');
      }
    }),
  });
  try {
    const at = new URL(transport.proxy.server);
    const send = (url, method = 'GET', host = new URL(origin).host, auth = true) =>
      new Promise((resolve, reject) => {
        const hdr = { host };
        if (auth)
          hdr['proxy-authorization'] =
            'Basic ' + Buffer.from(transport.proxy.username + ':' + transport.proxy.password).toString('base64');
        const q = request({ host: at.hostname, port: at.port, method, path: url, headers: hdr, agent: false });
        q.on('response', (r) => {
          r.resume();
          r.once('end', () => resolve(r.statusCode));
        });
        q.on('connect', (r, socket) => {
          socket.destroy();
          resolve(r.statusCode);
        });
        q.on('error', reject);
        q.end();
      });
    assert.equal(await send(origin + '/public', 'GET', new URL(origin).host, false), 407);
    assert.equal(await send('http://external.invalid/'), 403);
    assert.equal(await send(origin + '/public', 'GET', 'external.invalid'), 403);
    assert.equal(await send('external.invalid:443', 'CONNECT'), 403);
    assert.equal(await send(origin + '/redirect'), 502);
    assert.equal(await send(origin + '/public'), 200);
    assert.deepEqual(hits, ['/redirect', '/public']);
    assert.deepEqual(events, ['pin', 'done', 'pin', 'done']);
  } finally {
    await transport.close();
    up.closeAllConnections();
    await new Promise((r) => up.close(r));
  }
});

test('NFR-11: authority loss cancels the in-flight operation and forbids subsequent requests', async () => {
  const ctl = new AbortController(),
    entered = Promise.withResolvers();
  let refused = 0,
    nextSent = false;
  const lease = createStageRequestSupervisor({
    instance: 'f'.repeat(64),
    signal: ctl.signal,
    ensureCurrent: async () => {},
    exchange: async (x) => ({ pinned: x.nonce }),
    fail: () => {
      refused++;
    },
  });
  const response = lease.request(async ({ signal }) => {
    entered.resolve();
    await new Promise((_, reject) =>
      signal.addEventListener('abort', () => reject(Error('cancelled')), { once: true }),
    );
  });
  await entered.promise;
  ctl.abort();
  await assert.rejects(response);
  await assert.rejects(
    lease.request(() => {
      nextSent = true;
    }),
  );
  assert.equal(nextSent, false);
  assert.equal(refused, 1);
});

test('NFR-11: even a suspended monotonic clock cannot reuse a pin received after six seconds of wall time', async () => {
  let wall = 1,
    dispatched = false;
  const guard = createStageRequestSupervisor({
    instance: 'f'.repeat(64),
    signal: new AbortController().signal,
    now: () => 1,
    wall: () => wall,
    ensureCurrent: async () => {},
    exchange: async (x) => {
      wall = 6005;
      return { pinned: x.nonce };
    },
    fail: () => {},
  });
  await assert.rejects(
    guard.request(async () => {
      dispatched = true;
    }),
  );
  assert.equal(dispatched, false);
});

test('NFR-11: the anonymous observer document denial is proved by exactly one pinned HEAD without session credentials', async () => {
  const {stageAnonymousDocumentHead}=await import('./qa-target.mjs');
  const path='/api/v1/files/12345678-1234-4234-abcd-123456789012/content?version=1',seen=[];
  let pinned=false,pins=0;
  const fixture=createServer((req,res)=>{seen.push({path:req.url,method:req.method,pinned,credentials:Boolean(req.headers.cookie||req.headers.authorization||req.headers['proxy-authorization'])});res.writeHead(401);res.end();});
  fixture.listen(0,'127.0.0.1');await once(fixture,'listening');
  try{
    const origin='http://127.0.0.1:'+fixture.address().port;
    const scope={request:async fn=>{pins++;pinned=true;try{return await fn({signal:AbortSignal.timeout(4000)});}finally{pinned=false;}}};
    assert.equal(await stageAnonymousDocumentHead(scope,origin,path),401);
    assert.deepEqual(seen,[{path,method:'HEAD',pinned:true,credentials:false}]);assert.equal(pins,1);
    await assert.rejects(stageAnonymousDocumentHead({request:async()=>{throw Error('lost');}},origin,path));assert.equal(seen.length,1);
  }finally{fixture.closeAllConnections();await new Promise(r=>fixture.close(r));}
});

test('NFR-11: a delayed submitted POST has an unknown outcome; no done, retry or later HTTP request',async()=>{
  const effects=[],protocol=[];let reach;
  const received=Promise.withResolvers(),fixture=createServer(async(req,res)=>{
    for await(const _ of req){}
    effects.push(req.method);if(req.method==='POST'){received.resolve();reach=res;}else res.end('unexpected');});
  fixture.listen(0,'127.0.0.1');await once(fixture,'listening');const origin='http://127.0.0.1:'+fixture.address().port;
  const authority=createStageRequestSupervisor({instance:'d'.repeat(64),signal:new AbortController().signal,ensureCurrent:async()=>{},exchange:async x=>{protocol.push(x.op);return x.op==='pin'?{pinned:x.nonce}:{released:true};},fail:()=>{}});
  const t=await createStageBrowserTransport(origin,authority),at=new URL(t.proxy.server);
  const send=method=>{const q=request({hostname:at.hostname,port:at.port,path:origin+'/api/effect',method,agent:false,headers:{host:new URL(origin).host,'proxy-authorization':'Basic '+Buffer.from(t.proxy.username+':'+t.proxy.password).toString('base64')}});const result=new Promise((resolve,reject)=>{q.once('error',reject);q.once('response',r=>{r.resume();r.once('end',()=>resolve(r.statusCode));});});q.end(method==='POST'?'synthetic':undefined);return {q,result};};
  try{
    const first=send('POST');const closed=first.result.catch(()=>{});await received.promise;
    first.q.destroy();await closed;
    await assert.rejects(authority.request(async()=>{throw Error('next callback ran');}),/outcome unknown/i);
    assert.equal(await send('GET').result,502);
    assert.deepEqual(effects,['POST']);assert.deepEqual(protocol,['pin']);
  }finally{reach?.destroy();await t.close();fixture.closeAllConnections();await new Promise(r=>fixture.close(r));}
});

test('NFR-11: queued hops recheck their physical binding at the head of the queue',async()=>{
  const started=Promise.withResolvers(),release=Promise.withResolvers(),probes=[],messages=[];
  let binding='verified',nextSent=false;
  const supervisor=createStageRequestSupervisor({instance:'a'.repeat(64),signal:new AbortController().signal,
    ensureCurrent:async()=>{probes.push(binding);assert.equal(binding,'verified');},exchange:async x=>{messages.push(x.op);return x.op==='pin'?{pinned:x.nonce}:{released:true};},fail:()=>{}});
  const first=supervisor.request(async()=>{started.resolve();await release.promise;});
  const second=supervisor.request(async()=>{nextSent=true;});
  await started.promise;binding='replaced';release.resolve();await first;
  await assert.rejects(second);assert.equal(nextSent,false);assert.deepEqual(probes,['verified','replaced']);assert.deepEqual(messages,['pin','done']);
});

test('NFR-11: the proxy passes a maximum 25 MiB synthetic file with multipart framing and bounds further bytes',async()=>{
  const sizes=[],server=createServer(async(req,res)=>{let size=0;for await(const chunk of req)size+=chunk.length;sizes.push(size);res.end();});
  server.listen(0,'127.0.0.1');await once(server,'listening');const origin='http://127.0.0.1:'+server.address().port;
  const t=await createStageBrowserTransport(origin,{withRequest:work=>work(fn=>fn({signal:AbortSignal.timeout(4000)}))}),at=new URL(t.proxy.server);
  const pre=Buffer.from('--fixture\r\nContent-Disposition: form-data; name="file"; filename="synthetic.bin"\r\n\r\n'),post=Buffer.from('\r\n--fixture--\r\n');
  const data=Buffer.alloc(25*1024*1024);const ok=pre.length+data.length+post.length;
  const send=(size,payload)=>new Promise((resolve,reject)=>{
    const q=request({hostname:at.hostname,port:at.port,path:origin+'/api/upload',method:'POST',agent:false,headers:{host:new URL(origin).host,'content-type':'multipart/form-data; boundary=fixture','content-length':size,'proxy-authorization':'Basic '+Buffer.from(t.proxy.username+':'+t.proxy.password).toString('base64')}});
    q.on('error',reject);q.on('response',r=>{r.resume();r.on('end',()=>resolve(r.statusCode));});
    if(payload){q.write(pre);q.write(data);q.end(post);}else q.end();
  });
  try{assert.equal(await send(ok,true),200);assert.equal(await send(26*1024*1024+1,false),413);assert.deepEqual(sizes,[ok]);}
  finally{await t.close();server.closeAllConnections();await new Promise(r=>server.close(r));}
});

test('NFR-11: a request cancelled while awaiting pin was never dispatched and can release safely',async()=>{
  const cancelled=new AbortController(),messages=[];let sent=0;
  const scope=createStageRequestSupervisor({instance:'c'.repeat(64),signal:new AbortController().signal,ensureCurrent:async()=>{},exchange:async m=>{messages.push(m.op);if(messages.length===1)cancelled.abort();return m.op==='pin'?{pinned:m.nonce}:{released:true};},fail:()=>{}});
  await assert.rejects(scope.request(async()=>{sent++;},cancelled.signal),e=>e.name==='AbortError');
  await scope.request(async()=>{sent++;});assert.equal(sent,1);assert.deepEqual(messages,['pin','done','pin','done']);
});

test('NFR-11: a passive search that actually times out upstream still stops the authority',async()=>{
  const operations=[],seen=[];
  const originServer=createServer((req,_res)=>{seen.push(req.url);});
  originServer.listen(0,'127.0.0.1');await once(originServer,'listening');
  const origin='http://127.0.0.1:'+originServer.address().port;
  let clock=0;
  const scope=createStageRequestSupervisor({instance:'d'.repeat(64),signal:new AbortController().signal,now:()=>clock,ensureCurrent:async()=>{},exchange:async x=>{
    operations.push(x.op);if(x.op==='pin'){clock+=5460;return{pinned:x.nonce};}return{released:true};},fail:()=>{}});
  const t=await createStageBrowserTransport(origin,scope),at=new URL(t.proxy.server);
  const search=()=>new Promise((resolve,reject)=>{
    const q=request({host:at.hostname,port:at.port,path:origin+'/api/v1/catalog/search?q=slow',method:'GET',agent:false,
      headers:{host:new URL(origin).host,'proxy-authorization':'Basic '+Buffer.from(t.proxy.username+':'+t.proxy.password).toString('base64')}});
    q.on('error',reject);q.on('response',r=>{r.resume();r.on('end',()=>resolve(r.statusCode));});q.end();});
  try{assert.equal(await search(),502);assert.equal(await search(),502);assert.equal(seen.length,1);assert.deepEqual(operations,['pin']);}
  finally{await t.close();originServer.closeAllConnections();await new Promise(r=>originServer.close(r));}
});

test('NFR-11: passive classification is limited to read-only searches, known favicons and static artifact paths',async()=>{
  const {passiveStageRead}=await import('./qa-target.mjs');
  const url=p=>new URL(p,'http://127.0.0.1');
  for(const path of ['/api/v1/catalog/search?q=a','/_next/static/chunks/root-a.js','/assets/index-DX8jrmE2.js','/assets/CxUXH555.css','/assets/Inter-roman-DBqbk4Kw.woff2','/favicon.png','/favicon.ico']){
    assert(passiveStageRead('GET',url(path)),path);assert(!passiveStageRead('POST',url(path)));
  }
  for(const path of ['/api/auth/login','/kc/realms/imbc/login-actions/required-action','/api/v1/catalog/exports','/api/v1/files/id/content','/assets/unsafe.html','/assets/alias/js','/assets/%2fsecret-secret.js','/assets/a.js'])assert(!passiveStageRead('GET',url(path)),path);
});

test('NFR-11: parallel callers serialize staging logins under slow per-hop checks without altering local QA behavior',async()=>{
  const {qaLoginPolicy}=await import('./qa-target.mjs');
  for(const staging of [true,false]){
    const policy=qaLoginPolicy(staging),events=[];let inflight=0,peak=0;
    await Promise.all(['manufacturer','expert','director','operator'].map(role=>policy.run(async()=>{
      peak=Math.max(peak,++inflight);events.push('start '+role);
      for(let hop=0;hop<3;hop++)await new Promise(r=>setTimeout(r,10));
      events.push('finish '+role);inflight--;
    })));
    assert.equal(peak,staging?1:4);
    if(staging){assert.equal(events[1],'finish manufacturer');assert(policy.navigationTimeout>=60000&&policy.navigationTimeout<=90000);assert(policy.actionTimeout>=60000);}
    else {assert.equal(policy.actionTimeout,12000);assert.equal(policy.responseTimeout,25000);}
  }
});
