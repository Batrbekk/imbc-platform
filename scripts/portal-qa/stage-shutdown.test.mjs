import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import test from 'node:test';
import { createStageBrowserTransport, createStageRequestSupervisor } from './qa-target.mjs';

function broker({ verify = async () => {}, opClose = () => ({ closed: true }), beforeClose = () => {} } = {}) {
  const events = [],
    ctl = new AbortController(),
    unknown = [];
  const authority = createStageRequestSupervisor({
    instance: '9'.repeat(64),
    signal: ctl.signal,
    ensureCurrent: verify,
    exchange: async (x) => {
      events.push(x.op);
      return x.op === 'pin' ? { pinned: x.nonce } : x.op === 'done' ? { released: true } : opClose();
    },
    fail: () => ctl.abort(),
    onUnknown: (e) => {
      unknown.push(e.code);
      ctl.abort(e);
    },
    beforeClose,
  });
  return { authority, events, unknown };
}
async function localOrigin() {
  const received = Promise.withResolvers(),
    release = Promise.withResolvers();
  let hits = 0;
  const server = createServer(async (req, res) => {
    for await (const _ of req) {
    }
    hits++;
    received.resolve();
    await release.promise;
    res.end('accepted');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    origin: 'http://127.0.0.1:' + server.address().port,
    received,
    release,
    hits: () => hits,
    stop: () => new Promise((r) => server.close(r)),
  };
}
function send(proxy, origin) {
  const at = new URL(proxy.server),
    u = new URL(origin);
  const req = request({
    hostname: at.hostname,
    port: at.port,
    method: 'POST',
    path: origin + '/api/effect',
    agent: false,
    headers: {
      host: u.host,
      'proxy-authorization': 'Basic ' + Buffer.from(proxy.username + ':' + proxy.password).toString('base64'),
    },
  });
  const response = new Promise((resolve, reject) => {
    req.on('error', reject);
    req.on('response', (r) => {
      r.resume();
      r.on('end', () => resolve(r.statusCode));
    });
  });
  req.end('synthetic');
  return response;
}
test('normal proxy shutdown drains the last accepted HTTP write before closing its socket', async () => {
  const up = await localOrigin(),
    { authority, events, unknown } = broker();
  const transport = await createStageBrowserTransport(up.origin, authority);
  try {
    const result = send(transport.proxy, up.origin);
    const status = result.then(
      (r) => r,
      () => null,
    );
    await up.received.promise;
    const close = transport.close();
    const late = send(transport.proxy, up.origin).then(
      (x) => x,
      () => null,
    );
    await new Promise((r) => setImmediate(r));
    up.release.resolve();
    assert.equal(await status, 200);
    await close;
    assert.notEqual(await late, 200);
    assert.deepEqual(events, ['pin', 'done']);
    assert.deepEqual(unknown, []);
    assert.equal(up.hits(), 1);
  } finally {
    up.release.resolve();
    await transport.close();
    await up.stop();
  }
});
test('admitted verify and preparation drain under their own pins; a late request or verify is refused; close is confirmed once', async () => {
  const accepted = Promise.withResolvers(),
    ready = Promise.withResolvers(),
    preparing = Promise.withResolvers();
  let finalExchange = false,
    verified = 0;
  const { authority, events } = broker({
    verify: async () => {
      assert(!finalExchange);
      if (++verified === 1) {
        accepted.resolve();
        await ready.promise;
      }
      assert(!finalExchange);
    },
    beforeClose: () => {
      finalExchange = true;
    },
  });
  const first = authority.request(async () => 1);
  await accepted.promise;
  const second = authority.withRequest(async (run) => {
    await preparing.promise;
    return run(async () => 2);
  });
  const close = authority.close();
  const again = authority.close();
  await assert.rejects(authority.request(async () => 3));
  await assert.rejects(authority.ensure());
  await assert.rejects(authority.ask({ op: 'extra' }));
  assert.equal(finalExchange, false);
  preparing.resolve();
  ready.resolve();
  assert.deepEqual(await Promise.all([first, second]), [1, 2]);
  await Promise.all([close, again]);
  assert.deepEqual(events, ['pin', 'done', 'pin', 'done', 'close']);
  assert.equal(finalExchange, true);
});
test('unknown dispatched effect or missing final ack prevents successful close, never retries or acknowledges an unknown effect', async () => {
  const sent = Promise.withResolvers(),
    loss = Promise.withResolvers();
  const { authority, events, unknown } = broker();
  const result = authority.request(async () => {
    sent.resolve();
    await loss.promise;
    throw Error('fixture disconnected');
  });
  await sent.promise;
  const closing = authority.close();
  loss.resolve();
  await assert.rejects(result, /outcome unknown/);
  await assert.rejects(closing, /outcome unknown/);
  assert.deepEqual(events, ['pin']);
  assert.equal(unknown.length, 1);
  const bad = broker({ opClose: () => ({ closed: false }) });
  await assert.rejects(bad.authority.close());
  await assert.rejects(bad.authority.close());
  assert.deepEqual(bad.events, ['close']);
});
test('keep the original failed receipt: role passed but unknown/unconfirmed finalization cannot pass, cannot overwrite', async () => {
  const { finalizeCabinets } = await import('./cabinet-finalization.mjs');
  const { mkdtempSync, readFileSync, statSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os'),
    { join } = await import('node:path');
  const d = mkdtempSync(join(tmpdir(), 'portal-receipt-test-')),
    file = join(d, 'original.json');
  try {
    const r = { roles: [{ role: 'manufacturer', passed: true }] };
    assert.equal(
      await finalizeCabinets(
        r,
        async () => {
          throw Object.assign(Error('ignored fixture body'), { code: 'qa_request_outcome_unknown' });
        },
        file,
      ),
      false,
    );
    const original = readFileSync(file, 'utf8'),
      proof = JSON.parse(original);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(proof.roles[0].passed, true);
    assert.equal(proof.finalized, false);
    assert.equal(proof.passed, false);
    assert.equal(proof.scopeCloseFailed, true);
    assert.equal(proof.finalizationFailure, 'request-outcome-unknown');
    assert(!original.includes('ignored fixture body'));
    await assert.rejects(
      finalizeCabinets({ roles: [{ passed: true }] }, async () => {}, file),
      { code: 'EEXIST' },
    );
    assert.equal(readFileSync(file, 'utf8'), original);
    assert.equal(await finalizeCabinets({ roles: [{ passed: false }] }, async () => {}), false);
  } finally {
    rmSync(d, { recursive: true });
  }
});
test('a multipart-style body admitted before seal gets its one pin after upload completion; later traffic is refused', async () => {
  const admitted = Promise.withResolvers();
  const { authority, events } = broker();
  const up = await localOrigin();
  const transport = await createStageBrowserTransport(up.origin, {
    withRequest: (work) =>
      authority.withRequest((run) => {
        admitted.resolve();
        return work(run);
      }),
  });
  const at = new URL(transport.proxy.server),
    headers = {
      host: new URL(up.origin).host,
      'content-length': '4',
      'proxy-authorization':
        'Basic ' + Buffer.from(transport.proxy.username + ':' + transport.proxy.password).toString('base64'),
    };
  const req = request({
    hostname: at.hostname,
    port: at.port,
    path: up.origin + '/upload',
    method: 'POST',
    headers,
    agent: false,
  });
  const status = new Promise((res, rej) => {
    req.on('error', rej);
    req.on('response', (r) => {
      r.resume();
      r.once('end', () => res(r.statusCode));
    });
  });
  try {
    req.write('ab');
    await admitted.promise;
    const draining = transport.close(),
      closing = authority.close();
    assert.deepEqual(events, []);
    req.end('cd');
    await up.received.promise;
    assert.deepEqual(events, ['pin']);
    up.release.resolve();
    assert.equal(await status, 200);
    await Promise.all([draining, closing]);
    assert.deepEqual(events, ['pin', 'done', 'close']);
    assert.equal(up.hits(), 1);
  } finally {
    up.release.resolve();
    await transport.close();
    await up.stop();
  }
});
test('actual loss of the verified transport during drain prevents dispatch and prevents final acknowledgement', async () => {
  const seen = Promise.withResolvers(),
    release = Promise.withResolvers();
  const { authority, events } = broker({
    verify: async () => {
      seen.resolve();
      await release.promise;
      throw Error('lost transport');
    },
  });
  const waiting = authority.request(() => assert.fail('must never dispatch'));
  await seen.promise;
  const closing = authority.close();
  release.resolve();
  await assert.rejects(waiting);
  await assert.rejects(closing);
  assert.deepEqual(events, []);
});
