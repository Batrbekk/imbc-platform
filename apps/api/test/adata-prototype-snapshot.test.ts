import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { computeBinCheckDigit } from '@imbc/contracts';
import { adataSnapshotCli } from '../src/adata-snapshot-cli.js';
import { normalizeForComparison, reconciliationCsv, type ReconciliationRow } from '../src/modules/adata/prototype-snapshot-loader.js';
import { parsePrototypeSnapshot, PROTOTYPE_SNAPSHOT_SOURCE } from '../src/modules/adata/prototype-snapshot.js';
import {
  ADATA_DILIGENCE_SCHEMA_SHA256,
  ADATA_PROTOTYPE_SNAPSHOT_SCHEMA,
  ADATA_PROTOTYPE_SNAPSHOT_SCHEMA_SHA256,
} from '../src/modules/due-diligence/adata-normalizer.js';
import { evaluateReceivedDiligence } from '../src/modules/due-diligence/scoring.js';
import { replayDiligenceSourceEvaluation } from '../src/modules/due-diligence/source-receipt.js';
import { normalizeAdataMain } from '../src/modules/profiles/main-source-materializer.js';
import { SYNTHETIC_NAMES, syntheticReport, syntheticSnapshot } from './support/prototype-snapshot.js';

const bin = (seed: number) => {
  for (let i = seed; ; i++) {
    const first = String(i).padStart(11, '0');
    const digit = computeBinCheckDigit(first);
    if (digit !== null) return first + digit;
  }
};

// IMBC-07, IMBC-10, MAN-06/07: the analyst's snapshot of 27.11.2026 parses without a network or a database.
describe('снимок Adata 27.11.2026 в формате прототипа', () => {
  const A = bin(1_234_500), B = bin(2_345_600);

  it('builds the worker Main subset and a received IMBC-10 receipt from exactly what the report holds', () => {
    const { reports, stats } = parsePrototypeSnapshot(gzipSync(JSON.stringify(syntheticSnapshot([syntheticReport(A)]))));
    expect(stats.errors).toEqual({});
    expect(reports).toHaveLength(1);
    const [report] = reports;
    expect(report!.main).toEqual({
      basic: {
        biin: A, name_ru: SYNTHETIC_NAMES.company(9), name_kz: null, legal_form: 'Товарищество с ограниченной ответственностью',
        legal_address: SYNTHETIC_NAMES.address, legal_address_kz: null, fullname_director: SYNTHETIC_NAMES.director,
        date_registration: '2010-05-12', oked: null, okeds: [{ i: '25110', name_ru: null }], secondary_okeds: [],
      },
      founders: { founders_dtl: [{ name: SYNTHETIC_NAMES.founder }] },
      // No contact is invented: kzCoContact is not in the prototype report.
      kzCoContact: { phones: [], emails: [] },
    });
    expect(normalizeAdataMain(report!.main, A).legal).toMatchObject({ legalName: SYNTHETIC_NAMES.company(9), stateRegisteredOn: '2010-05-12', oked: [{ code: '25110', name: null }] });
    expect(report!.prefill.map((r) => r.field).sort()).toEqual(
      ['activity', 'director_full_name', 'legal_address', 'legal_form', 'legal_name', 'shareholders', 'state_registered_on'],
    );
    expect(report!.receipt).toMatchObject({ state: 'received', schemaSha256: ADATA_PROTOTYPE_SNAPSHOT_SCHEMA_SHA256, isTestData: false });
    const evaluation = evaluateReceivedDiligence(report!.receipt.evidence);
    expect(report!.receipt.automaticResult).toBe(evaluation.automaticResult);
    expect(evaluation.automaticResult).toBe('red');
    const byName = (group: string, name: string) => report!.receipt.evidence.find((l) => l.group === group && l.checkName === name);
    expect(byName('company_enterprise', 'Mass registration address')).toMatchObject({ kind: 'count', value: '3', catalogId: 'company_enterprise.01' });
    expect(byName('company_enterprise', 'Supervisory measures and sanctions applied')).toMatchObject({ kind: 'boolean', value: true, recordedValue: '2' });
    expect(byName('company_enterprise', 'Removed from the stat.gov register')).toMatchObject({ kind: 'boolean', value: true, recordedValue: '12-05-2019' });
    expect(byName('company_enterprise', 'Participation in court cases')).toMatchObject({ kind: 'court_counts', civil: '1', administrative: '2' });
    expect(byName('company_finance', 'Tax and customs arrears')).toMatchObject({ kind: 'boolean', value: true, recordedValue: '1250.5' });
    expect(byName('company_finance', 'Taxpayer risk degree')).toMatchObject({ kind: 'risk_degree', value: 'medium', catalogId: null });
    // A register entry name is not carried into our value.
    expect(byName('company_procurement', 'Register of Samruk-Kazyna producers')).toEqual(expect.objectContaining({ kind: 'boolean', value: true }));
    expect(JSON.stringify(report!.receipt.evidence)).not.toContain(SYNTHETIC_NAMES.register);
    expect(byName('founder', 'Participation in court cases')).toMatchObject({ subjectIndex: 0, subjectName: SYNTHETIC_NAMES.founder, appk: null });
    expect(byName('beneficiary', 'Temporary ban on leaving Kazakhstan')).toMatchObject({ subjectIndex: 0, catalogId: 'founder.08' });
    expect(byName('company_tax', 'Tax payments — 2024')).toMatchObject({ tax: '100.25', payroll: '50', total: '150.25' });
    expect(byName('company_tax', 'Tax regime')).toMatchObject({ kind: 'tax_regime' });
    // Unavailable rows and the unidentified founder placeholder are absent, as an absent module is for the worker.
    expect(report!.receipt.evidence.some((l) => l.subjectName === 'Founder not identified')).toBe(false);
    expect(byName('company_procurement', 'Concluded contracts')).toBeUndefined();
    // Only the prototype's «medium = finding» differs from IMBC-14 «medium = shown-only with attention».
    expect(stats.markDifferences).toEqual({ 'risk_degree:medium': 1 });
    expect(stats.notLoaded).toMatchObject({ sanctionsNameSearch: 1, contractStatusActivity: 1, contractStatusActivityPositive: 1 });
    expect(PROTOTYPE_SNAPSHOT_SOURCE).toBe('adata.prototypeSnapshot.2026-11-27');
  });

  it('pins its own source schema, and DD replay scores it with the current rules', () => {
    expect(createHash('sha256').update(ADATA_PROTOTYPE_SNAPSHOT_SCHEMA).digest('hex')).toBe(ADATA_PROTOTYPE_SNAPSHOT_SCHEMA_SHA256);
    expect(ADATA_PROTOTYPE_SNAPSHOT_SCHEMA_SHA256).not.toBe(ADATA_DILIGENCE_SCHEMA_SHA256);
    const [report] = parsePrototypeSnapshot(syntheticSnapshot([syntheticReport(A)])).reports;
    const stored = evaluateReceivedDiligence(report!.receipt.evidence);
    expect(replayDiligenceSourceEvaluation(ADATA_PROTOTYPE_SNAPSHOT_SCHEMA_SHA256, report!.receipt.evidence, stored))
      .toEqual({ evaluation: stored, reclassified: false });
    expect(() => replayDiligenceSourceEvaluation('f'.repeat(64), report!.receipt.evidence, stored)).toThrow('Unknown diligence source schema');
  });

  it('rejects a whole report on any unrecognized row and reports only reason codes and numbers', () => {
    const bad = syntheticReport(B);
    bad.report.groups.director[1]!.detail = 'Something else entirely';
    const wrongTitle = syntheticReport(bin(3_456_700));
    wrongTitle.report.groups.Enterprise[3]!.title = 'Inactive enterprise';
    const placeholder = syntheticReport(bin(4_567_800));
    placeholder.report.groups['founder-unknown'][0] = { ...placeholder.report.groups['founder-unknown'][0]!, mark: 'clear', level: 'clear', detail: 'No' };
    const invalidBin = syntheticReport('123456789012');
    const { reports, stats } = parsePrototypeSnapshot(syntheticSnapshot([syntheticReport(A), bad, wrongTitle, placeholder, invalidBin]));
    expect(reports.map((r) => r.bin)).toEqual([A]);
    expect(stats.errors).toEqual({ unrecognized_detail: 1, title_mismatch: 1, placeholder_subject_answered: 1, invalid_bin: 1 });
    // Counters of a rejected report are rolled back.
    expect(stats.statuses).toEqual({ critical: 1 });
    const text = JSON.stringify(stats);
    for (const name of SYNTHETIC_NAMES.all()) expect(text).not.toContain(name);
    expect(text).not.toContain(B);
    expect(parsePrototypeSnapshot(Buffer.from('not json')).stats.errors).toEqual({ unreadable_snapshot: 1 });
    expect(parsePrototypeSnapshot({ reports: {} }).stats.errors).toEqual({ invalid_snapshot_shape: 1 });
  });

  it('a mark that does not match its own detail is a parse error, not a guess', () => {
    const r = syntheticReport(A);
    r.report.groups.director[1] = { ...r.report.groups.director[1]!, detail: 'No' };
    expect(parsePrototypeSnapshot(syntheticSnapshot([r])).stats.errors).toEqual({ flag_mark_conflict: 1 });
    const c = syntheticReport(A);
    c.report.groups.Enterprise[0] = { ...c.report.groups.Enterprise[0]!, detail: '0 companies at this address' };
    expect(parsePrototypeSnapshot(syntheticSnapshot([c])).stats.errors).toEqual({ count_mark_conflict: 1 });
  });

  it('normalizes case, spaces and quotes for reconciliation and writes a guarded CSV for the analyst', () => {
    expect(normalizeForComparison('ТОО  «Синтетика  Тест»')).toBe(normalizeForComparison('тоо "синтетика тест"'));
    expect(normalizeForComparison('   ')).toBeNull();
    expect(normalizeForComparison('ТОО А')).not.toBe(normalizeForComparison('ТОО Б'));
    const field = (status: string, ours: string | null, adata: string | null) => ({ status, ours, adata }) as ReconciliationRow['fields']['name'];
    const csv = reconciliationCsv([{
      bin: A, scope: 'draft', snapshotStatus: 'critical',
      fields: {
        name: field('differs', 'А "Б"', '=HYPERLINK("x")'), director: field('empty_ours', null, 'Д'), legalAddress: field('match', 'x', 'x'),
        oked: field('match', '25110', '25110'), legalForm: field('empty_both', null, null), registered: field('empty_adata', '2010-01-01', null),
      },
    }]);
    expect(csv.startsWith('﻿"bin","scope","snapshot_status","name_status","name_ours","name_adata"')).toBe(true);
    expect(csv).toContain(`"${A}","draft","critical","differs","А ""Б""","'=HYPERLINK(""x"")"`);
  });

  it('the parse command needs no database and prints numbers only; load refuses a partial parse before any write', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adata-snapshot-unit-'));
    try {
      const file = join(dir, 'snapshot.json.gz');
      writeFileSync(file, gzipSync(JSON.stringify(syntheticSnapshot([syntheticReport(A), syntheticReport(B)]))));
      const previous = process.env.DATABASE_URL;
      delete process.env.DATABASE_URL;
      try {
        const out = JSON.stringify(await adataSnapshotCli(['parse', file]));
        expect(JSON.parse(out).parse).toMatchObject({ bins: 2, errorCount: 0, receipts: { received: 2 } });
        for (const value of [A, B, ...SYNTHETIC_NAMES.all()]) expect(out).not.toContain(value);
        const broken = syntheticReport(A);
        broken.report.groups.director[1]!.detail = '???';
        writeFileSync(file, JSON.stringify(syntheticSnapshot([broken])));
        await expect(adataSnapshotCli(['load', file, join(dir, 'out.csv')])).rejects.toThrow('Snapshot has parse errors; nothing written');
        await expect(adataSnapshotCli(['load', file])).rejects.toThrow('Expected:');
      } finally {
        if (previous !== undefined) process.env.DATABASE_URL = previous;
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
