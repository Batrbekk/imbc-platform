import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, linkSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { crc32, inflateSync } from 'node:zlib';
import { createPortableObjectStager, verifyPortableObjects, writePortableObjects } from './portable-objects.mjs';

const purposes = ['document_file', 'document_file', 'organisation_chart', 'cv', 'unified_register_extract', 'production_photo', 'conformity_certificate'];
const provenance = profileCount => ({ buildSha: 'a'.repeat(40), planSha256: 'b'.repeat(64), configSha256: 'c'.repeat(64), profileCount });
const sha = value => createHash('sha256').update(value).digest('hex');
const denied = /Synthetic object bundle does not match its registered rows/;

function stage(count) {
  const stager = createPortableObjectStager(), rows = [];
  for (let i = 0; i < count; i++) {
    const profileId = randomUUID(), organizationId = randomUUID();
    for (const purpose of purposes) {
      const identity = { profileId, organizationId, purpose, objectId: randomUUID() };
      rows.push({ ...identity, ...stager.stage(identity), versionId: randomUUID(), versionNumber: 1,
        dataClass: 'b_manufacturer', registered: true });
    }
  }
  return { stager, rows };
}

function bundle(t, count = 1) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'imbc-nfr07-objects-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'bundle');
  const { stager, rows } = stage(count);
  const value = stager.bindRegisteredRows(rows, provenance(count));
  return { dir, path, rows, value, receipt: writePortableObjects(path, value) };
}

test('full 2,000-profile object bundle compares all 14,000 registry rows in shuffled order', t => {
  const { path, rows, receipt, value } = bundle(t, 2000);
  assert.deepEqual(receipt, { manifestSHA256: sha(readFileSync(join(path, 'objects.json'))), profiles: 2000,
    objects: 14_000, payloads: 2, comparedRegistry: false, dbRestoreVerified: false });
  assert.deepEqual(verifyPortableObjects(path, receipt.manifestSHA256, rows.toReversed()), { ...receipt, comparedRegistry: true });
  assert.equal(value.authorizedRelease, false);
  assert.equal(new Set(value.objects.map(row => row.storageKey)).size, 14_000);
  for (const format of ['application/pdf', 'image/png']) {
    const example = rows.find(row => row.detectedMediaType === format);
    const content = readFileSync(join(path, `${example.checksum}.bin`));
    assert.equal(content.length, example.byteSize);
    assert.equal(sha(content), example.checksum);
  }
});

test('only assigned objects can be bound, and a sealed stager cannot be used again', () => {
  const { stager, rows } = stage(2);
  assert.throws(() => stager.stage(rows[0]), denied);
  assert.throws(() => stager.bindRegisteredRows(rows.slice(1), provenance(2)), denied);
  const reallocated = structuredClone(rows);
  [reallocated[0].storageKey, reallocated[1].storageKey] = [reallocated[1].storageKey, reallocated[0].storageKey];
  assert.throws(() => stager.bindRegisteredRows(reallocated, provenance(2)), denied);
  const swapped = structuredClone(rows);
  for (const [field, offset] of [['profileId', 7], ['organizationId', 7]]) {
    [swapped[0][field], swapped[offset][field]] = [swapped[offset][field], swapped[0][field]];
  }
  assert.throws(() => stager.bindRegisteredRows(swapped, provenance(2)), denied);
  assert.equal(stager.bindRegisteredRows(rows, provenance(2)).profileCount, 2);
  assert.throws(() => stager.bindRegisteredRows(rows, provenance(2)), denied);
  assert.throws(() => stager.stage({ ...rows[0], objectId: randomUUID() }), denied);
});

test('bundled PNG contains a decodable 1×1 RGB pixel with valid chunk CRCs', t => {
  const { path, rows } = bundle(t);
  const { checksum } = rows.find(row => row.detectedMediaType === 'image/png');
  const png = readFileSync(join(path, `${checksum}.bin`));
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  const chunks = [];
  let i = 8;
  while (i < png.length) {
    const n = png.readUInt32BE(i), data = png.subarray(i + 4, i + 8 + n);
    assert.equal(crc32(data), png.readUInt32BE(i + 8 + n));
    chunks.push([data.subarray(0, 4).toString('ascii'), data.subarray(4)]);
    i += 12 + n;
  }
  assert.equal(i, png.length);
  assert.deepEqual(chunks.map(([name]) => name), ['IHDR', 'IDAT', 'IEND']);
  assert.deepEqual(chunks[0][1], Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]));
  assert.deepEqual(inflateSync(chunks[1][1]), Buffer.alloc(4));
});

test('valid-looking changes to the restored registry require exact correspondence', t => {
  const { path, rows, receipt } = bundle(t);
  const verify = candidate => verifyPortableObjects(path, receipt.manifestSHA256, candidate);
  for (const change of [
    { versionId: randomUUID() }, { registered: false }, { byteSize: rows[0].byteSize + 1 },
    { detectedMediaType: 'image/png' }, { checksum: 'f'.repeat(64) }, { dataClass: 'd_operator' },
    { versionId: rows[1].versionId }, { profileId: [rows[0].profileId] },
  ]) assert.throws(() => verify([{ ...rows[0], ...change }, ...rows.slice(1)]), denied);
  assert.throws(() => verify([...rows, rows[0]]), denied);
  assert.throws(() => verify([]), denied);
});

test('manifest, payload, and inventory must each match the independently pinned package', t => {
  const { path, receipt } = bundle(t);
  const manifest = join(path, 'objects.json'), original = readFileSync(manifest);
  const verify = (pin = receipt.manifestSHA256) => verifyPortableObjects(path, pin);
  assert.throws(() => verify('f'.repeat(64)), denied);
  const modified = Buffer.concat([original, Buffer.from('\n')]);
  writeFileSync(manifest, modified);
  assert.throws(() => verify(), denied);
  assert.throws(() => verify(sha(modified)), denied);
  writeFileSync(manifest, original);
  const extra = join(path, 'extra');
  writeFileSync(extra, 'unexpected', { mode: 0o600 });
  assert.throws(() => verify(), denied);
  rmSync(extra);
  const payload = join(path, readdirSync(path).find(name => name.endsWith('.bin')));
  const source = readFileSync(payload), corrupt = Buffer.from(source);
  corrupt[12] ^= 1;
  writeFileSync(payload, corrupt);
  assert.throws(() => verify(), denied);
  writeFileSync(payload, source);
  assert.deepEqual(verify(), receipt);
});

test('private modes, exclusivity, and no symlinks or hard links', t => {
  const { dir, path, value, receipt } = bundle(t);
  const verify = target => verifyPortableObjects(target ?? path, receipt.manifestSHA256);
  assert.throws(() => writePortableObjects(path, value), denied);
  assert.deepEqual(verify(), receipt);
  chmodSync(path, 0o755);
  assert.throws(() => verify(), denied);
  chmodSync(path, 0o700);
  const alias = join(dir, 'alias');
  symlinkSync(path, alias);
  assert.throws(() => verify(alias), denied);
  assert.throws(() => writePortableObjects(join(alias, 'another'), value), denied);
  const manifest = join(path, 'objects.json'), outside = join(dir, 'outside');
  const bytes = readFileSync(manifest);
  chmodSync(manifest, 0o644);
  assert.throws(() => verify(), denied);
  chmodSync(manifest, 0o600);
  linkSync(manifest, outside);
  assert.throws(() => verify(), denied);
  rmSync(manifest);
  symlinkSync(outside, manifest);
  assert.throws(() => verify(), denied);
  rmSync(manifest);
  writeFileSync(manifest, bytes, { mode: 0o600 });
  assert.deepEqual(verify(), receipt);
});
