import http from 'node:http';
import { once } from 'node:events';
import { Duplex, PassThrough } from 'node:stream';

const id = /^[a-f0-9]{64}$/;
const execArgs = ['/bin/busybox', 'nc', '127.0.0.1', '5432'];
const version = '/v1.47';
function need(condition, stage) { if (!condition) throw new Error('owned Docker exec refused: ' + stage); }

// openDial supplies one owned `docker system dial-stdio` child for the inner
// Unix socket. Requests here never use TCP, ambient Docker context or a host
// socket fallback. The caller provides the lease check before each dial.
function agentFor(child) {
  need(child?.stdin && child.stdout && typeof child.waitClosed === 'function', 'dial');
  const wire = Duplex.from({ readable: child.stdout, writable: child.stdin });
  wire.on('error', () => {});
  // http's client expects a few net.Socket methods; deadlines are explicitly
  // enforced below. These do not open a socket or schedule networking.
  wire.setNoDelay = () => wire;
  wire.setKeepAlive = () => wire;
  wire.setTimeout = () => wire;
  wire.ref = () => wire;
  wire.unref = () => wire;
  const agent = new http.Agent({ keepAlive: false });
  agent.createConnection = () => wire;
  return { agent, wire };
}

export function ownedUpgradeEngineApi({ nonce, io }) {
  need(/^[a-f0-9]{32}$/.test(nonce ?? ''), 'lease');
  let serial = 0;
  async function send({ method, path, body, upgrade = false, want = 200 }) {
    const dial = await io.openDial(nonce);
    need(dial?.leaseNonce === nonce && dial.attestedInnerSocket === true, 'dial-binding');
    const { agent, wire } = agentFor(dial);
    const payload = body && Buffer.from(JSON.stringify(body));
    const headers = {
      Host: 'docker-owned-local', Connection: upgrade ? 'Upgrade' : 'close',
      ...(upgrade ? { Upgrade: 'tcp' } : {}),
      ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}),
    };
    let handedOff = false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      return await new Promise((resolve, reject) => {
        const refuse = () => reject(new Error('owned Docker exec refused: engine-response'));
        const request = http.request({ method, path, headers, agent, signal: controller.signal, maxHeaderSize: 8192 });
        request.on('error', refuse);
        request.once('response', res => {
          if (upgrade || res.statusCode !== want) { res.destroy(); refuse(); return; }
          let length = 0;
          const chunks = [];
          res.on('data', chunk => {
            length += chunk.length;
            if (length > 16384) { res.destroy(); refuse(); return; }
            chunks.push(chunk);
          });
          res.once('error', refuse);
          res.once('aborted', refuse);
          res.once('end', () => {
            try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { refuse(); }
          });
        });
        request.once('upgrade', (res, channel, head) => {
          if (!upgrade || res.statusCode !== 101 || channel !== wire ||
            (res.headers.upgrade ?? '').toLowerCase() !== 'tcp') { channel.destroy(); refuse(); return; }
          handedOff = true;
          resolve({ channel, head, waitClosed: dial.waitClosed });
        });
        request.end(payload ?? undefined);
      });
    } finally {
      clearTimeout(timer);
      if (!handedOff) {
        agent.destroy(); wire.destroy();
        const closed = await dial.waitClosed(2000);
        need(closed?.exited === true && closed.code === 0 && closed.signal === null, 'dial-closure');
      }
    }
  }

  async function inspectExec(execId, cid) {
    need(id.test(execId), 'exec-id');
    const row = await send({ method: 'GET', path: `${version}/exec/${execId}/json` });
    const p = row?.ProcessConfig;
    need(row?.ID === execId && row.ContainerID === cid && p?.entrypoint === execArgs[0] && p.tty === false &&
      JSON.stringify(p.arguments) === JSON.stringify(execArgs.slice(1)) &&
      row.OpenStdin === true && row.OpenStdout === true && row.OpenStderr === true, 'inspected-exec');
    return row;
  }

  async function openOwnedExec(cid, argv) {
    need(id.test(cid) && JSON.stringify(argv) === JSON.stringify(execArgs), 'exec-request');
    const request = ++serial;
    need(request < 1024, 'exec-budget');
    await io.assertEndpoint(cid, nonce);
    const execId = await io.dispatch('postgres-exec-create-' + request, async () => {
      const row = await send({ method: 'POST', path: `${version}/containers/${cid}/exec`, want: 201,
        body: { AttachStdin: true, AttachStdout: true, AttachStderr: true, Tty: false, Cmd: execArgs } });
      const result = await inspectExec(row?.Id, cid);
      need(result.Running === false && (result.Pid === 0 || result.Pid === null), 'exec-created');
      return row.Id;
    });
    const attached = await io.dispatch('postgres-exec-attach-' + request, async () => {
      const h = await send({ method: 'POST', path: `${version}/exec/${execId}/start`,
        body: { Detach: false, Tty: false }, upgrade: true });
      const stdout = new PassThrough();
      stdout.on('error', () => {});
      const drained = consumeFrames(h.channel, h.head, stdout);
      // Preserve the pipe if an observation times out; the outer operation
      // owns disposition of the entire private lab, including unknown execs.
      drained.catch(() => {});
      const readback = await inspectExec(execId, cid);
      need(readback.Running === true && Number.isInteger(readback.Pid) && readback.Pid > 0, 'exec-running');
      return { h, stdout, drained };
    });
    return { stdin: attached.h.channel, stdout: attached.stdout, cid, leaseNonce: nonce, execId,
      engineBindingVerified: true,
      async waitClosed(ms) {
        need(Number.isSafeInteger(ms) && ms > 0 && ms <= 6000, 'closure-deadline');
        const dial = await attached.h.waitClosed(ms);
        const drained = await attached.drained;
        need(dial?.exited === true && dial.code === 0 && dial.signal === null && drained.stderrBytes === 0, 'exec-drained');
        const row = await inspectExec(execId, cid);
        need(row.Running === false && row.ExitCode === 0, 'exec-exit');
        return { exited: true, code: 0, signal: null, execId, cid, leaseNonce: nonce };
      } };
  }
  return { openOwnedExec };
}

async function consumeFrames(channel, head, stdout) {
  let pending = Buffer.from(head), stderrBytes = 0;
  async function consume() {
    while (pending.length >= 8) {
      const tag = pending[0], length = pending.readUInt32BE(4);
      need((tag === 1 || tag === 2) && pending[1] === 0 && pending[2] === 0 && pending[3] === 0 &&
        length <= 1048576, 'frame');
      if (pending.length < 8 + length) return;
      const data = pending.subarray(8, 8 + length);
      pending = pending.subarray(8 + length);
      if (tag === 2) { stderrBytes += length; need(stderrBytes <= 4096, 'stderr-bound'); }
      else if (!stdout.write(data)) await once(stdout, 'drain');
    }
  }
  try {
    await consume();
    for await (const chunk of channel) {
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      await consume();
    }
    need(pending.length === 0, 'incomplete-frame');
    stdout.end();
    return { stderrBytes };
  } catch {
    stdout.destroy(new Error('owned Docker exec refused: multiplex'));
    throw new Error('owned Docker exec refused: multiplex');
  }
}
