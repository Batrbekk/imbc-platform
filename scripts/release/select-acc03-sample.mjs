#!/usr/bin/env node
import { createHash, createHmac } from 'node:crypto';
import { constants, closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const SHA256 = /^[a-f0-9]{64}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const MAX_BYTES = 8 * 1024 * 1024;
const SAMPLE_SIZE = 200;
const ALGORITHM = 'imbc-acc03-hmac-sha256-rank-v1';

class Refusal extends Error {}
function requireThat(condition, reason) {
  if (!condition) throw new Refusal(reason);
}
const hasKeys = (object, keys) => object !== null && typeof object === 'object' && !Array.isArray(object) &&
  Object.keys(object).length === keys.length && keys.every((key) => Object.hasOwn(object, key));
const hash = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
const matches = (re, value) => typeof value === 'string' && re.test(value);

export function selectSample(bundle, approval) {
  requireThat(approval && matches(UUID, approval.batchId) && matches(UUID, approval.sealId) &&
    matches(SHA256, approval.manifestSha256) && matches(SHA256, approval.sourceSha256) && matches(SHA256, approval.seed) &&
    Number.isSafeInteger(approval.rowCount) && approval.rowCount >= SAMPLE_SIZE,
  'invalid-approved-inputs');
  requireThat(hasKeys(bundle, ['version', 'batchId', 'sealId', 'sourceKind', 'sourceSha256', 'rowCount', 'manifestSha256', 'manifestText']) &&
    bundle.version === 1 && bundle.sourceKind === 'manufacturer' && bundle.batchId === approval.batchId &&
    bundle.sealId === approval.sealId && bundle.sourceSha256 === approval.sourceSha256 && bundle.rowCount === approval.rowCount &&
    bundle.manifestSha256 === approval.manifestSha256 && typeof bundle.manifestText === 'string' &&
    hash(bundle.manifestText) === approval.manifestSha256, 'seal-input-mismatch');
  const rows = JSON.parse(bundle.manifestText);
  requireThat(Array.isArray(rows) && rows.length === approval.rowCount, 'incomplete-source-inventory');

  const ids = new Set();
  let previous = 1; // Workbook header is row 1. Blank source rows may leave gaps.
  for (const row of rows) {
    requireThat(hasKeys(row, ['rowId', 'rowNumber', 'rawSha256', 'resolutionId', 'planSha256']) &&
      typeof row.rowId === 'string' && UUID.test(row.rowId) && !ids.has(row.rowId) &&
      typeof row.resolutionId === 'string' && UUID.test(row.resolutionId) &&
      typeof row.rawSha256 === 'string' && SHA256.test(row.rawSha256) &&
      typeof row.planSha256 === 'string' && SHA256.test(row.planSha256) &&
      Number.isSafeInteger(row.rowNumber) && row.rowNumber > previous, 'invalid-source-row-inventory');
    ids.add(row.rowId);
    previous = row.rowNumber;
  }
  const key = Buffer.from(approval.seed, 'hex');
  const rank = (id) => createHmac('sha256', key)
    .update(`${ALGORITHM}\0${approval.manifestSha256}\0${id}`, 'utf8').digest();
  const selected = rows.map(({ rowId, rowNumber }) => ({ rowId, rowNumber, rank: rank(rowId) }))
    .sort((a, b) => Buffer.compare(a.rank, b.rank) || a.rowNumber - b.rowNumber)
    .slice(0, SAMPLE_SIZE)
    .map(({ rowId, rowNumber }) => ({ rowId, rowNumber }));
  return {
    version: 1, algorithm: ALGORITHM, purpose: 'manufacturer-migration-acc03-sample',
    batchId: approval.batchId, sealId: approval.sealId, sourceSha256: approval.sourceSha256,
    manifestSha256: approval.manifestSha256, seed: approval.seed, sourceRowCount: rows.length,
    sampleSize: SAMPLE_SIZE, selected,
  };
}

function requirePrivatePath(path) {
  requireThat(typeof path === 'string' && isAbsolute(path) && resolve(path) === path && typeof process.getuid === 'function', 'private-absolute-path-required');
  const parent = dirname(path);
  const info = lstatSync(parent);
  requireThat(realpathSync(parent) === parent && info.isDirectory() && info.uid === process.getuid() &&
    (info.mode & 0o777) === 0o700, 'private-directory-required');
}

function readBundle(path) {
  requirePrivatePath(path);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    requireThat(info.isFile() && info.uid === process.getuid() && (info.mode & 0o777) === 0o600 &&
      info.size > 0 && info.size <= MAX_BYTES, 'invalid-private-input-file');
    const bytes = Buffer.alloc(info.size + 1);
    let used = 0;
    while (used < bytes.length) {
      const next = readSync(fd, bytes, used, bytes.length - used, null);
      if (next === 0) break;
      used += next;
    }
    requireThat(used === info.size, 'input-size-changed');
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, used)));
  } finally {
    closeSync(fd);
  }
}

function run() {
  const names = ['input', 'output', 'batch-id', 'seal-id', 'manifest-sha256', 'source-sha256', 'source-row-count', 'seed'];
  const { values } = parseArgs({ options: Object.fromEntries(names.map((name) => [name, { type: 'string' }])) });
  requireThat(names.every((name) => values[name] !== undefined) && /^[1-9][0-9]*$/.test(values['source-row-count']), 'invalid-arguments');
  requirePrivatePath(values.output);
  const receipt = selectSample(readBundle(values.input), {
    batchId: values['batch-id'], sealId: values['seal-id'], manifestSha256: values['manifest-sha256'],
    sourceSha256: values['source-sha256'], rowCount: Number(values['source-row-count']), seed: values.seed,
  });
  writeFileSync(values.output, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log('ACC-03: selected 200 distinct rows from the independently pinned manufacturer seal.');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    run();
  } catch (error) {
    console.error('ACC-03 sampling refused: ' + (error instanceof Refusal ? error.message : 'input-or-output-error'));
    process.exitCode = 1;
  }
}
