import {
  ALLOWED_FILE_TYPES,
  MAX_FILE_BYTES,
  agarCdpCurrentRecordViewSchema,
  type AgarCdpRecordView,
  type AgarCdpStatus,
} from '@imbc/contracts';
import { sql } from 'drizzle-orm';
import { ProblemException } from '../../common/problem.js';
import { parseResponse } from '../../common/response.js';
import type { Database } from '../../database/database.module.js';
import type { AgarScope } from './agar-cdp-scope.js';

/** Decimal strings in native JSON preserve numeric(5,2) scale across Node/JSONB audit hashes. */
export type AgarNativeRow = {
  id: string;
  product_line_identity_id: string;
  profile_id: string;
  organization_id: string;
  kind: 'agar' | 'cdp';
  status: AgarCdpStatus;
  execution_percent: string | null;
  report_file_id: string | null;
  report_file_version_id: string | null;
  comment: string | null;
  requested_by_manufacturer: boolean;
  recorded_by: string | null;
  source: 'expert' | 'migration' | 'manufacturer_request';
  created_at: string;
  updated_at: string;
};
export async function lockedAgarRecord(tx: Database, scope: AgarScope, id: string): Promise<AgarNativeRow | null> {
  return (
    (
      await tx.execute<{
        record: AgarNativeRow;
      }>(sql`select agar_cdp_native_row(to_jsonb(r)) as record from agar_cdp_record r
  where r.id=${id} and r.profile_id=${scope.profileId} and r.organization_id=${scope.organizationId} for no key update`)
    ).rows[0]?.record ?? null
  );
}
export async function agarClock(tx: Database, old: AgarNativeRow | null): Promise<string> {
  return (
    await tx.execute<{
      at: string;
    }>(sql`select to_char(greatest(clock_timestamp(),coalesce(${old?.updated_at ?? null}::timestamptz+interval '1 microsecond',
  '-infinity'::timestamptz)) at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at`)
  ).rows[0]!.at;
}
export async function normalizeAgarRow(tx: Database, row: AgarNativeRow): Promise<AgarNativeRow> {
  return (
    await tx.execute<{ record: AgarNativeRow }>(
      sql`select agar_cdp_native_row(${JSON.stringify(row)}::jsonb) as record`,
    )
  ).rows[0]!.record;
}
export async function agarViews(
  tx: Database,
  scope: AgarScope,
  rows: readonly AgarNativeRow[],
): Promise<AgarCdpRecordView[]> {
  if (!rows.length) return [];
  const payload = (
    await tx.execute<{
      items: unknown[];
    }>(sql`select jsonb_agg(agar_cdp_record_view(value) order by ordinality) as items
  from jsonb_array_elements(${JSON.stringify(rows)}::jsonb) with ordinality
  where value->>'profile_id'=${scope.profileId} and value->>'organization_id'=${scope.organizationId}`)
  ).rows[0]!.items;
  if (payload?.length !== rows.length) throw new Error('AGAR native scope mismatch');
  return payload.map((row) => parseResponse(agarCdpCurrentRecordViewSchema, row, 'AGAR/CDP'));
}
const unavailable = () =>
  new ProblemException(400, 'agar_cdp_report_unavailable', 'Содержимое выбранной версии отчёта недоступно.');
/** Null is valid at every milestone. Retained exact pins never fall forward to later candidates. */
export async function captureAgarReport(
  tx: Database,
  scope: AgarScope,
  fileId: string | null,
  old: AgarNativeRow | null,
): Promise<string | null> {
  if (fileId === null) return null;
  const object = (
    await tx.execute(sql`select id from file_object where id=${fileId} and organization_id=${scope.organizationId}
  and purpose='agar_cdp_report' and data_class='c_imbc' and purge_requested_at is null for share`)
  ).rows[0];
  if (!object) throw unavailable();
  if (old?.report_file_id === fileId && old.report_file_version_id === null && old.source === 'migration') return null;
  const retained = old?.report_file_id === fileId ? old.report_file_version_id : null;
  const version = (
    await tx.execute<{ id: string; available: boolean; media: string | null; size: string }>(sql`
  select id,storage_verified_at is not null as available,coalesce(detected_media_type,declared_media_type) as media,byte_size as size from file_version
  where file_object_id=${fileId} ${retained ? sql`and id=${retained}` : sql``} order by version_number desc limit 1 for share`)
  ).rows[0];
  if (
    !version ||
    (!retained && !version.available) ||
    !version.media ||
    !Object.hasOwn(ALLOWED_FILE_TYPES, version.media) ||
    Number(version.size) < 1 ||
    Number(version.size) > MAX_FILE_BYTES
  )
    throw unavailable();
  return version.id;
}
