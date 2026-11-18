import { describe, expect, it, vi } from 'vitest';
import type { AgarCdpRecordView } from '@imbc/contracts';
import type { Database } from '../src/database/database.module.js';
import { refreshAgarFileCapabilities, sealedAgarView } from '../src/modules/agar-cdp/agar-cdp-receipt.js';
import type { AgarNativeRow } from '../src/modules/agar-cdp/agar-cdp-store.js';

const id = (n: number) => `60000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const at = '2026-11-16T06:00:00.000001Z';
vi.mock('../src/modules/agar-cdp/agar-cdp-files.js', () => ({ agarCdpReportReadRule: vi.fn(async () => ({allowed:true, versions:[id(6)]})) }));
const actor = {id:id(7),role:'expert' as const,organizationId:id(9),organizationType:'imbc' as const,email:'author@agar.local',fullName:null,locale:'en'};
const scope = { profileId: id(2), organizationId: id(3) };
const native: AgarNativeRow = {
  id: id(1),
  product_line_identity_id: id(4),
  profile_id: scope.profileId,
  organization_id: scope.organizationId,
  kind: 'agar',
  status: 'report_issued',
  execution_percent: '12.30',
  report_file_id: id(5),
  report_file_version_id: id(6),
  comment: 'Original scoped comment',
  requested_by_manufacturer: false,
  recorded_by: id(7),
  source: 'expert',
  created_at: at,
  updated_at: at,
};
const original: AgarCdpRecordView = {
  id: native.id,
  profileId: scope.profileId,
  organizationId: scope.organizationId,
  productLineIdentityId: native.product_line_identity_id,
  kind: 'agar',
  status: 'report_issued',
  executionPercent: '12.30',
  comment: native.comment,
  reportFileId: id(5),
  reportFileVersionId: id(6),
  reportFileVersionNumber: 1,
  requestedByManufacturer: false,
  source: 'expert',
  recordedBy: id(7),
  recordedByName: 'Historical author name',
  createdAt: at,
  updatedAt: at,
  needsReconciliation: false,
  report: {
    fileId: id(5),
    versionId: id(6),
    versionNumber: 1,
    originalName: 'Historical v1.pdf',
    byteSize: 73,
    mediaType: 'application/pdf',
    uploadedAt: at,
    contentAvailable: true,
    canDownload: true,
  },
};
const database = (rows: unknown[]) => ({ execute: vi.fn(async () => ({ rows })) });

describe('sealed AGAR business views and fresh exact file capability projection', () => {
  it('preserves all historical business and metadata when exact content is missing and later restored', async () => {
    const snapshot = structuredClone(original);
    expect(sealedAgarView(scope, original, native)).toEqual(snapshot);
    const missing = database([]);
    const [unavailable] = await refreshAgarFileCapabilities(missing as unknown as Database, scope, [original], actor);
    expect(unavailable).toEqual({
      ...snapshot,
      report: { ...snapshot.report!, contentAvailable: false, canDownload: false },
    });
    const restored = database([
      {
        fileId: id(5),
        versionId: id(6),
        versionNumber: 1,
        available: true,
        originalName: 'New metadata must never overwrite history',
        byteSize: 999,
        mediaType: 'image/png',
        uploadedAt: '2030-01-01T00:00:00Z',
      },
    ]);
    expect((await refreshAgarFileCapabilities(restored as unknown as Database, scope, [unavailable!], actor))[0]).toEqual(
      snapshot,
    );
    expect(original).toEqual(snapshot);
  });
  it.each([
    { fileId: id(5), versionId: id(8), versionNumber: 2, available: true },
    { fileId: id(8), versionId: id(6), versionNumber: 1, available: true },
    { fileId: id(5), versionId: id(6), versionNumber: 2, available: true },
    { fileId: id(5), versionId: id(6), versionNumber: 1, available: false },
  ])('never grants a historical download from a different or unavailable exact pin %j', async (version) => {
    const tx = database([version]);
    const [view] = await refreshAgarFileCapabilities(tx as unknown as Database, scope, [original], actor);
    expect(view?.report).toEqual({ ...original.report!, contentAvailable: false, canDownload: false });
    expect(view?.status).toBe(original.status);
    expect(view?.recordedByName).toBe(original.recordedByName);
  });
  it.each([
    { status: 'paused' },
    { comment: 'Unsealed replacement' },
    { execution_percent: '12.3' },
    { profile_id: id(8) },
    { organization_id: id(8) },
    { product_line_identity_id: id(8) },
    { report_file_version_id: id(8) },
    { source: 'migration' },
    { recorded_by: id(8) },
    { created_at: '2020-01-01T00:00:00.000001Z' },
  ])('refuses a business view that differs from its immutable native receipt %j', (patch) => {
    expect(() => sealedAgarView(scope, original, { ...native, ...patch } as AgarNativeRow)).toThrow(
      'exact sealed business record',
    );
  });
  it('refuses a foreign capability scope before any private lookup', async () => {
    const tx = database([]);
    await expect(
      refreshAgarFileCapabilities(tx as unknown as Database, { ...scope, organizationId: id(8) }, [original], actor),
    ).rejects.toThrow('scope mismatch');
    expect(tx.execute).not.toHaveBeenCalled();
  });
  it('leaves a migrated unresolved report unavailable without inventing any file version or querying latest', async () => {
    const unresolved: AgarCdpRecordView = {
      ...original,
      source: 'migration',
      recordedBy: null,
      needsReconciliation: true,
      reportFileVersionId: null,
      reportFileVersionNumber: null,
      report: {
        fileId: id(5),
        versionId: null,
        versionNumber: null,
        originalName: null,
        byteSize: null,
        mediaType: null,
        uploadedAt: null,
        contentAvailable: false,
        canDownload: false,
      },
    };
    const tx = database([{ fileId: id(5), versionId: id(8), versionNumber: 2, available: true }]);
    expect((await refreshAgarFileCapabilities(tx as unknown as Database, scope, [unresolved], actor))[0]).toEqual(unresolved);
    expect(tx.execute).not.toHaveBeenCalled();
  });
});
