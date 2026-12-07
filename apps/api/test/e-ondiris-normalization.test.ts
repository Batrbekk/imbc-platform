import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  RecordedEOndirisConnector,
  UnconfiguredEOndirisConnector,
  validateEOndirisCapture,
  validateEOndirisFeed,
  type EOndirisCaptureMetadata,
} from '../src/modules/e-ondiris/capture.js';
import {
  eOndirisContentHash,
  eOndirisScopeHash,
  eOndirisValueShape,
  parseEOndirisRows,
  summarizeEOndirisIssues,
} from '../src/modules/e-ondiris/normalization.js';

const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/e-ondiris/synthetic-capture.json', import.meta.url), 'utf8'),
) as { metadata: EOndirisCaptureMetadata; rows: Record<string, unknown>[] };
const row = () => structuredClone(fixture.rows[0]!);
const parse = (rows: unknown) => parseEOndirisRows(rows, fixture.metadata.bin);

describe('e-Ondiris canonical field projection', () => {
  it('preserves leading zeros, source spellings, place name and capacity units; normalizes decimal exactly', () => {
    const result = parse(fixture.rows);
    expect(result.kind).toBe('valid');
    if (result.kind !== 'valid') throw new Error('Invalid fixture');
    expect(result.records[0]!.facts).toMatchObject({
      bin: '000000000010',
      registrationNumber: '000027',
      tnVedCode: '0101000000',
      productName: 'Синтетическая деталь',
      placeName: 'Synthetic place name',
      productionAddress: 'Synthetic local site 1',
      productionCapacity: '1 200 tonnes / year (source unit)',
      inCountryValueShare: '30.50',
    });
    expect(result.records[1]!.facts).toMatchObject({ website: null, inCountryValueShare: '0.00', active: false });
  });
  it('retains only the 18 canonical fields; excluded fields neither persist nor change content hash', () => {
    const first = parse([row()]);
    const changed = row();
    for (const field of [
      'product_code',
      'agsk3_code',
      'agsk3_name',
      'comment',
      'data_source',
      'ntin',
      'localization_level',
      'oked_codes',
      'oked_names',
    ])
      changed[field] = 'different excluded data';
    const second = parse([changed]);
    expect(first).toEqual(second);
    if (first.kind !== 'valid') throw new Error('Invalid fixture');
    expect(Object.keys(first.records[0]!.facts)).toHaveLength(18);
    expect(JSON.stringify(first)).not.toContain('Excluded');
  });
  it('content hashing is independent of property and input row order', () => {
    const forward = parse(fixture.rows),
      backward = parse([...fixture.rows].reverse());
    expect(forward).toEqual(backward);
    if (forward.kind !== 'valid') throw new Error('Invalid fixture');
    const facts = forward.records[0]!.facts;
    const reversed = Object.fromEntries(Object.entries(facts).reverse()) as typeof facts;
    expect(eOndirisContentHash(facts)).toBe(eOndirisContentHash(reversed));
    expect(eOndirisScopeHash(forward.records)).toBe(eOndirisScopeHash([...forward.records].reverse()));
  });
  it('equivalent decimal and outer whitespace produce the same normalized version', () => {
    const changed = row();
    changed.dvc_percent = '030.50';
    changed.product_name = `  ${String(changed.product_name)}  `;
    expect(parse([changed])).toEqual(parse([row()]));
  });
  it('retained fact changes create another hash without changing registry identity', () => {
    const changed = row();
    changed.production_capacity = '1 400 tonnes / year (source unit)';
    const before = parse([row()]),
      after = parse([changed]);
    if (before.kind !== 'valid' || after.kind !== 'valid') throw new Error('Invalid fixture');
    expect(after.records[0]!.contentHash).not.toBe(before.records[0]!.contentHash);
    expect(after.records[0]!.facts.registrationNumber).toBe(before.records[0]!.facts.registrationNumber);
  });
  it('collapses exact duplicates; a conflicting key skips every row of that key, not the BIN (06.12.2026)', () => {
    const exact = parse([row(), row()]);
    expect(exact).toMatchObject({ kind: 'valid', skipped: [], cleared: [] });
    expect(exact.kind === 'valid' && exact.records.length).toBe(1);
    const changed = row();
    changed.is_active = false;
    const mixed = parse([row(), fixture.rows[1], changed, row()]);
    expect(mixed).toMatchObject({
      kind: 'valid',
      records: [{ facts: { registrationNumber: '000028' } }],
      skipped: [
        { row: 0, field: 'registration_number', code: 'conflicting_registration' },
        { row: 2, field: 'registration_number', code: 'conflicting_registration' },
        { row: 3, field: 'registration_number', code: 'conflicting_registration' },
      ],
    });
    // Only the conflicting key: no usable row, so the BIN is quarantined.
    expect(parse([row(), changed])).toMatchObject({
      kind: 'quarantined',
      issues: [
        { row: 0, code: 'conflicting_registration' },
        { row: 1, code: 'conflicting_registration' },
      ],
    });
  });
  it.each([
    [10, 'string_required'],
    ['', 'identifier_missing'],
    ['00000000001', 'identifier_format'],
    ['000000000011', 'bin_check_digit'],
    ['000 000000010', 'identifier_format'],
    ['000000000000', 'scope_mismatch'],
  ])('a row with BIN %j quarantines the whole response (%s), even beside valid rows', (value, code) => {
    const raw = row();
    raw.bin_iin = value;
    const result = parse([fixture.rows[1], raw]);
    expect(result).toEqual({
      kind: 'quarantined',
      issues: [expect.objectContaining({ row: 1, field: 'bin_iin', code })],
    });
    expect(JSON.stringify(result)).not.toContain('Synthetic Local Factory');
  });
  it.each([
    [27, 'string_required', undefined],
    [null, 'identifier_missing', undefined],
    ['', 'identifier_missing', undefined],
    [' - ', 'identifier_missing', undefined],
    ['27@A', 'identifier_format', '9@A'],
    ['KZ_0001', 'identifier_format', 'A_9'],
    ['1'.repeat(65), 'identifier_format', '9'],
  ])('a row with registration number %j is skipped (%s); the other records are accepted', (value, code, shape) => {
    const raw = row();
    raw.registration_number = value;
    const result = parse([fixture.rows[1], raw]);
    expect(result).toEqual({
      kind: 'valid',
      records: [expect.objectContaining({ facts: expect.objectContaining({ registrationNumber: '000028' }) })],
      skipped: [{ row: 1, field: 'registration_number', code, ...(shape === undefined ? {} : { shape }) }],
      cleared: [],
    });
    expect(JSON.stringify(result.kind === 'valid' && result.skipped)).not.toMatch(/27@|KZ|111/);
    // A response of such rows only is quarantined.
    expect(parse([raw])).toMatchObject({
      kind: 'quarantined',
      issues: [{ row: 0, field: 'registration_number', code }],
    });
  });
  it.each([
    ['000027', '000027'],
    ['KZ-0001/23', 'KZ-0001/23'],
    ['ҚР 05/№7', 'ҚР 05/№7'],
    ['  АБ \t  12.3 ', 'АБ 12.3'],
    ['ӘҒҚҢӨҰҮҺІ-1', 'ӘҒҚҢӨҰҮҺІ-1'],
  ])('accepts registration number %j as %j (letters, digits, -./№, inner spaces collapsed)', (value, stored) => {
    const raw = row();
    raw.registration_number = value;
    expect(parse([raw])).toMatchObject({
      kind: 'valid',
      records: [{ facts: { registrationNumber: stored } }],
      skipped: [],
    });
  });
  it.each([
    ['tnved_code_10', 'tnVedCode', 101000000, 'string_required', undefined],
    ['tnved_code_10', 'tnVedCode', '010100000', 'identifier_format', '9'],
    ['tnved_code_10', 'tnVedCode', '0101.00 00', 'identifier_format', '9.9 9'],
    ['kpved_code', 'kpvedCode', 1100, 'string_required', undefined],
    ['product_name', 'productName', 7, 'string_required', undefined],
    ['is_active', 'active', 'true', 'boolean_required', undefined],
    ['dvc_percent', 'inCountryValueShare', '1.234', 'decimal_format', undefined],
    ['dvc_percent', 'inCountryValueShare', '100.01', 'percentage_range', undefined],
    ['dvc_percent', 'inCountryValueShare', '-1', 'decimal_format', undefined],
    ['dvc_percent', 'inCountryValueShare', 'NaN', 'decimal_format', undefined],
    ['dvc_percent', 'inCountryValueShare', '1e2', 'decimal_format', undefined],
    ['dvc_percent', 'inCountryValueShare', '30,5', 'decimal_format', undefined],
    ['dvc_percent', 'inCountryValueShare', 30.5, 'string_required', undefined],
    ['registry_inclusion_date', 'includedOn', '2026-02-30', 'date_format', undefined],
    ['registry_inclusion_date', 'includedOn', '12.11.2026', 'date_format', undefined],
    ['registry_inclusion_date', 'includedOn', '2026-13-01', 'date_format', undefined],
  ])('a bad optional %s is emptied, not coerced; the row is kept (07.12.2026)', (field, fact, value, code, shape) => {
    const raw = row();
    raw[field] = value;
    const result = parse([raw]);
    expect(result).toMatchObject({
      kind: 'valid',
      skipped: [],
      cleared: [{ row: 0, field, code, ...(shape === undefined ? {} : { shape }) }],
    });
    if (result.kind !== 'valid') throw new Error('expected a kept row');
    expect(result.cleared).toHaveLength(1);
    const facts = result.records[0]!.facts;
    expect(facts[fact as keyof typeof facts]).toBeNull();
    expect(facts.registrationNumber).toBe('000027');
    expect(result.records[0]!.contentHash).toBe(eOndirisContentHash(facts));
    expect(JSON.stringify(result.cleared)).not.toContain(String(value));
  });
  it('a bad hidden_at leaves the active state unknown, never active', () => {
    const raw = row();
    raw.hidden_at = 1;
    const result = parse([raw]);
    expect(result).toMatchObject({ kind: 'valid', cleared: [{ field: 'hidden_at', code: 'string_required' }] });
    expect(result.kind === 'valid' && result.records[0]!.facts.active).toBeNull();
  });
  it('mixed response: good rows accepted, bad rows skipped, reasons counted by code and shape only', () => {
    const rows = [
      fixture.rows[1],
      { ...row(), registration_number: 'АБ/12 (private)' },
      { ...row(), registration_number: '' },
      { ...row(), registration_number: '000029', tnved_code_10: 'abc' },
      'not a row',
      { ...row(), registration_number: '000030', dvc_percent: '1,5' },
    ];
    const result = parse(rows);
    if (result.kind !== 'valid') throw new Error('expected accepted rows');
    expect(result.records.map((r) => r.facts.registrationNumber)).toEqual(['000028', '000029', '000030']);
    expect(summarizeEOndirisIssues(result.skipped)).toEqual({
      rows: 3,
      reasons: {
        'registration_number/identifier_format:A/9 (A)': 1,
        'registration_number/identifier_missing': 1,
        'data/object_required': 1,
      },
    });
    expect(summarizeEOndirisIssues(result.cleared)).toEqual({
      rows: 2,
      reasons: { 'tnved_code_10/identifier_format:A': 1, 'dvc_percent/decimal_format': 1 },
    });
    expect(JSON.stringify(result.skipped) + JSON.stringify(result.cleared)).not.toMatch(/private|АБ|abc|1,5/);
  });
  it('a record that lost its TN VED or name never becomes a second line for the same registration product', () => {
    const lost = { ...row(), tnved_code_10: 'bad' };
    // Alone it is kept with an empty TN VED and marked, so ingestion can keep a current record of that product.
    expect(parse([lost])).toMatchObject({
      kind: 'valid',
      records: [{ facts: { registrationNumber: '000027', tnVedCode: null }, clearedKey: ['tnved_code_10'] }],
    });
    // Beside the same registration and name with a valid TN VED it is skipped as a conflict of that key.
    expect(parse([row(), lost])).toMatchObject({
      kind: 'valid',
      records: [{ facts: { tnVedCode: '0101000000' } }],
      skipped: [{ row: 1, field: 'registration_number', code: 'conflicting_registration' }],
    });
    // A lost name matches any product of the registration with the same TN VED.
    expect(parse([row(), { ...row(), product_name: 5 }])).toMatchObject({
      kind: 'valid',
      records: [{ facts: { productName: 'Синтетическая деталь' } }],
      skipped: [{ row: 1, code: 'conflicting_registration' }],
    });
    // Another registration is not the same product.
    const other = parse([row(), { ...lost, registration_number: '000099' }]);
    expect(other.kind === 'valid' && other.records).toHaveLength(2);
  });
  it('keeps genuine empty keys in either source order, and never invents a partial sibling for a conflicting complete key', () => {
    const complete = row(),
      empty = { ...complete, tnved_code_10: null },
      malformed = { ...complete, tnved_code_10: '?' };
    const read = (rows: unknown[]) => {
      const result = parse(rows);
      if (result.kind !== 'valid') throw Error('Unexpected quarantine');
      return result;
    };
    const first = read([complete, empty, malformed]),
      reversed = read([malformed, empty, complete]);
    expect(reversed.records).toEqual(first.records);
    expect(first.records).toHaveLength(2);
    expect(first.records.every((record) => !record.clearedKey)).toBe(true);
    const good = { ...complete, registration_number: 'GOOD' };
    const conflict = read([good, complete, { ...complete, production_capacity: 'conflicting capacity' }, malformed]);
    expect(conflict.records.map((record) => record.facts.registrationNumber)).toEqual(['GOOD']);
    expect(conflict.skipped.map((issue) => issue.row)).toEqual([1, 2, 3]);
  });

  it('retains valid rows and other fields when a transport string cannot be represented in PostgreSQL text', () => {
    for (const fieldValue of ['bad\u0000value', 'broken\ud800']) {
      const result = parse([
        row(),
        { ...row(), registration_number: 'NEW', production_address: fieldValue, product_name: 'Synthetic 🧰' },
      ]);
      if (result.kind !== 'valid') throw Error('Unexpected quarantine');
      expect(result.records).toHaveLength(2);
      expect(result.records.find((record) => record.facts.registrationNumber === 'NEW')?.facts).toMatchObject({
        productionAddress: null,
        productName: 'Synthetic 🧰',
      });
      expect(result.cleared).toEqual([{ row: 1, field: 'production_address', code: 'text_format' }]);
    }
  });

  it('derives exclusion only from a real calendar date; a dash is absent and an invalid timestamp is unknown', () => {
    for (const [value, active, cleared] of [
      [' - ', true, false],
      ['2026-02-30T12:00:00Z', null, true],
      ['not a date', null, true],
      ['2026-12-02T24:70:00Z', null, true],
      ['2026-12-02T17:30:00.123456+05:00', false, false],
    ] as const) {
      const result = parse([{ ...row(), is_active: true, hidden_at: value }]);
      if (result.kind !== 'valid') throw Error('Unexpected quarantine');
      expect(result.records[0]!.facts.active).toBe(active);
      expect(result.cleared).toEqual(cleared ? [{ row: 0, field: 'hidden_at', code: 'date_format' }] : []);
    }
  });
  it('value shape: letter runs are A, digit runs are 9, control characters ?, at most 20 characters, idempotent', () => {
    expect(eOndirisValueShape('KZ-0001/23')).toBe('A-9/9');
    expect(eOndirisValueShape('ҚР05№7')).toBe('A9№9');
    expect(eOndirisValueShape('a\nb')).toBe('A?A');
    expect(eOndirisValueShape('1-'.repeat(30))).toHaveLength(20);
    for (const value of ['KZ-0001/23', 'ҚР 05/№7', 'x@y.z', '1-'.repeat(30)])
      expect(eOndirisValueShape(eOndirisValueShape(value))).toBe(eOndirisValueShape(value));
  });
  it.each(['0', '0.00', '100', '100.00'])('accepts bounded percentage %s', (value) => {
    const raw = row();
    raw.dvc_percent = value;
    expect(parse([raw]).kind).toBe('valid');
  });
  it('accepts nullable source facts without fabricating a product name, date, status, or code', () => {
    const result = parse([{ bin_iin: fixture.metadata.bin, registration_number: '01' }]);
    expect(result.kind).toBe('valid');
    if (result.kind !== 'valid') throw new Error('Invalid fixture');
    expect(result.records[0]!.facts).toMatchObject({
      productName: null,
      tnVedCode: null,
      active: null,
      includedOn: null,
    });
  });
  it('rejects a non-array or oversized capture instead of allocating per-row work', () => {
    expect(parse({})).toMatchObject({ kind: 'quarantined', issues: [{ code: 'rows_required' }] });
    expect(parseEOndirisRows(new Array(2), fixture.metadata.bin, 1)).toMatchObject({
      kind: 'quarantined',
      issues: [{ code: 'capture_too_large' }],
    });
    expect(parse(new Array(1))).toMatchObject({ kind: 'quarantined', issues: [{ code: 'object_required' }] });
  });
});

describe('e-Ondiris connector capture contract', () => {
  it('retains approved connector observation metadata across retries', () => {
    const a = validateEOndirisCapture(fixture.rows, fixture.metadata);
    const b = validateEOndirisCapture(fixture.rows, fixture.metadata);
    expect(a).toEqual(b);
    expect(a).toMatchObject({
      kind: 'received',
      capture: { observedAt: new Date(fixture.metadata.observedAt), provenance: 'synthetic' },
    });
  });
  it('rejects page/per-row capture metadata rather than replacing the whole-BIN watermark', () => {
    expect(() => validateEOndirisCapture(fixture.rows, { ...fixture.metadata, coverage: 'one_page' as never })).toThrow(
      'Incomplete',
    );
  });
  it('groups nonadjacent registrations for the same BIN before accepting any scope', () => {
    const rows = [fixture.rows[0], { ...fixture.rows[0], bin_iin: '000000000000' }, fixture.rows[1]];
    const result = validateEOndirisFeed(rows, { ...fixture.metadata, coverage: 'all_observed_feed_rows' });
    expect(result.kind).toBe('received');
    if (result.kind !== 'received') throw new Error('Invalid feed fixture');
    expect(result.captures.map((r) => [r.bin, r.records.length])).toEqual([
      ['000000000000', 1],
      ['000000000010', 2],
    ]);
  });
  it('quarantines a malformed feed with original row indexes and exposes no partially accepted BIN scopes', () => {
    const rows = [
      fixture.rows[0],
      { ...fixture.rows[0], bin_iin: 10 },
      { ...fixture.rows[1], bin_iin: '000000000011' },
    ];
    const result = validateEOndirisFeed(rows, { ...fixture.metadata, coverage: 'all_observed_feed_rows' });
    expect(result).toMatchObject({
      kind: 'quarantined',
      issues: [
        { row: 1, field: 'bin_iin', code: 'string_required' },
        { row: 2, field: 'bin_iin', code: 'bin_check_digit' },
      ],
    });
    expect(result).not.toHaveProperty('captures');
  });
  it('a feed BIN keeps its good rows and lists skipped/emptied ones (06.12.2026)', () => {
    const rows = [
      fixture.rows[0],
      { ...fixture.rows[1], registration_number: null },
      { ...fixture.rows[1], tnved_code_10: 1 },
    ];
    const result = validateEOndirisFeed(rows, { ...fixture.metadata, coverage: 'all_observed_feed_rows' });
    expect(result).toMatchObject({
      kind: 'received',
      captures: [
        {
          records: [
            { facts: { registrationNumber: '000027' } },
            { facts: { registrationNumber: '000028', tnVedCode: null } },
          ],
          skipped: [{ row: 1, field: 'registration_number', code: 'identifier_missing' }],
          cleared: [{ row: 2, field: 'tnved_code_10', code: 'string_required' }],
        },
      ],
    });
  });
  it.each(['2026-02-30T10:30:00.000Z', '2026-11-14', '2026-11-14T10:30:00+06:00', 'not-a-time'])(
    'rejects unapproved/noncanonical observation time %s',
    (observedAt) => {
      expect(() => validateEOndirisCapture(fixture.rows, { ...fixture.metadata, observedAt })).toThrow(
        'observation time',
      );
    },
  );
  it('returns unavailable explicitly without a finding, empty-success scope or fabricated watermark', async () => {
    expect(await new UnconfiguredEOndirisConnector().pull('000000000010')).toEqual({
      kind: 'unavailable',
      reason: 'access_not_configured',
    });
    expect(await new RecordedEOndirisConnector(async () => null).pull('000000000010')).toEqual({
      kind: 'unavailable',
      reason: 'no_response',
    });
  });
  it('loads and validates a recorded response without a network request', async () => {
    const connector = new RecordedEOndirisConnector(async () => ({ rows: fixture.rows, metadata: fixture.metadata }));
    expect(await connector.pull(fixture.metadata.bin)).toMatchObject({ kind: 'received' });
    const controller = new AbortController();
    controller.abort();
    expect(await connector.pull(fixture.metadata.bin, controller.signal)).toMatchObject({ kind: 'unavailable' });
  });
});
