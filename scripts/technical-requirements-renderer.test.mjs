import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { once } from 'node:events';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const executable = (name) => spawnSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).stdout.trim();
const poppler = executable('pdftoppm');
const fixture = await readFile(new URL('../apps/api/test/fixtures/files/sample.pdf', import.meta.url));
const worker = fileURLToPath(new URL('../infrastructure/technical-requirements/renderer.mjs', import.meta.url));

function call(socketPath, path, body, signal) {
  return new Promise((resolve, reject) => {
    const http = request({ socketPath, path, method: body ? 'POST' : 'GET', agent: false, signal,
      headers: body ? { 'Content-Type': 'application/pdf', 'Content-Length': body.length } : undefined }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }));
    });
    http.on('error', reject);
    http.end(body);
  });
}

async function until(callback) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try { const done = await callback(); if (done) return done; } catch { /* bounded startup or drain */ }
    await delay(20);
  }
  assert.fail('Renderer did not reach the expected state');
}

test('real Poppler returns only a bounded PNG, releases state on client abort, and rejects invalid page inputs', {
  skip: !poppler || !executable('pdfinfo'), timeout: 15_000,
}, async () => {
  const directory = await mkdtemp('/tmp/imbc-page-test-');
  const socket = join(directory, 'page.sock');
  const marker = join(directory, 'active');
  const wrapper = join(directory, 'pdftoppm');
  // First controlled child blocks in its own PID; subsequent calls use actual Poppler.
  await writeFile(wrapper, `#!/bin/sh\nif [ ! -e '${marker}' ]; then\n  echo $$ > '${marker}'\n  exec /bin/sleep 20\nfi\nexec '${poppler}' "$@"\n`, { mode: 0o700 });
  const child = spawn(process.execPath, [worker], { stdio: 'ignore', env: {
    ...process.env, RENDER_SOCKET: socket, PATH: `${directory}:${process.env.PATH}`, TMPDIR: directory,
  } });
  const exited = new Promise((resolve) => child.once('close', resolve));
  try {
    await until(async () => (await call(socket, '/ready')).status === 204);
    const abort = new AbortController();
    const started = call(socket, '/v1/pages/1/fit', fixture, abort.signal);
    const cancelled = assert.rejects(started, { name: 'AbortError' });
    await until(async () => { await access(marker); return true; });
    const pid = Number((await readFile(marker, 'utf8')).trim());
    assert.ok(pid > 1);
    assert.equal((await call(socket, '/v1/pages/1/fit', fixture)).status, 503);
    abort.abort();
    await cancelled;
    await until(() => { try { process.kill(pid, 0); return false; } catch (error) { return error.code === 'ESRCH'; } });

    const fit = await until(async () => {
      const response = await call(socket, '/v1/pages/1/fit', fixture);
      return response.status === 200 ? response : false;
    });
    assert.equal(fit.headers['content-type'], 'image/png');
    assert.equal(fit.headers['x-imbc-page-count'], '1');
    assert.equal(fit.body.subarray(1, 4).toString('ascii'), 'PNG');
    assert.ok(Math.max(fit.body.readUInt32BE(16), fit.body.readUInt32BE(20)) <= 900);
    const zoom = await call(socket, '/v1/pages/1/detail', fixture);
    assert.equal(zoom.status, 200);
    assert.ok(Math.max(zoom.body.readUInt32BE(16), zoom.body.readUInt32BE(20)) <= 2048);
    assert.ok(zoom.body.readUInt32BE(16) > fit.body.readUInt32BE(16));
    assert.equal((await call(socket, '/v1/pages/2/fit', fixture)).status, 404);
    assert.equal((await call(socket, '/v1/pages/501/fit', fixture)).status, 400);
    assert.equal((await call(socket, '/v1/pages/1/custom', fixture)).status, 404);
    const invalid = await call(socket, '/v1/pages/1/fit', Buffer.from('Synthetic invalid PDF'));
    assert.equal(invalid.status, 422);
    assert.equal(invalid.body.length, 0);
  } finally {
    child.kill('SIGTERM');
    await exited;
    await rm(directory, { force: true, recursive: true });
  }
});

test('exclusive writer survives a rejected duplicate and recovers its socket after a crash', {
  skip: !poppler || !executable('pdfinfo') || !executable('python3'), timeout: 15_000,
}, async () => {
  const directory = await mkdtemp('/tmp/imbc-lock-test-');
  const socket = join(directory, 'pages.sock');
  const probe = fileURLToPath(new URL('../infrastructure/technical-requirements/check-bff-readiness.mjs', import.meta.url));
  let bffStatus = 200;
  const bff = createServer((req, res) => res.writeHead(req.url === '/api/health/ready' ? bffStatus : 404).end());
  bff.listen(0, '127.0.0.1');
  await once(bff, 'listening');
  const ready = async () => {
    const child = spawn(process.execPath, [probe], { stdio: 'ignore', env: {
      ...process.env, PORT: String(bff.address().port), TECHNICAL_REQUIREMENTS_RENDERER_SOCKET: socket,
    } });
    const [code] = await once(child, 'close');
    return code;
  };
  const launcher = fileURLToPath(new URL('../infrastructure/technical-requirements/renderer-with-lock.sh', import.meta.url));
  const active = new Set();
  try {
    if (!executable('flock')) {
      // Developer macOS does not ship the util-linux CLI. Use the same kernel lock
      // in the test subprocess; the Linux runner exercises the actual launcher utility.
      await writeFile(join(directory, 'flock'), [
        '#!/usr/bin/env python3',
        'import fcntl, sys',
        'assert sys.argv[1:] == ["-n", "9"]',
        'try:',
        '    fcntl.flock(9, fcntl.LOCK_EX | fcntl.LOCK_NB)',
        'except BlockingIOError:',
        '    sys.exit(1)',
        '',
      ].join('\n'), { mode: 0o700 });
    }
    const start = () => {
      const child = spawn('sh', [launcher], { stdio: ['ignore', 'ignore', 'pipe'], env: {
        ...process.env, RENDER_SOCKET: socket, PATH: `${directory}:${process.env.PATH}`, TMPDIR: directory,
      } });
      let stderr = '';
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (data) => { stderr += data; });
      const closed = new Promise((resolve) => child.once('close', (code, signal) => {
        active.delete(record);
        resolve({ code, signal, stderr });
      }));
      const record = { child, closed };
      active.add(record);
      return record;
    };
    const first = start();
    await until(async () => (await call(socket, '/ready')).status === 204);
    assert.equal(await ready(), 0);
    bffStatus = 503;
    assert.equal(await ready(), 1);
    bffStatus = 200;
    const duplicate = await start().closed;
    assert.equal(duplicate.code, 1);
    assert.match(duplicate.stderr, /writer lock is already held/);
    assert.equal((await call(socket, '/ready')).status, 204);

    first.child.kill('SIGKILL');
    assert.equal((await first.closed).signal, 'SIGKILL');
    await access(socket); // Simulate an ungraceful exit, so the next launch must remove a stale path.
    assert.equal(await ready(), 1);

    start();
    const page = await until(async () => {
      const response = await call(socket, '/v1/pages/1/fit', fixture);
      return response.status === 200 ? response : false;
    });
    assert.equal(page.headers['content-type'], 'image/png');
    assert.equal(page.body.subarray(1, 4).toString('ascii'), 'PNG');
    assert.equal(await ready(), 0);
  } finally {
    await new Promise((resolve) => bff.close(resolve));
    const shutdown = [...active];
    for (const { child } of shutdown) child.kill('SIGTERM');
    await Promise.all(shutdown.map(({ closed }) => closed));
    await rm(directory, { force: true, recursive: true });
  }
});
