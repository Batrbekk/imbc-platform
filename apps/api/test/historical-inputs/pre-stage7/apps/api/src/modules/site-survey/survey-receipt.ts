import { parseVersionedSiteSurveyReceipt, projectVersionedSiteSurveyReceipt, type SiteSurveyRecordView } from '@imbc/contracts';
import { sql } from 'drizzle-orm';
import type { Database } from '../../database/database.module.js';
import type { SurveyScope } from './survey-scope.js';
import type { SurveyStoredRecord } from './survey-store.js';

/** Called only after verifying the correlated immutable operation/audit hashes and scope. */
export async function verifiedSurveyReceipt(tx: Database, scope: SurveyScope, version: unknown,
  raw: SurveyStoredRecord, original: unknown): Promise<SiteSurveyRecordView> {
  const parsed = parseVersionedSiteSurveyReceipt(version, original), receipt = parsed.original;
  const times = (await tx.execute<{ recordedAt: string; updatedAt: string }>(sql`
    select to_char(${raw.recorded_at}::timestamptz at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "recordedAt",
      to_char(${raw.updated_at}::timestamptz at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "updatedAt"`)).rows[0]!;
  if (raw.profile_id !== scope.profileId || raw.organization_id !== scope.organizationId || receipt.id !== raw.id
    || receipt.profileId !== raw.profile_id || receipt.organizationId !== raw.organization_id
    || receipt.reportFileId !== raw.file_object_id || receipt.reportFileVersionId !== raw.file_version_id
    || receipt.visitStartedOn !== raw.visit_started_on || receipt.visitEndedOn !== raw.visit_ended_on
    || receipt.result !== raw.result || receipt.expiresOn !== raw.expires_on || receipt.comment !== raw.comment
    || receipt.source !== raw.source || receipt.recordedBy !== raw.recorded_by
    || receipt.recordedAt !== times.recordedAt || receipt.updatedAt !== times.updatedAt)
    throw new Error('Survey immutable receipt differs from its sealed record');
  if (raw.file_object_id === null) {
    if (receipt.report !== null || raw.file_version_id !== null) throw new Error('Survey receipt has unexpected report');
    return projectVersionedSiteSurveyReceipt(parsed, null);
  }
  const pinned = (await tx.execute<{
    fileId: string; versionId: string; versionNumber: number; originalName: string; byteSize: number;
    mediaType: string | null; uploadedAt: string; contentAvailable: boolean;
  }>(sql`select f.id as "fileId",v.id as "versionId",v.version_number as "versionNumber",
    v.original_name as "originalName",v.byte_size::int as "byteSize",v.detected_media_type as "mediaType",
    to_char(v.uploaded_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "uploadedAt",
    v.storage_verified_at is not null and f.purge_requested_at is null as "contentAvailable"
    from file_object f join file_version v on v.file_object_id=f.id and v.id=${raw.file_version_id}
    where f.id=${raw.file_object_id} and f.organization_id=${scope.organizationId}
      and f.purpose='site_survey_report' and f.data_class='c_imbc'`)).rows[0];
  if (!pinned || !receipt.report || receipt.report.fileId !== pinned.fileId || receipt.report.versionId !== pinned.versionId
    || receipt.report.versionNumber !== pinned.versionNumber || receipt.reportFileVersionNumber !== pinned.versionNumber
    || receipt.report.originalName !== pinned.originalName || receipt.report.byteSize !== pinned.byteSize
    || receipt.report.mediaType !== pinned.mediaType || receipt.report.uploadedAt !== pinned.uploadedAt)
    throw new Error('Survey immutable receipt metadata differs from its exact pinned version');
  return projectVersionedSiteSurveyReceipt(parsed, { fileId: pinned.fileId, versionId: pinned.versionId,
    versionNumber: pinned.versionNumber, contentAvailable: pinned.contentAvailable, canDownload: pinned.contentAvailable });
}
