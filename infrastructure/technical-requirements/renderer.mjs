import { spawn } from 'node:child_process';
import { chmod, lstat, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const socket = process.env.RENDER_SOCKET ?? '/run/imbc-renderer/pages.sock';
const maxPdf = 25 * 1024 * 1024;
const maxImage = 5 * 1024 * 1024;
const maxPages = 500;
const zooms = { fit: 900, large: 1350, detail: 2048 };
const pngMagic = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

class Rejection extends Error {
  constructor(status) { super('Page unavailable'); this.status = status; }
}

function execute(binary, args, directory, signal, limit) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Rejection(503));
    const child = spawn(binary, args, {
      cwd: directory,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C', HOME: directory },
    });
    let error;
    let bytes = 0;
    const captured = [];
    const stop = () => child.kill('SIGKILL');
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
    child.on('error', () => { error = new Rejection(503); });
    child.stdout.on('error', () => { error = new Rejection(503); stop(); });
    child.stdout.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes > limit) {
        error = new Rejection(422);
        stop();
      } else captured.push(chunk);
    });
    child.once('close', (code) => {
      signal.removeEventListener('abort', stop);
      if (signal.aborted) return reject(new Rejection(503));
      if (error || code !== 0) return reject(error ?? new Rejection(422));
      resolve(Buffer.concat(captured, bytes));
    });
  });
}

async function render(req, page, dimension, size, signal) {
  const source = Buffer.allocUnsafe(size);
  let read = 0;
  for await (const buffer of req) {
    if (signal.aborted) throw new Rejection(503);
    if (read + buffer.length > size) throw new Rejection(400);
    buffer.copy(source, read);
    read += buffer.length;
  }
  if (read !== size || source.subarray(0, 5).toString('ascii') !== '%PDF-') throw new Rejection(422);
  const directory = await mkdtemp(join(tmpdir(), 'imbc-page-'));
  try {
    const filename = join(directory, 'input.pdf');
    await writeFile(filename, source, { mode: 0o600, flag: 'wx', signal });
    const info = await execute('pdfinfo', [filename], directory, signal, 128 * 1024);
    const counts = [...info.toString('utf8').matchAll(/^Pages:\s+([1-9]\d{0,5})\s*$/gm)];
    const pages = counts.length === 1 ? Number(counts[0][1]) : 0;
    if (pages < 1 || pages > maxPages) throw new Rejection(422);
    if (page > pages) throw new Rejection(404);
    const output = await execute('pdftoppm', [
      '-png', '-singlefile', '-f', String(page), '-l', String(page), '-scale-to', String(dimension), filename,
    ], directory, signal, maxImage);
    if (output.length < 33 || !output.subarray(0, 8).equals(pngMagic)) throw new Rejection(422);
    const width = output.readUInt32BE(16);
    const height = output.readUInt32BE(20);
    if (!width || !height || width > dimension || height > dimension) throw new Rejection(422);
    return { output, pages };
  } finally {
    // The slot remains occupied until both child close and cleanup, including on disconnect.
    await rm(directory, { recursive: true, force: true });
  }
}

let occupied = false;
const server = createServer({ maxHeaderSize: 2048, headersTimeout: 3000, keepAliveTimeout: 1000,
  connectionsCheckingInterval: 1000 }, async (req, res) => {
  res.setHeader('Connection', 'close');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'GET' && req.url === '/ready') return res.writeHead(204).end();
  const match = /^\/v1\/pages\/([1-9]\d{0,2})\/(fit|large|detail)$/u.exec(req.url ?? '');
  const size = Number(req.headers['content-length']);
  if (!match || req.method !== 'POST') return res.writeHead(404).end();
  if (req.headers['content-type'] !== 'application/pdf' || req.headers['transfer-encoding'] ||
    !Number.isSafeInteger(size) || size < 1 || size > maxPdf || Number(match[1]) > maxPages) {
    return res.writeHead(400).end();
  }
  if (occupied) return res.writeHead(503).end();
  occupied = true;
  const work = new AbortController();
  const abort = () => work.abort();
  const closed = () => { if (!res.writableFinished) abort(); };
  const timer = setTimeout(() => { abort(); req.destroy(); }, 10_000);
  timer.unref();
  req.once('aborted', abort);
  res.once('close', closed);
  try {
    const { output, pages } = await render(req, Number(match[1]), zooms[match[2]], size, work.signal);
    if (!work.signal.aborted) res.writeHead(200, {
      'Content-Type': 'image/png', 'Content-Length': output.length, 'X-IMBC-Page-Count': pages,
    }).end(output);
  } catch (error) {
    if (!res.destroyed && !res.headersSent) res.writeHead(error instanceof Rejection ? error.status : 503).end();
  } finally {
    clearTimeout(timer);
    req.removeListener('aborted', abort);
    res.removeListener('close', closed);
    occupied = false;
  }
});
server.maxConnections = 4;
server.maxRequestsPerSocket = 1;

try {
  const previous = await lstat(socket);
  if (!previous.isSocket()) throw new Error('Renderer socket path is not a socket');
  const active = await new Promise((resolve, reject) => {
    const probe = createConnection(socket);
    probe.once('connect', () => { probe.destroy(); resolve(true); });
    probe.once('error', (error) => error.code === 'ECONNREFUSED' ? resolve(false) : reject(error));
  });
  if (active) throw new Error('Renderer socket already has a listener');
  await unlink(socket);
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
process.umask(0o077);
server.listen({ path: socket }, () => { void chmod(socket, 0o600); });
for (const name of ['SIGTERM', 'SIGINT']) process.once(name, () => {
  server.close(() => process.exit(0));
  server.closeAllConnections();
});
