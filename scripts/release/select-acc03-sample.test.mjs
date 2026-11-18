import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { selectSample } from './select-acc03-sample.mjs';

const uuid = (n) => '11223344-aabb-4cdd-8eef-' + String(n).padStart(12, '0');
const digest = (s) => createHash('sha256').update(s).digest('hex');
const rows = (count) => Array.from({ length: count }, (_, i) => ({
  rowId: uuid(i + 3), rowNumber: i + 2, rawSha256: digest('row' + i),
  resolutionId: uuid(10000 + i), planSha256: digest('resolution' + i),
}));
function fixture(inventory = rows(982)) {
  const manifestText = JSON.stringify(inventory, null, 1);
  const approval = {
    batchId: uuid(1), sealId: uuid(2), sourceSha256: digest('workbook'),
    rowCount: inventory.length, manifestSha256: digest(manifestText), seed: digest('independent-random-draw'),
  };
  const { seed: _seed, ...pins } = approval;
  return { approval, bundle: { version: 1, sourceKind: 'manufacturer', ...pins, manifestText } };
}

test('picks exactly 200 distinct source rows; the same approval reproduces the exact ordered sample', () => {
  const { bundle, approval } = fixture();
  const first = selectSample(bundle, approval);
  assert.deepEqual(first, selectSample(structuredClone(bundle), structuredClone(approval)));
  assert.equal(first.selected.length, 200);
  assert.equal(new Set(first.selected.map((row) => row.rowId)).size, 200);
  assert.equal(first.sourceRowCount, 982);
  assert.ok(first.selected.every(({ rowId, rowNumber }) => uuid(rowNumber + 1) === rowId));
  assert.notDeepEqual(first.selected, selectSample(bundle, { ...approval, seed: digest('a-different-draw') }).selected);
  assert.deepEqual(Object.keys(first.selected[0]).sort(), ['rowId', 'rowNumber']);
});

test('refuses an altered seal body, an unrelated batch or workbook, and an incomplete source count', () => {
  const { bundle, approval } = fixture();
  assert.throws(() => selectSample({ ...bundle, manifestText: bundle.manifestText + '\n' }, approval), /seal-input-mismatch/);
  assert.throws(() => selectSample(bundle, { ...approval, batchId: uuid(20) }), /seal-input-mismatch/);
  assert.throws(() => selectSample(bundle, { ...approval, sourceSha256: digest('different') }), /seal-input-mismatch/);
  assert.throws(() => selectSample({ ...bundle, rowCount: 983 }, { ...approval, rowCount: 983 }), /incomplete-source-inventory/);
  assert.throws(() => selectSample({ ...bundle, sourceKind: 'lps' }, approval), /seal-input-mismatch/);
});

test('refuses duplicate row IDs or workbook numbers even when the matching digest is pinned', () => {
  for (const key of ['rowId', 'rowNumber']) {
    const inventory = rows(210);
    inventory[81][key] = inventory[80][key];
    const { bundle, approval } = fixture(inventory);
    assert.throws(() => selectSample(bundle, approval), /invalid-source-row-inventory/);
  }
  const { bundle, approval } = fixture(rows(199));
  assert.throws(() => selectSample(bundle, approval), /invalid-approved-inputs/);
});

test('writes a private new receipt, refuses a symlink or shared input, and never overwrites a receipt', () => {
  const { bundle, approval } = fixture();
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'imbc-acc03-sample-test-')));
  try {
    const source = join(directory, 'seal.json');
    const output = join(directory, 'sample.json');
    const symlink = join(directory, 'link.json');
    const shared = join(directory, 'shared.json');
    writeFileSync(source, JSON.stringify(bundle), { mode: 0o600 });
    writeFileSync(shared, JSON.stringify(bundle), { mode: 0o644 });
    chmodSync(shared, 0o644);
    symlinkSync(source, symlink);
    const run = (input) => spawnSync(process.execPath, [fileURLToPath(new URL('./select-acc03-sample.mjs', import.meta.url)),
      '--input', input, '--output', output, '--batch-id', approval.batchId, '--seal-id', approval.sealId,
      '--manifest-sha256', approval.manifestSha256, '--source-sha256', approval.sourceSha256,
      '--source-row-count', String(approval.rowCount), '--seed', approval.seed], { encoding: 'utf8', timeout: 5000 });
    assert.equal(run(symlink).status, 1);
    assert.equal(run(shared).status, 1);
    assert.throws(() => statSync(output), { code: 'ENOENT' });
    const success = run(source);
    assert.equal(success.status, 0, success.stderr);
    assert.ok(!success.stdout.includes(approval.batchId));
    assert.equal(statSync(output).mode & 0o777, 0o600);
    const saved = readFileSync(output);
    assert.deepEqual(JSON.parse(saved), selectSample(bundle, approval));
    assert.equal(run(source).status, 1);
    assert.deepEqual(readFileSync(output), saved);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
