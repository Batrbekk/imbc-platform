import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { isValidBin } from '../../packages/contracts/src/bin.ts';

test('every BIN in the local catalogue browser and seed fixtures fails the national checksum', () => {
  const read = name => readFileSync(new URL(name, import.meta.url), 'utf8');
  const bins = body => new Set(Array.from(body.matchAll(/'(\d{12})'/g), match => match[1]));
  const seeded = bins(read('../../apps/api/test/manual/local-catalog-qa.ts'));
  const browser = bins(read('./catalog-overview.mjs'));
  assert(seeded.size >= 4 && browser.size >= 3);
  for (const value of browser) assert(seeded.has(value), 'browser fixture is not in the local seed');
  for (const value of seeded) assert.equal(isValidBin(value), false, 'synthetic BIN must fail checksum');
});
