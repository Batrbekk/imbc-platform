import { agarCdpCurrentRecordViewSchema, type AgarCdpRecordView } from '@imbc/contracts';
import { sql } from 'drizzle-orm';
import { parseResponse } from '../../common/response.js';
import type { Database } from '../../database/database.module.js';
import type { AgarScope } from './agar-cdp-scope.js';
import type { AuthUser } from '../auth/auth.types.js';
import { agarCdpReportReadRule } from './agar-cdp-files.js';
import type { AgarNativeRow } from './agar-cdp-store.js';

/** The caller first verifies the immutable operation hashes and complete audit binding. */
export function sealedAgarView(
  scope: Pick<AgarScope, 'profileId' | 'organizationId'>,
  original: unknown,
  native: AgarNativeRow,
): AgarCdpRecordView {
  const view = parseResponse(agarCdpCurrentRecordViewSchema, original, 'подтверждение AGAR/CDP');
  const expected: AgarNativeRow = {
    id: view.id,
    product_line_identity_id: view.productLineIdentityId,
    profile_id: view.profileId,
    organization_id: view.organizationId,
    kind: view.kind,
    status: view.status,
    execution_percent: view.executionPercent,
    report_file_id: view.reportFileId,
    report_file_version_id: view.reportFileVersionId,
    comment: view.comment,
    requested_by_manufacturer: view.requestedByManufacturer,
    recorded_by: view.recordedBy,
    source: view.source,
    created_at: view.createdAt,
    updated_at: view.updatedAt,
  };
  if (
    view.profileId !== scope.profileId ||
    view.organizationId !== scope.organizationId ||
    Object.entries(expected).some(([key, value]) => native[key as keyof AgarNativeRow] !== value)
  )
    throw new Error('AGAR receipt differs from its exact sealed business record');
  return view;
}

/** One fresh lookup for a page; refresh only capabilities of the exact original three pins. */
export async function refreshAgarFileCapabilities(
  tx: Database,
  scope: Pick<AgarScope, 'profileId' | 'organizationId'>,
  originals: readonly AgarCdpRecordView[],
  actor: AuthUser,
): Promise<AgarCdpRecordView[]> {
  for (const view of originals)
    if (view.profileId !== scope.profileId || view.organizationId !== scope.organizationId)
      throw new Error('AGAR capability scope mismatch');
  const ids = [...new Set(originals.flatMap((view) => (view.report?.versionId ? [view.report.versionId] : [])))];
  const versions = ids.length
    ? (
        await tx.execute<{
          fileId: string;
          versionId: string;
          versionNumber: number;
          available: boolean;
        }>(sql`select f.id as "fileId",v.id as "versionId",v.version_number as "versionNumber",
    v.storage_verified_at is not null and f.purge_requested_at is null as available
    from file_object f join file_version v on v.file_object_id=f.id
    where f.organization_id=${scope.organizationId} and f.purpose='agar_cdp_report' and f.data_class='c_imbc'
      and v.id=any(${sql.param(ids)}::uuid[]) for share of f,v`)
      ).rows
    : [];
  const byVersion = new Map(versions.map((version) => [version.versionId, version]));
  const decisions = new Map<string, readonly string[]>();
  for (const fileId of new Set(originals.flatMap((view) => view.report ? [view.report.fileId] : []))) {
    const decision = await agarCdpReportReadRule({ tx, auth: { user: actor, sessionId: '', mfaPassed: true, responsibilityAccepted: true },
      file: { id: fileId, organizationId: scope.organizationId, purpose: 'agar_cdp_report', dataClass: 'c_imbc' } });
    decisions.set(fileId, decision.allowed && decision.versions !== 'latest' ? decision.versions : []);
  }
  return originals.map((view) => {
    if (view.report === null) return view;
    const version = view.report.versionId === null ? undefined : byVersion.get(view.report.versionId);
    const available =
      version?.available === true &&
      version.fileId === view.report.fileId &&
      version.versionNumber === view.report.versionNumber;
    return parseResponse(
      agarCdpCurrentRecordViewSchema,
      {
        ...view,
        report: { ...view.report, contentAvailable: available, canDownload: available && view.report.versionId !== null && decisions.get(view.report.fileId)?.includes(view.report.versionId) === true },
      },
      'возможность скачивания отчёта AGAR/CDP',
    );
  });
}
