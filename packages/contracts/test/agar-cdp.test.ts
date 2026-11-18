import { describe, expect, it } from 'vitest';
import {
  AGAR_CDP_STATUSES,
  AGAR_CDP_KINDS,
  agarCdpExpertCreateSchema,
  agarCdpUpdateSchema,
  agarCdpExecutionPercentSchema,
  agarCdpRecordReadSchema,
  agarCdpRecordViewSchema,
  agarCdpCurrentRecordViewSchema,
  agarCdpHistoryEntrySchema,
  agarCdpHistorySchema,
  ownAgarCdpStatusSchema,
  catalogTier3ProductsSchema,
  qualifiesProductTier3,
} from '../src/agar-cdp.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const time = '2026-11-16T10:00:00.000001Z';
const input = {
  productLineIdentityId: id(1),
  status: 'shortlisted',
  executionPercent: null,
  reportFileId: null,
  comment: null,
};
const record = {
  id: id(2),
  profileId: id(3),
  organizationId: id(4),
  productLineIdentityId: id(1),
  kind: 'agar',
  status: 'report_issued',
  executionPercent: null,
  reportFileId: null,
  reportFileVersionId: null,
  reportFileVersionNumber: null,
  comment: null,
  requestedByManufacturer: false,
  source: 'expert',
  recordedBy: id(5),
  createdAt: time,
  updatedAt: time,
  needsReconciliation: false,
};

describe('IMBC-21/23/24 canonical AGAR/CDP contract', () => {
  it('retains the two kinds and exactly nine DBML statuses without a completed pseudo-status', () => {
    expect(AGAR_CDP_KINDS).toEqual(['agar', 'cdp']);
    expect(AGAR_CDP_STATUSES).toEqual([
      'requested',
      'shortlisted',
      'visit_done',
      'technical_assessment_done',
      'report_issued',
      'recommendations_in_progress',
      'recommendation_issued',
      'paused',
      'discontinued',
    ]);
  });
  it.each(AGAR_CDP_STATUSES)('only the specified issued-or-later status %s can qualify tier3', (status) => {
    const expected = ['report_issued', 'recommendations_in_progress', 'recommendation_issued'].includes(status);
    expect(qualifiesProductTier3(status)).toBe(expected);
  });
  it('allows report-issued without a report and prevents visit+100% from becoming tier3', () => {
    expect(
      agarCdpRecordViewSchema.parse({
        ...record,
        report: null,
        recordedByName: null,
      }).status,
    ).toBe('report_issued');
    expect(qualifiesProductTier3('report_issued')).toBe(true);
    const visit = agarCdpRecordReadSchema.parse({
      ...record,
      status: 'visit_done',
      executionPercent: '100.00',
    });
    expect(qualifiesProductTier3(visit.status)).toBe(false);
  });
  it('keeps the byte-pinned old parser strict while the live parser accepts proved requests', () => {
    const ordinary = { ...record, report: null, recordedByName: null };
    const requested = {
      ...ordinary, source: 'manufacturer_request', requestedByManufacturer: true,
      recordedBy: null, status: 'requested',
    };
    expect(agarCdpRecordViewSchema.parse(ordinary)).toEqual(ordinary);
    expect(agarCdpCurrentRecordViewSchema.parse(ordinary)).toEqual(ordinary);
    expect(agarCdpRecordViewSchema.safeParse(requested).success).toBe(false);
    expect(agarCdpCurrentRecordViewSchema.parse(requested)).toEqual(requested);
    expect(agarCdpCurrentRecordViewSchema.safeParse({ ...requested, recordedBy: id(5) }).success).toBe(false);
    expect(agarCdpHistoryEntrySchema.safeParse({
      id: id(10), at: time, action: 'agar_cdp.requested', actorId: id(20), actorName: null,
      before: ordinary, after: { ...ordinary, requestedByManufacturer: true, comment: 'changed' },
    }).success).toBe(false);
  });
  it('does not fabricate a manufacturer request or allow client-supplied provenance/kind/shortlist/score', () => {
    expect(agarCdpExpertCreateSchema.parse(input)).toEqual(input);
    expect(agarCdpExpertCreateSchema.safeParse({ ...input, status: 'requested' }).success).toBe(false);
    for (const [key, value] of Object.entries({
      kind: 'cdp',
      source: 'migration',
      recordedBy: id(9),
      organizationId: id(8),
      requestedByManufacturer: true,
      reportFileVersionId: id(7),
      shortlisted: true,
      score: 100,
    }))
      expect(agarCdpExpertCreateSchema.safeParse({ ...input, [key]: value }).success).toBe(false);
    expect(agarCdpRecordReadSchema.safeParse({ ...record, status: 'requested' }).success).toBe(false);
    expect(
      agarCdpRecordReadSchema.parse({
        ...record,
        status: 'requested',
        requestedByManufacturer: true,
      }).status,
    ).toBe('requested');
  });
  it('reads historical CDP without rewriting its kind and excludes immutable facts from update input', () => {
    expect(
      agarCdpRecordReadSchema.parse({
        ...record,
        kind: 'cdp',
        source: 'migration',
        recordedBy: null,
      }).kind,
    ).toBe('cdp');
    const update = {
      status: 'paused',
      executionPercent: null,
      reportFileId: null,
      comment: null,
      expectedUpdatedAt: time,
    };
    expect(agarCdpUpdateSchema.parse(update)).toEqual(update);
    for (const [key, value] of Object.entries({
      kind: 'agar',
      productLineIdentityId: id(9),
      requestedByManufacturer: true,
      source: 'expert',
      recordedBy: id(8),
      createdAt: time,
    }))
      expect(agarCdpUpdateSchema.safeParse({ ...update, [key]: value }).success).toBe(false);
    expect(
      agarCdpUpdateSchema.safeParse({
        ...update,
        expectedUpdatedAt: '2026-11-16T10:00:00.001Z',
      }).success,
    ).toBe(false);
  });
  it.each([null, '0', '0.00', '0.01', '1', '1.20', '99.99', '100', '100.00'])(
    'preserves exact nullable execution value %s',
    (value) => {
      expect(agarCdpExecutionPercentSchema.parse(value)).toBe(value);
    },
  );
  it.each(['100.01', '101', '-1', '+1', '1.234', '01', '1e2', '1,25', ' 1', '', 1, 0.01])(
    'rejects out-of-range, lossy or ambiguous execution %s',
    (value) => {
      expect(agarCdpExecutionPercentSchema.safeParse(value).success).toBe(false);
    },
  );
  it('binds report metadata to the captured historical version and never accepts latest-object drift', () => {
    const pinned = {
      ...record,
      reportFileId: id(6),
      reportFileVersionId: id(7),
      reportFileVersionNumber: 1,
    };
    const report = {
      fileId: id(6),
      versionId: id(7),
      versionNumber: 1,
      originalName: 'signed.pdf',
      byteSize: 500,
      mediaType: 'application/pdf',
      contentAvailable: true,
      uploadedAt: time,
      canDownload: true,
    };
    expect(agarCdpRecordViewSchema.parse({ ...pinned, report, recordedByName: null }).report?.versionNumber).toBe(1);
    expect(
      agarCdpRecordViewSchema.safeParse({
        ...pinned,
        report: { ...report, versionId: id(8), versionNumber: 2 },
        recordedByName: null,
      }).success,
    ).toBe(false);
    expect(agarCdpRecordReadSchema.safeParse({ ...pinned, reportFileId: null }).success).toBe(false);
    expect(
      agarCdpRecordReadSchema.safeParse({
        ...pinned,
        reportFileVersionNumber: null,
      }).success,
    ).toBe(false);
    expect(
      agarCdpRecordViewSchema.safeParse({
        ...pinned,
        report: { ...report, contentAvailable: false },
        recordedByName: null,
      }).success,
    ).toBe(false);
  });
  it('retains an unresolved migrated raw report without inventing a version', () => {
    const migrated = {
      ...record,
      source: 'migration',
      recordedBy: null,
      reportFileId: id(6),
      needsReconciliation: true,
    };
    expect(agarCdpRecordReadSchema.parse(migrated).reportFileVersionId).toBeNull();
    expect(
      agarCdpRecordReadSchema.safeParse({
        ...migrated,
        needsReconciliation: false,
      }).success,
    ).toBe(false);
    expect(agarCdpRecordReadSchema.safeParse({ ...record, recordedBy: null }).success).toBe(false);
  });
  it('strictly separates own status and operator product identity DTOs from Class C report/context', () => {
    const own = {
      id: id(2),
      productLineIdentityId: id(1),
      kind: 'cdp',
      status: 'recommendation_issued',
    };
    expect(ownAgarCdpStatusSchema.parse(own)).toEqual(own);
    for (const [key, value] of Object.entries({
      reportFileId: id(6),
      comment: 'internal',
      executionPercent: '10',
      source: 'migration',
      requestedByManufacturer: true,
      authorId: id(5),
      history: [],
    }))
      expect(ownAgarCdpStatusSchema.safeParse({ ...own, [key]: value }).success).toBe(false);
    const product = {
      productLineIdentityId: id(1),
      nameEn: 'Approved product',
      nameRu: 'Проверенный продукт',
    };
    expect(catalogTier3ProductsSchema.parse([product])).toEqual([product]);
    expect(catalogTier3ProductsSchema.safeParse([product, product]).success).toBe(false);
    expect(catalogTier3ProductsSchema.safeParse([{ ...product, reportFileId: id(6) }]).success).toBe(false);
    expect(catalogTier3ProductsSchema.safeParse([{ ...product, status: 'report_issued' }]).success).toBe(false);
    expect(catalogTier3ProductsSchema.safeParse([own]).success).toBe(false);
    const moreThanOnePage = Array.from({ length: 101 }, (_, index) => ({
      ...product,
      productLineIdentityId: id(index + 1),
    }));
    expect(catalogTier3ProductsSchema.parse(moreThanOnePage)).toEqual(moreThanOnePage);
  });
  it('correlates full historical before/after and creation/update actions without erasing CDP provenance', () => {
    const before = {
      ...record,
      report: null,
      recordedByName: null,
      kind: 'cdp',
      source: 'migration',
      recordedBy: null,
    };
    const after = {
      ...before,
      status: 'recommendations_in_progress',
      executionPercent: '12.50',
      updatedAt: '2026-11-16T10:00:00.000002Z',
    };
    const entry = {
      id: id(20),
      at: after.updatedAt,
      action: 'agar_cdp.updated',
      actorId: id(5),
      actorName: null,
      before,
      after,
    };
    expect(agarCdpHistoryEntrySchema.parse(entry)).toEqual(entry);
    expect(agarCdpHistoryEntrySchema.safeParse({ ...entry, before: null }).success).toBe(false);
    expect(
      agarCdpHistoryEntrySchema.safeParse({
        ...entry,
        action: 'agar_cdp.created',
      }).success,
    ).toBe(false);
    expect(
      agarCdpHistoryEntrySchema.parse({
        ...entry,
        action: 'agar_cdp.created',
        before: null,
      }).after.kind,
    ).toBe('cdp');
    for (const [key, value] of Object.entries({
      id: id(9),
      profileId: id(9),
      organizationId: id(9),
      productLineIdentityId: id(9),
      kind: 'agar',
      source: 'expert',
      recordedBy: id(9),
      createdAt: '2026-11-15T10:00:00.000001Z',
    }))
      expect(
        agarCdpHistoryEntrySchema.safeParse({
          ...entry,
          after: { ...after, [key]: value },
        }).success,
      ).toBe(false);
    expect(agarCdpHistorySchema.parse({ items: [entry], nextCursor: null }).items).toHaveLength(1);
    const foreign = {
      ...entry,
      id: id(21),
      before: { ...before, id: id(22) },
      after: { ...after, id: id(22) },
    };
    expect(agarCdpHistoryEntrySchema.parse(foreign).after.id).toBe(id(22));
    expect(
      agarCdpHistorySchema.safeParse({
        items: [entry, foreign],
        nextCursor: null,
      }).success,
    ).toBe(false);
  });
  it('does not impose an undocumented permanent request-boolean rule on a later trusted request event', () => {
    const before = { ...record, report: null, recordedByName: null };
    const after = { ...before, requestedByManufacturer: true };
    const entry = {
      id: id(20),
      at: time,
      action: 'agar_cdp.updated',
      actorId: id(5),
      actorName: null,
      before,
      after,
    };
    expect(agarCdpHistoryEntrySchema.parse(entry).after.requestedByManufacturer).toBe(true);
    expect(
      agarCdpUpdateSchema.safeParse({
        status: 'requested',
        executionPercent: null,
        reportFileId: null,
        comment: null,
        expectedUpdatedAt: time,
        requestedByManufacturer: true,
      }).success,
    ).toBe(false);
  });
});
