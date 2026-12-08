import { normalizeAdataCompanyInfo } from '../src/modules/due-diligence/adata-normalizer.js';
// Owner 06.12.2026: the published Adata report is built from the source only (no typed values); IMBC-11, IMBC-14.
import { describe, expect, it } from 'vitest';
import { companyFacts, personnelChecks, sanitizeDiligenceReport } from '../src/modules/due-diligence/portal-diligence-projection.js';

const src = (evaluation: unknown, evidence: unknown = []) => ({
  id: '00000000-0000-4000-8000-000000000001',
  bin: '000000000001',
  companyName: 'Fixture',
  checkedAt: '2026-11-29',
  risk: 'amber',
  evidence,
  evaluation,
});

describe('portal diligence projection', () => {
  it('explains the AMPO pattern to staff without publishing personal checks or double-counting one source flag', () => {
    const options = {bin:'000000000001', companyName:'Example', isTestData:true};
    const basic = {biin:options.bin, fullname_director:'Private person'};
    const address = normalizeAdataCompanyInfo({basic, kzCoTrustworthyPlus:{mass_address:1}},options).evaluation!;
    expect(address).toMatchObject({automaticResult:'green',checks:[{attention:true,mark:'shown_only'}]});
    const {evaluation} = normalizeAdataCompanyInfo({basic, riskFactor:{head:{ban_leaving:true}},
      kzCoTrustworthyPlus:{mass_address:1,same_director_problem_company:true}},options);
    expect(evaluation?.automaticResult).toBe('red');
    const staff = personnelChecks(evaluation);
    expect(staff.map(x => [x.code.split(':')[0],x.mark])).toEqual([['director.03','finding'],['director.23','finding']]);
    expect(JSON.stringify(staff)).not.toContain('Private person');
    expect(sanitizeDiligenceReport(src(evaluation)).registries.map(r=>r.code)).toEqual(['company_enterprise.01']);
  });
  it('keeps the attention flag of a shown-only line and the worst mark of one catalogue line', () => {
    const r = sanitizeDiligenceReport(
      src({
        checks: [
          { catalogId: 'company_enterprise.01', group: 'company_enterprise', mark: 'shown_only', attention: true },
          { catalogId: 'company_procurement.01', group: 'company_procurement', mark: 'shown_only', attention: false },
          { catalogId: 'company_enterprise.02', group: 'company_enterprise', mark: 'clear', attention: false },
          { catalogId: 'company_enterprise.02', group: 'company_enterprise', mark: 'finding', attention: false },
        ],
      }),
    );
    expect(r.registries.map(({ code, mark, attention }) => [code, mark, attention])).toEqual([
      ['company_enterprise.01', 'shown_only', true],
      ['company_enterprise.02', 'finding', undefined],
      ['company_procurement.01', 'shown_only', false],
    ]);
    expect(r.overview).not.toHaveProperty('manualFields');
    expect(r).not.toHaveProperty('reliabilityIndex');
  });

  it('adds the director, founders, registration date and legal form only as Adata returned them', () => {
    const facts = companyFacts({
      legalName: 'Not forwarded',
      directorFullName: '  Director Name ',
      founders: ['Founder LLP', '', 7, 'x'.repeat(513)],
      stateRegisteredOn: '2009-11-23',
      legalForm: 'Товарищество с ограниченной ответственностью',
      legalAddress: 'Not forwarded',
    });
    const r = sanitizeDiligenceReport(src({ checks: [] }), facts);
    expect(r.overview).toEqual({
      bin: '000000000001',
      companyName: 'Fixture',
      taxRegime: null,
      director: 'Director Name',
      founders: ['Founder LLP'],
      registeredOn: '2009-11-23',
      legalForm: 'Товарищество с ограниченной ответственностью',
    });
    expect(JSON.stringify(r)).not.toContain('Not forwarded');
  });

  it('skips a missing or malformed fact instead of guessing it', () => {
    expect(companyFacts(null)).toEqual({ director: null, founders: [], registeredOn: null, legalForm: null });
    expect(companyFacts({ stateRegisteredOn: '23.11.2009', directorFullName: '   ' })).toMatchObject({
      registeredOn: null,
      director: null,
    });
    // A version built without the Main facts carries none of the fields (as before 06.12.2026).
    expect(sanitizeDiligenceReport(src({ checks: [] })).overview).toEqual({
      bin: '000000000001',
      companyName: 'Fixture',
      taxRegime: null,
    });
  });
});
