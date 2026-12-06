// Owner 06.12.2026: the Adata report is built from the source only; IMBC-11, IMBC-14, NFR-06.
import { describe, expect, it } from 'vitest';
import {
  portalDiligencePreviewSchema,
  portalDiligencePublicationSchema,
  portalDiligenceReportSchema,
} from '../src/portal-diligence.js';

const report = {
  id: '00000000-0000-4000-8000-000000000001',
  checkedAt: '2026-11-20',
  risk: 'green',
  overview: { companyName: 'Fixture', bin: '000000000001', taxRegime: null },
  registries: [{ code: 'company_enterprise.01', label: 'Source register', mark: 'shown_only' }],
  taxPayments: [],
  contracts: null,
};

describe('portal diligence publication', () => {
  it('accepts only the source version and refuses values typed by hand', () => {
    expect(portalDiligencePublicationSchema.parse({ expectedSourceVersion: 'v1' })).toEqual({
      expectedSourceVersion: 'v1',
    });
    expect(
      portalDiligencePublicationSchema.safeParse({ expectedSourceVersion: 'v1', manual: { taxRegime: 'Ordinary' } })
        .success,
    ).toBe(false);
    expect(portalDiligencePublicationSchema.safeParse({ expectedSourceVersion: 'v1', manual: {} }).success).toBe(false);
  });

  it('still reads a version published with manual fields and without the company facts (NFR-06)', () => {
    const old = {
      ...report,
      overview: { ...report.overview, taxRegime: 'Manual', manualFields: ['taxRegime', 'contracts:count'] },
    };
    expect(portalDiligenceReportSchema.parse(old)).toEqual(old);
  });

  it('carries the director, founders, registration date, legal form and the attention flag from Adata', () => {
    const full = {
      ...report,
      overview: {
        ...report.overview,
        director: 'Director Name',
        founders: ['Founder LLP'],
        registeredOn: '2009-11-23',
        legalForm: 'LLP',
      },
      registries: [{ ...report.registries[0], attention: false }],
    };
    expect(portalDiligenceReportSchema.parse(full)).toEqual(full);
    expect(
      portalDiligenceReportSchema.safeParse({ ...full, overview: { ...full.overview, registeredOn: '23.11.2009' } })
        .success,
    ).toBe(false);
    expect(
      portalDiligenceReportSchema.safeParse({ ...full, overview: { ...full.overview, founders: [''] } }).success,
    ).toBe(false);
  });

  it('takes the reliability index 0–100 or null, and reads a version without it', () => {
    expect(portalDiligenceReportSchema.parse({ ...report, reliabilityIndex: 94 }).reliabilityIndex).toBe(94);
    expect(portalDiligenceReportSchema.parse({ ...report, reliabilityIndex: null }).reliabilityIndex).toBeNull();
    expect(portalDiligenceReportSchema.parse(report).reliabilityIndex).toBeUndefined();
    for (const bad of [-1, 101, '94'])
      expect(portalDiligenceReportSchema.safeParse({ ...report, reliabilityIndex: bad }).success).toBe(false);
  });

  it('previews the version without an identifier and with its source version', () => {
    const { id: _id, ...body } = report;
    expect(portalDiligencePreviewSchema.parse({ sourceVersion: 'v1', report: body })).toEqual({
      sourceVersion: 'v1',
      report: body,
    });
    expect(portalDiligencePreviewSchema.safeParse({ sourceVersion: 'v1', report }).success).toBe(false);
    expect(portalDiligencePreviewSchema.safeParse({ sourceVersion: '', report: body }).success).toBe(false);
  });
});
