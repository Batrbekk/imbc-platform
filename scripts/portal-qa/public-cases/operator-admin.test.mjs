import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectOwnedCsv, helpPublication, subscriptionCsv } from './operator-admin.mjs';
const bin = '999999990101',
  name = 'Portal QA SYNTHETIC Alpha',
  header = ['bin', 'company_name_en', 'company_legal_name', 'product_name_en', 'certificates'];
const csv = (rows) =>
  Buffer.from(
    '\ufeff' +
      [header, ...rows].map((r) => r.map((c) => '"' + c.replaceAll('"', '""') + '"').join(';')).join('\r\n') +
      '\r\n',
  );
test('CSV verifies only the owned profile, quoted cells, CRLF, row count, mixed-company refusal and no value in diagnostic', () => {
  const fixture = { bin, companyName: name };
  assert.equal(inspectOwnedCsv(csv([[bin, name, name, 'a;"b', 'multi\nline']]), fixture, 1), 1);
  for (const bytes of [
    csv([['000000000001', 'Sensitive private firm', name, '', '']]),
    csv([[bin, 'Unrelated', 'Unrelated', '', '']]),
    csv([]),
    Buffer.from('garbage'),
  ]) {
    assert.throws(
      () => inspectOwnedCsv(bytes, fixture, 1),
      (e) => !e.message.includes('Sensitive') && !e.message.includes('000000000001'),
    );
  }
});
test('neither case logs in nor touches an origin when its explicit write case is absent', async () => {
  const ctx = { writeCases: new Set(), signIn: () => assert.fail('unexpected sign-in') };
  for (const fn of [helpPublication, subscriptionCsv]) await assert.rejects(fn(ctx), /case_not_enabled/);
});
