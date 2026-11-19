import { createHash, randomUUID } from 'node:crypto';
import { constants, closeSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readSync,
  readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';

const purposeCounts = Object.freeze({
  document_file: 2,
  organisation_chart: 1,
  cv: 1,
  unified_register_extract: 1,
  production_photo: 1,
  conformity_certificate: 1,
});
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const SHA = /^[a-f0-9]{64}$/;
const FORMAT = 'imbc-nfr07-private-objects-v1';
const sha = value => createHash('sha256').update(value).digest('hex');
const matches = (pattern, value) => typeof value === 'string' && pattern.test(value);
const bad = () => new Error('Synthetic object bundle does not match its registered rows.');
const guard = yes => { if (!yes) throw bad(); };
const keys = (value, names) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));

function pdf() {
  let raw = '%PDF-1.7\n';
  const offsets = [], objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 72] /Resources <<>> /Contents 4 0 R >>',
    '<< /Length 0 >>\nstream\n\nendstream',
  ];
  for (const [i, content] of objects.entries()) {
    offsets.push(raw.length);
    raw += `${i + 1} 0 obj\n${content}\nendobj\n`;
  }
  return Buffer.from(raw + 'xref\n0 5\n0000000000 65535 f \n' +
    offsets.map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('') +
    `trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${raw.length}\n%%EOF\n`);
}

// Fixed inert 1×1 RGB PNG; no encoding/decoding of uploaded user content.
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC', 'base64');
const fixtures = Object.freeze(Object.fromEntries(
  [['application/pdf', pdf()], ['image/png', png]].map(([mediaType, body]) => [
    mediaType, { body, mediaType, byteSize: body.length, sha256: sha(body) },
  ]),
));
const rowKeys = ['profileId', 'organizationId', 'objectId', 'versionId', 'versionNumber', 'purpose',
  'dataClass', 'registered', 'storageKey', 'originalName', 'byteSize', 'declaredMediaType', 'detectedMediaType', 'checksum'];
const order = (a, b) => a.storageKey < b.storageKey ? -1 : a.storageKey > b.storageKey ? 1 : 0;
const mediaFor = purpose => purpose === 'production_photo' ? 'image/png' : 'application/pdf';
const nameFor = purpose => purpose + (purpose === 'production_photo' ? '.png' : '.pdf');

export function createPortableObjectStager() {
  const staged = new Map();
  let sealed = false;
  return {
    stage({ profileId, organizationId, objectId, purpose }) {
      guard(!sealed && [profileId, organizationId, objectId].every(value => matches(UUID, value)) &&
        typeof purpose === 'string' && Object.hasOwn(purposeCounts, purpose) && !staged.has(objectId) && staged.size < 14_000);
      const content = fixtures[mediaFor(purpose)];
      const metadata = {
        storageKey: randomUUID(), originalName: nameFor(purpose), byteSize: content.byteSize,
        declaredMediaType: content.mediaType, detectedMediaType: content.mediaType, checksum: content.sha256,
      };
      staged.set(objectId, { profileId, organizationId, objectId, purpose, versionNumber: 1,
        dataClass: 'b_manufacturer', registered: true, ...metadata });
      return metadata;
    },
    bindRegisteredRows(observed, provenance) {
      guard(!sealed && Array.isArray(observed) && observed.length === staged.size);
      const rows = assertPortableRows(observed, provenance.profileCount);
      for (const row of rows) {
        const expected = staged.get(row.objectId);
        guard(expected && Object.entries(expected).every(([key, value]) => row[key] === value));
      }
      const manifest = manifestFor(rows, provenance);
      sealed = true;
      return manifest;
    },
  };
}

/** Observed rows come from one complete snapshot of the isolated application's registry. */
function assertPortableRows(rows, profileCount) {
  guard(Number.isSafeInteger(profileCount) && profileCount >= 1 && profileCount <= 2000 &&
    Array.isArray(rows) && rows.length === profileCount * 7);
  const distinct = Object.fromEntries(['objectId', 'versionId', 'storageKey'].map(k => [k, new Set()]));
  const profiles = new Map(), organizations = new Set();
  for (const row of rows) {
    guard(keys(row, rowKeys) && ['profileId', 'organizationId', ...Object.keys(distinct)].every(k => matches(UUID, row[k])) &&
      row.versionNumber === 1 && row.dataClass === 'b_manufacturer' && row.registered === true &&
      typeof row.purpose === 'string' && Object.hasOwn(purposeCounts, row.purpose));
    for (const [field, seen] of Object.entries(distinct)) {
      guard(!seen.has(row[field]));
      seen.add(row[field]);
    }
    const content = fixtures[mediaFor(row.purpose)];
    guard(row.byteSize === content.byteSize && row.checksum === content.sha256 &&
      row.declaredMediaType === content.mediaType && row.detectedMediaType === content.mediaType &&
      row.originalName === nameFor(row.purpose));
    let profile = profiles.get(row.profileId);
    if (!profile) {
      guard(!organizations.has(row.organizationId));
      organizations.add(row.organizationId);
      profile = { organizationId: row.organizationId, purposes: new Map() };
      profiles.set(row.profileId, profile);
    }
    guard(profile.organizationId === row.organizationId);
    profile.purposes.set(row.purpose, (profile.purposes.get(row.purpose) || 0) + 1);
  }
  guard(profiles.size === profileCount && [...profiles.values()].every(({ purposes }) =>
    Object.entries(purposeCounts).every(([key, count]) => purposes.get(key) === count)));
  return rows.map(row => Object.fromEntries(rowKeys.map(k => [k, row[k]]))).sort(order);
}

function manifestFor(rows, provenance) {
  guard(keys(provenance, ['buildSha', 'planSha256', 'configSha256', 'profileCount']) &&
    matches(/^[a-f0-9]{40}$/, provenance.buildSha) && matches(SHA, provenance.planSha256) && matches(SHA, provenance.configSha256));
  return { kind: FORMAT, buildSha: provenance.buildSha, planSha256: provenance.planSha256,
    configSha256: provenance.configSha256, profileCount: provenance.profileCount,
    objects: rows, purpose: 'synthetic-fixture-only', authorizedRelease: false };
}
function checkedManifest(value) {
  guard(keys(value, ['kind', 'buildSha', 'planSha256', 'configSha256', 'profileCount', 'objects', 'purpose', 'authorizedRelease']) &&
    value.kind === FORMAT && value.purpose === 'synthetic-fixture-only' && value.authorizedRelease === false);
  const { buildSha, planSha256, configSha256, profileCount } = value;
  return manifestFor(assertPortableRows(value.objects, profileCount), { buildSha, planSha256, configSha256, profileCount });
}
const bytesOf = manifest => Buffer.from(JSON.stringify(manifest) + '\n');
const diskFiles = () => new Map(Object.values(fixtures).map(f => [f.sha256 + '.bin', f.body]));
function checkDirectory(path) {
  guard(isAbsolute(path) && resolve(path) === path && realpathSync(path) === path);
  const info = lstatSync(path);
  guard(info.isDirectory() && info.uid === process.getuid() && (info.mode & 0o777) === 0o700);
}
function safeRead(path, max) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const s = fstatSync(fd);
    guard(s.isFile() && s.nlink === 1 && s.uid === process.getuid() &&
      (s.mode & 0o777) === 0o600 && s.size <= max && s.size > 0);
    const bytes = Buffer.alloc(s.size + 1);
    let total = 0;
    while (total < bytes.length) {
      const n = readSync(fd, bytes, total, bytes.length - total, null);
      if (!n) break;
      total += n;
    }
    guard(total === s.size);
    return bytes.subarray(0, total);
  } finally { closeSync(fd); }
}
function writeExclusive(path, bytes) {
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
}

/** No network, no storage credentials and no database dump. Save a new private object half of a future fixture. */
export function writePortableObjects(destination, value) {
  try {
    const manifest = checkedManifest(value);
    checkDirectory(dirname(destination));
    guard(isAbsolute(destination) && resolve(destination) === destination);
    mkdirSync(destination, { mode: 0o700 });
    for (const [name, body] of diskFiles()) writeExclusive(join(destination, name), body);
    const bytes = bytesOf(manifest);
    writeExclusive(join(destination, 'objects.json'), bytes);
    const dir = openSync(destination, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try { fsyncSync(dir); } finally { closeSync(dir); }
    return verifyPortableObjects(destination, sha(bytes));
  } catch { throw bad(); }
}
export function verifyPortableObjects(path, pinnedManifestSHA256, restoredRows) {
  try {
    checkDirectory(path);
    guard(matches(SHA, pinnedManifestSHA256));
    const names = diskFiles();
    guard(JSON.stringify(readdirSync(path).sort()) === JSON.stringify(['objects.json', ...names.keys()].sort()));
    const bytes = safeRead(join(path, 'objects.json'), 10 * 1024 * 1024);
    guard(sha(bytes) === pinnedManifestSHA256);
    const manifest = checkedManifest(JSON.parse(bytes.toString('utf8')));
    guard(bytes.equals(bytesOf(manifest)));
    for (const [name, expected] of names) guard(safeRead(join(path, name), expected.length).equals(expected));
    if (restoredRows !== undefined) guard(bytes.equals(bytesOf({
      ...manifest, objects: assertPortableRows(restoredRows, manifest.profileCount),
    })));
    return { manifestSHA256: pinnedManifestSHA256, profiles: manifest.profileCount,
      objects: manifest.objects.length, payloads: names.size, comparedRegistry: restoredRows !== undefined, dbRestoreVerified: false };
  } catch { throw bad(); }
}
