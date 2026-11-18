import { describe, expect, it } from 'vitest';
import { legacyProfileFileSchema, LEGACY_FILE_REJECTION_REASONS } from '../src/legacy-file-contracts.js';
import { legacySiteSurveyRecordViewSchema } from '../src/legacy-site-survey-receipt.js';
import { parseVersionedSiteSurveyReceipt, projectVersionedSiteSurveyReceipt } from '../src/site-survey-receipt.js';

const id = '00000000-0000-4000-8000-000000000001';
const fileId = '00000000-0000-4000-8000-000000000002';
const versionId = '00000000-0000-4000-8000-000000000003';
const other = '00000000-0000-4000-8000-000000000004';
const at = '2020-02-29T08:00:00.123456Z';
const report = {
  fileId,
  versionId,
  versionNumber: 19,
  originalName: 'Original Құрылым.pdf',
  byteSize: 1234,
  mediaType: 'application/pdf',
  uploadedAt: at,
  scanState: 'rejected',
  rejectionReason: 'unverifiable',
  canDownload: false,
};
const original = {
  id,
  profileId: id,
  organizationId: other,
  visitStartedOn: '2020-02-29',
  visitEndedOn: null,
  result: 'no',
  reportFileId: fileId,
  reportFileVersionId: versionId,
  reportFileVersionNumber: 19,
  expiresOn: null,
  comment: 'Original historical conclusion',
  source: 'migration',
  recordedBy: null,
  recordedByName: null,
  recordedAt: at,
  updatedAt: at,
  needsReconciliation: false,
  report,
};
const capabilities = {
  fileId,
  versionId,
  versionNumber: 19,
  contentAvailable: true,
  canDownload: true,
};
const current = {
  ...original,
  report: {
    fileId,
    versionId,
    versionNumber: 19,
    originalName: report.originalName,
    byteSize: report.byteSize,
    mediaType: report.mediaType,
    uploadedAt: at,
    contentAvailable: true,
    canDownload: false,
  },
};

describe('versioned immutable Site Survey receipts', () => {
  it('decodes explicit old and new versions without changing original evidence', () => {
    expect(parseVersionedSiteSurveyReceipt(1, original)).toEqual({
      version: 1,
      original,
    });
    expect(parseVersionedSiteSurveyReceipt(2, current)).toEqual({
      version: 2,
      original: current,
    });
    for (const version of [0, 3, '1', null, undefined])
      expect(() => parseVersionedSiteSurveyReceipt(version, original)).toThrow();
    expect(() => parseVersionedSiteSurveyReceipt(1, current)).toThrow();
    expect(() => parseVersionedSiteSurveyReceipt(2, original)).toThrow();
    expect(() =>
      parseVersionedSiteSurveyReceipt(1, {
        ...original,
        report: { ...report, contentAvailable: true },
      }),
    ).toThrow();
    expect(() =>
      parseVersionedSiteSurveyReceipt(2, {
        ...current,
        report: { ...current.report, scanState: 'passed' },
      }),
    ).toThrow();
  });
  it('preserves every legacy scan state/reason without pretending a rejected or pending file was passed', () => {
    for (const scanState of ['pending', 'passed', 'rejected', null])
      for (const rejectionReason of [...LEGACY_FILE_REJECTION_REASONS, null]) {
        const input = {
          ...original,
          report: { ...report, scanState, rejectionReason },
        };
        expect(parseVersionedSiteSurveyReceipt(1, input).original).toEqual(input);
      }
    for (const changed of [
      { scanState: 'clean' },
      { rejectionReason: 'unknown' },
      { rejectionReason: undefined },
      { canDownload: true },
      { privateKey: 'secret' },
    ])
      expect(legacyProfileFileSchema.safeParse({ ...report, ...changed }).success).toBe(false);
    // Preserve the historical ProfileFile validation exactly: it required versionId and passed,
    // but did not independently require a versionNumber (the enclosing receipt did).
    expect(
      legacyProfileFileSchema.parse({
        ...report,
        scanState: 'passed',
        canDownload: true,
        versionNumber: null,
      }).versionNumber,
    ).toBeNull();
    expect(
      legacySiteSurveyRecordViewSchema.safeParse({
        ...original,
        report: {
          ...report,
          scanState: 'passed',
          canDownload: true,
          versionNumber: null,
        },
      }).success,
    ).toBe(false);
  });
  it.each([
    { fileId: other },
    { versionId: other },
    { versionNumber: 20 },
    { canDownload: true, contentAvailable: false },
    { versionId: null },
    { versionNumber: null },
    { scanState: 'passed' },
  ])('rejects a capability for another identity/version or invalid capability: %j', (changed) => {
    expect(() =>
      projectVersionedSiteSurveyReceipt(parseVersionedSiteSurveyReceipt(1, original), {
        ...capabilities,
        ...changed,
      } as never),
    ).toThrow();
  });
  it('projects only current ephemeral capabilities; never edits original JSON, author, dates, metadata or decisions', () => {
    const frozen = structuredClone(original);
    Object.freeze(frozen.report);
    Object.freeze(frozen);
    const before = JSON.stringify(frozen);
    const parsed = parseVersionedSiteSurveyReceipt(1, frozen);
    Object.freeze(parsed.original.report);
    Object.freeze(parsed.original);
    Object.freeze(parsed);
    const projected = projectVersionedSiteSurveyReceipt(parsed, capabilities);
    expect(projected).toEqual({
      ...current,
      report: { ...current.report, canDownload: true },
    });
    expect(projected).not.toBe(parsed.original);
    expect(projected.report).not.toBe(parsed.original.report);
    expect(JSON.stringify(frozen)).toBe(before);
    expect(parsed.original).toEqual(original);
    expect(parsed.original.report).toHaveProperty('scanState', 'rejected');
    expect(projected.report).not.toHaveProperty('scanState');
    expect(projected.report).not.toHaveProperty('rejectionReason');
    expect(projectVersionedSiteSurveyReceipt(parsed, null)).toEqual({
      ...current,
      report: {
        ...current.report,
        contentAvailable: false,
        canDownload: false,
      },
    });
    expect(projectVersionedSiteSurveyReceipt(parseVersionedSiteSurveyReceipt(2, current), null).report).toMatchObject({
      fileId,
      versionId,
      versionNumber: 19,
      contentAvailable: false,
      canDownload: false,
    });
  });
  it('retains unsigned and unresolved migration evidence without inventing an upload or accepting a later file', () => {
    const unsigned = {
      ...original,
      reportFileId: null,
      reportFileVersionId: null,
      reportFileVersionNumber: null,
      report: null,
    };
    expect(projectVersionedSiteSurveyReceipt(parseVersionedSiteSurveyReceipt(1, unsigned), null)).toEqual(unsigned);
    expect(() =>
      projectVersionedSiteSurveyReceipt(parseVersionedSiteSurveyReceipt(1, unsigned), capabilities),
    ).toThrow();
    const unresolved = {
      ...original,
      visitStartedOn: null,
      needsReconciliation: true,
      reportFileVersionId: null,
      reportFileVersionNumber: null,
      report: {
        ...report,
        versionId: null,
        versionNumber: null,
        originalName: null,
        byteSize: null,
        mediaType: null,
        uploadedAt: null,
        scanState: null,
        rejectionReason: null,
      },
    };
    expect(projectVersionedSiteSurveyReceipt(parseVersionedSiteSurveyReceipt(1, unresolved), null)).toMatchObject({
      visitStartedOn: null,
      reportFileId: fileId,
      needsReconciliation: true,
      report: {
        fileId,
        versionId: null,
        versionNumber: null,
        contentAvailable: false,
        canDownload: false,
      },
    });
    expect(() =>
      projectVersionedSiteSurveyReceipt(parseVersionedSiteSurveyReceipt(1, unresolved), capabilities),
    ).toThrow();
  });
});
