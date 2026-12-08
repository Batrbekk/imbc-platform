import { describe, expect, it } from 'vitest';
import {
  normalizedDiligenceReceipt,
  replayDiligenceSourceEvaluation,
  unavailableDiligenceReceipt,
} from '../src/modules/due-diligence/source-receipt.js';
import {
  ADATA_DILIGENCE_SCHEMA_SHA256,
  PREVIOUS_ADATA_DILIGENCE_SCHEMA_SHA256, PRE_ADDRESS_ADATA_SCHEMA_SHA256, PRE_ADDRESS_PROTOTYPE_SHA256,
  parseAdataDiligenceJson,
} from '../src/modules/due-diligence/adata-normalizer.js';
import { evaluateLegacyAdataDiligence, evaluateReceivedDiligence } from '../src/modules/due-diligence/scoring.js';

const options = { bin: '000000000000', companyName: 'Synthetic company', isTestData: true };
const basic = { biin: options.bin };
describe('Normalized immutable DD packet', () => {
  it.each([{}, { basic: null, founders: null, kzCoContact: null }, { basic }, { basic, riskFactor: { company: { bankrupt: null } } }])('retains unknown/no-answer without an automatic replacement', data => {
    const receipt = normalizedDiligenceReceipt(data, options);
    expect(receipt).toMatchObject({ state: 'no_answer', automaticResult: null, isTestData: true });
  });
  it('distinguishes explicit false from a finding and stores only allowlisted normalized evidence', () => {
    const data = { basic: { ...basic, director_iin: 'synthetic-private' }, riskFactor: { company: { bankrupt: false } }, court_cases: [{ name: 'synthetic-private' }], contacts: { loginEmail: 'synthetic-private' } };
    expect(normalizedDiligenceReceipt(data, options)).toMatchObject({ state: 'received', automaticResult: 'green', evidence: [{ kind: 'boolean', value: false }] });
    expect(normalizedDiligenceReceipt({ ...data, riskFactor: { company: { bankrupt: true } } }, options)).toMatchObject({ state: 'received', automaticResult: 'red' });
    expect(JSON.stringify(normalizedDiligenceReceipt(data, options))).not.toContain('synthetic-private');
  });
  it('quarantines malformed normalized checks independently of valid Main identity', () => {
    const data = { basic: { ...basic, name_ru: 'Synthetic legal company' }, riskFactor: { company: { bankrupt: 'synthetic-private' } } };
    const receipt = normalizedDiligenceReceipt(data, options);
    expect(receipt).toMatchObject({ state: 'malformed', evidence: [], automaticResult: null });
    expect(JSON.stringify(receipt)).not.toContain('synthetic-private');
  });
  it('preserves the adapter numeric boundary through scoring and the immutable packet', () => {
    const number = '9'.repeat(10_000);
    const data = parseAdataDiligenceJson(`{"basic":{"biin":"${options.bin}"},"litigation":{"total_civil_count":${number},"total_criminal_count":${number},"total_administrative_count":${number},"total_appk_count":${number}}}`);
    const receipt = normalizedDiligenceReceipt(data, options);
    expect(receipt).toMatchObject({ state: 'received', automaticResult: 'amber' });
    expect(receipt.evidence[0]).toMatchObject({ civil: number, criminal: number, administrative: number, appk: number });
    const scientific = parseAdataDiligenceJson(`{"basic":{"biin":"${options.bin}"},"contract":{"total_count":1,"total_sum":${'9'.repeat(9994)}e1000}}`);
    expect(normalizedDiligenceReceipt(scientific, options)).toMatchObject({ state: 'received', automaticResult: 'amber' });
  });
  it('keeps incomplete court zero out of an automatic replacement while retaining exact normalized counts', () => {
    const data = { basic, litigation: { total_civil_count: '000', total_criminal_count: null } };
    expect(normalizedDiligenceReceipt(data, options)).toMatchObject({
      state: 'no_answer',
      automaticResult: null,
      evidence: [{ kind: 'court_counts', civil: '000', criminal: null, administrative: null, appk: null }],
    });
    expect(normalizedDiligenceReceipt({ ...data, litigation: { ...data.litigation, total_appk_count: '1' } }, options))
      .toMatchObject({ state: 'received', automaticResult: 'amber' });
  });
  it('stores and replays the annual rate76 total under the pinned source schema', () => {
    const data = parseAdataDiligenceJson(`{"basic":{"biin":"${options.bin}"},"taxDeductions":{"details":[{"year":2025,"amount":0},{"year":2026,"amount":0.00}]}}`);
    const receipt = normalizedDiligenceReceipt(data, options);
    expect(receipt).toMatchObject({ state: 'received', automaticResult: 'red', schemaSha256: ADATA_DILIGENCE_SCHEMA_SHA256 });
    expect(receipt.evidence).toMatchObject([
      { kind: 'tax_payment', year: 2025, total: '0', tax: null, payroll: null },
      { kind: 'tax_payment', year: 2026, total: '0.00', tax: null, payroll: null },
    ]);
    const stored = evaluateReceivedDiligence(receipt.evidence);
    expect(replayDiligenceSourceEvaluation(receipt.schemaSha256, receipt.evidence, stored)).toEqual({ evaluation: stored, reclassified: false });
  });

  describe('replaying the pinned legacy rate-76 receipt', () => {
    const context = { group: 'company_enterprise', subjectIndex: 0, subjectName: options.companyName, sourceOrder: 0 } as const;
    const invoiceRestriction = { ...context, catalogId: 'company_enterprise.14', checkName: 'Electronic invoices suspended', kind: 'boolean', value: true } as const;
    const nullRestriction = { ...context, catalogId: 'company_enterprise.14', checkName: 'Electronic invoices suspended', kind: 'no_answer' } as const;
    const unknownPeriod = { ...context, catalogId: 'company_enterprise.02', checkName: 'On the list of complex on-site customs inspections for the period Adata names — first half of the source current year', period: 'first half of the source current year', kind: 'boolean', value: false } as const;
    const partialCourts = { ...context, catalogId: 'company_enterprise.36', checkName: 'Participation in court cases', kind: 'court_counts', civil: '000', criminal: null, administrative: null, appk: '0' } as const;
    const bankruptcy = { ...context, catalogId: 'company_enterprise.08', checkName: 'Bankrupt', kind: 'boolean', value: true } as const;
    const massAddress = { ...context, catalogId: 'company_enterprise.01', checkName: 'Mass registration address', kind: 'count', value: '5' } as const;
    const legacy = PREVIOUS_ADATA_DILIGENCE_SCHEMA_SHA256;

    it.each([PRE_ADDRESS_ADATA_SCHEMA_SHA256, PRE_ADDRESS_PROTOTYPE_SHA256])('replays a sealed address-only receipt without rewriting it', sha => {
      const stored = evaluateLegacyAdataDiligence([massAddress]);
      const result = replayDiligenceSourceEvaluation(sha, [massAddress], stored);
      expect(stored.automaticResult).toBe('amber');
      expect(result).toMatchObject({ reclassified: true, evaluation: {automaticResult:'green', checks:[{attention:true,mark:'shown_only'}]} });
    });

    it.each([
      [bankruptcy, 'red', 'finding'],
      [massAddress, 'green', 'shown_only'],
    ])('keeps valid adverse evidence when other rows must be downgraded or omitted', (adverse, automaticResult, mark) => {
      const evidence = Object.freeze([unknownPeriod, adverse, nullRestriction, partialCourts]);
      const stored = evaluateLegacyAdataDiligence(evidence);
      const original = structuredClone(stored);
      const replay = replayDiligenceSourceEvaluation(legacy, evidence, stored);
      expect(replay).toMatchObject({ reclassified: true, evaluation: { automaticResult } });
      expect(replay.evaluation!.checks.find(row => row.catalogId === adverse.catalogId)).toMatchObject({ mark });
      expect(replay.evaluation!.checks.find(row => row.catalogId === 'company_enterprise.02')).toMatchObject({
        checkName: expect.stringContaining('first half (year unconfirmed)'), mark: 'no_answer',
      });
      expect(replay.evaluation!.checks.find(row => row.catalogId === 'company_enterprise.36')?.mark).toBe('no_answer');
      expect(replay.evaluation!.checks.some(row => row.catalogId === 'company_enterprise.14')).toBe(false);
      expect(stored).toEqual(original);
      expect(stored.checks.find(row => row.catalogId === 'company_enterprise.36')?.mark).toBe('clear');
    });

    it('does not supply an automatic result from invalid-only evidence', () => {
      const evidence = [unknownPeriod, invoiceRestriction, partialCourts];
      const stored = evaluateLegacyAdataDiligence(evidence);
      expect(stored.automaticResult).toBe('red');
      expect(replayDiligenceSourceEvaluation(legacy, evidence, stored)).toEqual({ evaluation: null, reclassified: true });
    });

    it('retains legacy positive and null inspection flags with corrected half-year labels', () => {
      const evidence = [
        { ...unknownPeriod, value: true },
        { ...context, catalogId: 'company_enterprise.03', checkName: 'On the list of preventive control and supervision for the period Adata names — second half of the source current year', period: 'second half of the source current year', kind: 'no_answer' } as const,
      ];
      const replay = replayDiligenceSourceEvaluation(legacy, evidence, evaluateLegacyAdataDiligence(evidence));
      expect(replay).toMatchObject({
        reclassified: true,
        evaluation: { automaticResult: 'red', checks: [
          { checkName: expect.stringContaining('first half (year unconfirmed)'), mark: 'finding' },
          { checkName: expect.stringContaining('second half (year unconfirmed)'), mark: 'no_answer' },
        ] },
      });
    });

    it('verifies the original evaluation before correction and never replays a different version as legacy', () => {
      const evidence = [partialCourts, bankruptcy];
      const old = evaluateLegacyAdataDiligence(evidence);
      const current = evaluateReceivedDiligence(evidence);
      expect(() => replayDiligenceSourceEvaluation(legacy, evidence, current)).toThrow('Stored diligence evaluation mismatch');
      expect(() => replayDiligenceSourceEvaluation(ADATA_DILIGENCE_SCHEMA_SHA256, evidence, old)).toThrow('Stored diligence evaluation mismatch');
      expect(replayDiligenceSourceEvaluation(ADATA_DILIGENCE_SCHEMA_SHA256, evidence, current))
        .toEqual({ evaluation: current, reclassified: false });
      expect(() => replayDiligenceSourceEvaluation('f'.repeat(64), evidence, current))
        .toThrow('Unknown diligence source schema');
    });
  });

  it('keeps all unavailable/module/config/quota failures distinct with explicit test provenance', () => {
    for (const state of ['unavailable', 'modules_not_connected', 'not_configured', 'quota_exhausted', 'malformed'] as const) {
      expect(unavailableDiligenceReceipt(state, false)).toMatchObject({ state, evidence: [], automaticResult: null, isTestData: false });
    }
    expect(() => unavailableDiligenceReceipt('unavailable', undefined as unknown as boolean)).toThrow('invalid_context');
  });
});
