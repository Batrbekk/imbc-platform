import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdtemp, mkdir, lstat, readdir, readFile, realpath, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { constants } from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { inflateSync } from 'node:zlib';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

// Feed this file on stdin to the exact renderer image; no host fallback or test hooks.
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const expectedPackages = {
  'nodejs-24': '24.22.3-r2', poppler: '26.11.0-r0', 'poppler-utils': '26.11.0-r0',
  flock: '2.42.4-r3', 'sqlite-libs': '3.54.1-r1', zlib: '1.4-r0', fontconfig: '2.18.4-r0',
  'font-noto-common': '2026.11.01-r0', 'font-noto-sans': '2.015-r2', 'font-noto-serif': '2.015-r2',
  'font-noto-sans-mono': '2.014-r2', 'font-noto-sans-math': '3.000-r2',
  'font-noto-sans-symbols': '2.003-r2', 'font-noto-sans-symbols2': '2.008-r2',
  'font-noto-serif-display': '2.009-r2',
};
function run(file, args) {
  const child = spawnSync(file, args, { encoding: 'utf8', timeout: 12000 });
  if (child.error) throw child.error;
  assert.equal(child.status, 0, file + ' did not succeed');
  return (child.stdout + child.stderr).trim();
}
async function runtime() {
  assert.equal(process.platform, 'linux');
  assert.equal(process.arch, 'x64');
  assert.equal(process.getuid(), 1000);
  assert.equal(process.getgid(), 1000);
  assert.equal(process.version, 'v24.22.3');
  assert.match(await readFile('/etc/os-release', 'utf8'), /^ID=wolfi$/m);
  assert.equal((await readFile('/etc/apk/repositories', 'utf8')).trim(), 'https://packages.wolfi.dev/os');
  const status = await readFile('/proc/self/status', 'utf8');
  assert.match(status, /^CapEff:\s+0+$/m);
  assert.match(status, /^NoNewPrivs:\s+1$/m);
  const mounts = (await readFile('/proc/self/mountinfo', 'utf8')).split('\n').map((s) => s.split(' '));
  assert.ok(mounts.find((x) => x[4] === '/')?.[5].split(',').includes('ro'), 'expected a read-only root');
  assert.ok(Object.keys(networkInterfaces()).every((name) => name === 'lo'), 'unexpected network interface');
  const glibc = process.report.getReport().header.glibcVersionRuntime;
  assert.match(glibc, /^2\.\d+$/);

  const inventory = new Map();
  const installed = await readFile('/usr/lib/apk/db/installed', 'utf8');
  for (const entry of installed.trim().split(/\n\n+/)) {
    const name = entry.match(/^P:(.+)$/m)?.[1], version = entry.match(/^V:(.+)$/m)?.[1];
    if (name && version) { assert.ok(!inventory.has(name)); inventory.set(name, version); }
  }
  for (const [name, version] of Object.entries(expectedPackages)) assert.equal(inventory.get(name), version, name);

  const lib = await realpath('/usr/lib/libsqlite3.so.0');
  assert.equal(lib, '/usr/lib/libsqlite3.so.3.54.1');
  const librarySha256 = sha(await readFile(lib));
  assert.equal(librarySha256, '100a33d7c638117d5ca6e0790969578bbe76c4e52c2258be9c3af7027e0abbb9');
  for (const dir of process.env.PATH.split(':')) {
    await assert.rejects(access(join(dir, 'sqlite3'), constants.X_OK), { code: 'ENOENT' });
  }
  const db = new DatabaseSync(':memory:');
  let sqlite;
  try { sqlite = db.prepare('SELECT sqlite_version() AS version, sqlite_source_id() AS source').get(); }
  finally { db.close(); }
  assert.equal(sqlite.version, '3.54.1');
  assert.equal(process.versions.sqlite, sqlite.version);
  assert.equal(sqlite.source, '2026-10-16 14:45:20 555e07ef33f69a0957d24d8e555b702464a131d6f1607f4c3c1e4551e8e6ca76');

  for (const tool of ['pdfinfo', 'pdftoppm']) {
    assert.ok(run(tool, ['-v']).split('\n').includes(tool + ' version 26.11.0'), tool);
  }
  const fontFile = '/usr/share/fonts/noto/NotoSans-Regular.ttf';
  const coverage = run('fc-query', ['--format=%{charset}', fontFile]).split(/\s+/).map((r) => {
    const [lo, hi = lo] = r.split('-');
    return [Number.parseInt(lo, 16), Number.parseInt(hi, 16)];
  });
  for (const letter of 'AaZzАЯаяЁёӘәҒғҚқҢңӨөҰұҮүҺһІі') {
    const c = letter.codePointAt(0);
    assert.ok(coverage.some(([lo, hi]) => lo <= c && c <= hi), 'font missing ' + letter);
  }
  const cryptoPackages = Object.fromEntries([...inventory].filter(([name]) => /^(openssl|libcrypto|libssl)/.test(name)));
  return { node: process.version, nodeOpenssl: process.versions.openssl, distroCryptoPackages: cryptoPackages,
    installedDatabaseSha256: sha(installed), installedPackageCount: inventory.size, glibc, nodeSqlite: sqlite,
    systemSqliteLibrarySha256: librarySha256, sqliteCliAbsentFromPath: true, packages: expectedPackages,
    notoEnglishRussianKazakhGlyphs: true, poppler: '26.11.0' };
}

const data = await runtime();
const root = await mkdtemp(join(tmpdir(), 'imbc-renderer-qualification-'));
const work = join(root, 'work');
const socket = '/run/imbc-renderer/pages.sock';
assert.deepEqual(await readdir('/run/imbc-renderer'), [], 'require an empty, isolated socket tmpfs');
await mkdir(work, { mode: 0o700 });
const opts = { env: { ...process.env, RENDER_SOCKET: socket, TMPDIR: work }, stdio: ['ignore', 'ignore', 'pipe'] };
const binary = '/app/renderer-with-lock.sh';
const readProcess = (processChild) => new Promise((resolve, reject) => {
  let stderr = '';
  processChild.stderr.on('data', (bytes) => { if (stderr.length < 1000) stderr += bytes.toString(); });
  processChild.once('error', reject);
  processChild.once('close', (code, signal) => resolve({ code, signal, stderr }));
});

function paper() {
  const stream = (content) => '<< /Length ' + Buffer.byteLength(content) + ' >>\nstream\n' + content + 'endstream';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 60] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 50 100] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    stream('0 0 1 rg 6 6 50 10 re f\n0 0 0 rg BT /F1 12 Tf 8 28 Td (First page) Tj ET\n'),
    stream('1 0 0 rg 6 8 15 65 re f\n0 0 0 rg BT /F1 9 Tf 4 84 Td (Second) Tj ET\n'),
  ];
  let bytes = '%PDF-1.4\n';
  const xref = ['0000000000 65535 f \n'];
  for (const [i, object] of objects.entries()) {
    xref.push(String(Buffer.byteLength(bytes)).padStart(10, '0') + ' 00000 n \n');
    bytes += (i + 1) + ' 0 obj\n' + object + '\nendobj\n';
  }
  const index = Buffer.byteLength(bytes);
  return Buffer.from(bytes + 'xref\n0 ' + xref.length + '\n' + xref.join('') +
    'trailer\n<< /Size ' + xref.length + ' /Root 1 0 R >>\nstartxref\n' + index + '\n%%EOF\n');
}
const pdf = paper();
data.pdfSha256 = sha(pdf);
assert.equal(data.pdfSha256, '93057649d2d5c1a9520c28602d69bc0e1bdbb9565eb94079c6ea09053f98f460');
const headersForPdf = { 'Content-Type': 'application/pdf', 'Content-Length': pdf.length };
function call(path, get = false) {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath: socket, path, method: get ? 'GET' : 'POST',
      headers: get ? {} : headersForPdf, timeout: 15000, agent: false }, (res) => {
      const data = [];
      res.on('data', (chunk) => data.push(chunk));
      res.once('error', reject);
      res.once('end', () => resolve({ code: res.statusCode, headers: res.headers, data: Buffer.concat(data) }));
    });
    req.once('error', reject);
    req.once('timeout', () => req.destroy(new Error('qualification request timed out')));
    req.end(get ? undefined : pdf);
  });
}
function png(result, expectedMax, orientation) {
  assert.equal(result.code, 200);
  assert.equal(result.headers['content-type'], 'image/png');
  assert.equal(result.headers['cache-control'], 'no-store');
  assert.equal(result.headers['x-imbc-page-count'], '2');
  const data = result.data;
  assert.equal(data.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  const width = data.readUInt32BE(16), height = data.readUInt32BE(20);
  assert.equal(Math.max(width, height), expectedMax);
  assert.ok(orientation === 'landscape' ? width > height : height > width);
  // Check known coloured marks, not just a PNG signature or distinct dimensions.
  assert.equal(data[24], 8);
  assert.ok(data[25] === 2 || data[25] === 6);
  assert.equal(data[28], 0);
  const stride = data[25] === 2 ? 3 : 4, rowBytes = width * stride;
  const idat = [];
  for (let p = 8; p + 12 <= data.length;) {
    const n = data.readUInt32BE(p);
    assert.ok(p + 12 + n <= data.length);
    if (data.toString('ascii', p + 4, p + 8) === 'IDAT') idat.push(data.subarray(p + 8, p + 8 + n));
    p += 12 + n;
  }
  const pixels = inflateSync(Buffer.concat(idat), { maxOutputLength: (rowBytes + 1) * height });
  assert.equal(pixels.length, (rowBytes + 1) * height);
  const landscape = orientation === 'landscape';
  const x = Math.floor(width * 0.25) * stride, y = Math.floor(height * (landscape ? 0.82 : 0.55));
  let prev = Buffer.alloc(rowBytes), row = Buffer.alloc(rowBytes);
  for (let line = 0; line <= y; line++) {
    const start = line * (rowBytes + 1), filter = pixels[start];
    assert.ok(filter <= 4);
    for (let i = 0; i < rowBytes; i++) {
      const a = i >= stride ? row[i - stride] : 0, b = prev[i], c = i >= stride ? prev[i - stride] : 0;
      let pred = 0;
      if (filter === 1) pred = a;
      else if (filter === 2) pred = b;
      else if (filter === 3) pred = Math.floor((a + b) / 2);
      else if (filter === 4) {
        const t = a + b - c, pa = Math.abs(t - a), pb = Math.abs(t - b), pc = Math.abs(t - c);
        pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      row[i] = pixels[start + 1 + i] + pred;
    }
    [prev, row] = [row, prev];
  }
  const [red, green, blue] = prev.subarray(x, x + 3);
  assert.ok(green <= 15 && (landscape ? blue >= 240 && red <= 15 : red >= 240 && blue <= 15),
    'expected the coloured PDF mark at its interior pixel');
  return { width, height, sha256: sha(data) };
}
const first = spawn(binary, [], opts);
const firstExit = readProcess(first);
try {
  let ready = false;
  for (let i = 0; i < 80; i++) {
    if (first.exitCode !== null) throw new Error('renderer launcher exited before readiness');
    try { if ((await call('/ready', true)).code === 204 && ((await lstat(socket)).mode & 0o777) === 0o600) {
      ready = true; break;
    } } catch { /* Socket creation is asynchronous. */ }
    await sleep(100);
  }
  assert.ok(ready);
  data.socketMode = '0600';
  const before = await lstat(socket);
  assert.ok(before.isSocket());
  assert.equal(before.uid, 1000);
  assert.equal(before.gid, 1000);
  const second = spawn(binary, [], opts);
  const contender = await readProcess(second);
  assert.equal(contender.code, 1);
  assert.match(contender.stderr, /writer lock is already held or unavailable/);
  assert.equal((await lstat(socket)).ino, before.ino);
  data.writerContenderRefused = true;
  data.firstFit = png(await call('/v1/pages/1/fit'), 900, 'landscape');
  data.secondFit = png(await call('/v1/pages/2/fit'), 900, 'portrait');
  data.secondLarge = png(await call('/v1/pages/2/large'), 1350, 'portrait');
  data.secondDetail = png(await call('/v1/pages/2/detail'), 2048, 'portrait');
  assert.notEqual(data.firstFit.sha256, data.secondFit.sha256);
  assert.equal((await call('/v1/pages/3/fit')).code, 404);
  data.outOfRangeRejected = true;

  const partial = request({ socketPath: socket, path: '/v1/pages/1/fit', method: 'POST', headers: headersForPdf, agent: false });
  partial.on('error', () => {});
  partial.write(pdf.subarray(0, 12));
  let busy = false;
  try {
    for (let i = 0; i < 12; i++) {
      if ((await call('/v1/pages/2/fit')).code === 503) { busy = true; break; }
      await sleep(50);
    }
    assert.ok(busy, 'a stalled upload should hold the sole writer slot');
  } finally { partial.destroy(); }
  let afterCancel;
  for (let i = 0; i < 20; i++) {
    afterCancel = await call('/v1/pages/1/fit');
    if (afterCancel.code !== 503) break;
    await sleep(50);
  }
  assert.deepEqual(png(afterCancel, 900, 'landscape'), data.firstFit);
  for (let i = 0; i < 30 && (await readdir(work)).length; i++) await sleep(20);
  assert.deepEqual(await readdir(work), []);
  data.abortedUploadReleasedSlot = true;
  data.noTemporaryFilesAfterRequests = true;
  console.log(JSON.stringify(data));
} finally {
  if (first.exitCode === null && first.signalCode === null) first.kill('SIGTERM');
  try { await firstExit; } finally { await rm(root, { recursive: true, force: true }); }
}
